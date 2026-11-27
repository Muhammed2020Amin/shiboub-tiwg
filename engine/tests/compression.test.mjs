// ضغط HTTP: بروتوكول التفاوض (gzip/brotli/identity)، سلامة الجسم بعد فكّه،
// استثناء text/event-stream (SSE يُخزَّن مُخزَّنًا يقتل البث)، والأنواع غير القابلة
// للضغط (صور) تمرّ خامًا. خادم تجريبي على منفذ عشوائي — لا يمس خادم الاستوديو.
// node:http وليس fetch: undici يفكّ الضغط تلقائيًا ويخفي البايتات الخام.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { installCompression } from '../server/compression.mjs';

const PAYLOAD = 'قائمة المنتجات '.repeat(8000); // نص عربي كبير ~220KB

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      installCompression(res);
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body>${PAYLOAD}</body></html>`);
      } else if (url.pathname === '/json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ payload: PAYLOAD }));
      } else if (url.pathname === '/stream') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        let i = 0;
        const push = () => {
          while (i < 40) {
            i += 1;
            if (!res.write(`<p>${PAYLOAD}</p>`)) {
              res.once('drain', push);
              return;
            }
          }
          res.end('</body></html>');
        };
        push();
      } else if (url.pathname === '/sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.write('data: one\n\n');
        res.end('data: two\n\n');
      } else if (url.pathname === '/image') {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]));
      } else if (url.pathname === '/redirect') {
        res.writeHead(302, { location: '/html' });
        res.end();
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/** طلب خام بلا فك ترميز — accept === undefined يعني غياب الترويسة تمامًا. */
const get = (base, path, accept) =>
  new Promise((resolve, reject) => {
    const u = new URL(base + path);
    const headers = accept === undefined ? {} : { 'accept-encoding': accept };
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });

const decode = (headers, buf) => {
  const ce = headers['content-encoding'];
  if (ce === 'gzip') return zlib.gunzipSync(buf);
  if (ce === 'br') return zlib.brotliDecompressSync(buf);
  return buf;
};

test('compression negotiation, integrity, and exclusions', async (t) => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => server.close());

  await t.test('gzip accepted → compressed, decompresses to the plain body', async () => {
    const plain = await get(base, '/html');
    const gz = await get(base, '/html', 'gzip');
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.ok(String(gz.headers.vary || '').toLowerCase().includes('accept-encoding'));
    assert.ok(gz.buf.length < plain.buf.length / 2, `${gz.buf.length} < ${plain.buf.length / 2}`);
    assert.deepEqual(decode(gz.headers, gz.buf), plain.buf);
  });

  await t.test('brotli accepted → br', async () => {
    const plain = await get(base, '/html');
    const br = await get(base, '/html', 'br');
    assert.equal(br.headers['content-encoding'], 'br');
    assert.ok(br.buf.length < plain.buf.length / 2);
    assert.deepEqual(decode(br.headers, br.buf), plain.buf);
  });

  await t.test('identity → raw body, no content-encoding', async () => {
    const plain = await get(base, '/html');
    const id = await get(base, '/html', 'identity');
    assert.equal(id.headers['content-encoding'], undefined);
    assert.deepEqual(id.buf, plain.buf);
  });

  await t.test('accept-encoding header missing → no compression (وكلاء QA)', async () => {
    const res = await get(base, '/html');
    assert.equal(res.headers['content-encoding'], undefined);
    assert.ok(res.buf.toString('utf8').includes('<!doctype html>'));
  });

  await t.test('json compresses and round-trips', async () => {
    const plain = await get(base, '/json');
    const gz = await get(base, '/json', 'gzip');
    assert.equal(gz.headers['content-encoding'], 'gzip');
    const parsed = JSON.parse(decode(gz.headers, gz.buf).toString('utf8'));
    assert.equal(typeof parsed.payload, 'string');
    assert.ok(gz.buf.length < plain.buf.length);
    assert.deepEqual(decode(gz.headers, gz.buf), plain.buf);
  });

  await t.test('streamed response completes under backpressure (drain pairing)', async () => {
    const gz = await get(base, '/stream', 'gzip');
    assert.equal(gz.status, 200);
    const text = decode(gz.headers, gz.buf).toString('utf8');
    assert.ok(text.endsWith('</body></html>'), 'يجب أن تصل النهاية كاملة');
    assert.ok(text.includes('<p>'), 'جسم مكتمل');
  });

  await t.test('text/event-stream is never compressed', async () => {
    const sse = await get(base, '/sse', 'gzip');
    assert.equal(sse.headers['content-encoding'], undefined);
    assert.equal(sse.buf.toString('utf8'), 'data: one\n\ndata: two\n\n');
  });

  await t.test('non-compressible type passes through raw', async () => {
    const img = await get(base, '/image', 'gzip');
    assert.equal(img.headers['content-encoding'], undefined);
    assert.deepEqual([...img.buf], [0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  });

  await t.test('3xx without body is not marked encoded', async () => {
    const red = await get(base, '/redirect', 'gzip');
    assert.equal(red.status, 302);
    assert.equal(red.headers['content-encoding'], undefined);
  });
});
