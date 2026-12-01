// ضغط HTTP: بروتوكول التفاوض (gzip/brotli/identity)، سلامة الجسم بعد فكّه،
// استثناء text/event-stream (SSE يُخزَّن مُخزَّنًا يقتل البث)، والأنواع غير القابلة
// للضغط (صور) تمرّ خامًا. خادم تجريبي على منفذ عشوائي — لا يمس خادم الاستوديو.
// node:http وليس fetch: undici يفكّ الضغط تلقائيًا ويخفي البايتات الخام.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { installCompression } from '../server/compression.mjs';
import { installHtmlRewrite } from '../server/html-rewrite.mjs';

const PAYLOAD = 'قائمة المنتجات '.repeat(8000); // نص عربي كبير ~220KB

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      installCompression(res);
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/rewritten') {
        installHtmlRewrite(res, [['http://internal.test', 'https://public.test'], ['</body>', '<script>/* studio */</script></body>']]);
        res.writeHead(200, { 'content-type': 'text/html' });
        res.write('<body>عربي http://inte');
        res.end('rnal.test/image</body>');
      } else if (url.pathname === '/no-content') {
        res.writeHead(204, { 'content-type': 'text/plain' }); res.end();
      } else if (url.pathname === '/not-modified') {
        res.writeHead(304, { 'content-type': 'text/plain' }); res.end();
      } else if (url.pathname === '/error') {
        res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
      } else if (url.pathname === '/chunked') {
        res.setHeader('transfer-encoding', 'chunked');
        res.setHeader('trailer', 'X-Checksum');
        res.writeHead(200, { 'content-type': 'text/plain', 'Transfer-Encoding': 'chunked', Trailer: 'X-Checksum' });
        res.write('first');
        res.end('last');
      } else if (url.pathname === '/implicit-chunked') {
        res.setHeader('transfer-encoding', 'chunked');
        res.setHeader('trailer', 'X-Checksum');
        res.setHeader('content-type', 'text/plain');
        res.write('first');
        res.end('last');
      } else if (url.pathname === '/implicit') {
        res.setHeader('content-type', 'text/plain');
        res.setHeader('content-length', Buffer.byteLength(PAYLOAD));
        res.setHeader('vary', 'Origin');
        res.end(PAYLOAD);
      } else if (url.pathname === '/explicit-length') {
        res.writeHead(200, 'OK', { 'content-type': 'text/plain', 'Content-Length': Buffer.byteLength(PAYLOAD), Vary: ['Origin'] });
        res.write(PAYLOAD.slice(0, 50), () => res.end(PAYLOAD.slice(50)));
      } else if (url.pathname === '/encoded') {
        const body = zlib.gzipSync(PAYLOAD);
        res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip', 'content-length': body.length });
        res.end(body);
      } else if (url.pathname === '/partial') {
        res.writeHead(206, { 'content-type': 'text/plain' });
        res.end('partial');
      } else if (url.pathname === '/html') {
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
const get = (base, path, accept, method = 'GET') =>
  new Promise((resolve, reject) => {
    const u = new URL(base + path);
    const headers = accept === undefined ? {} : { 'accept-encoding': accept };
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers, method },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    req.setTimeout(10000, () => req.destroy(new Error('compression test timed out')));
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


test('weighted compression negotiation over real HTTP', async (t) => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => server.close());
  const cases = [
    ['br;q=0, gzip;q=1', 'gzip'],
    ['br;q=0.2, gzip;q=0.8', 'gzip'],
    ['BR;Q=1, gzip;q=0.4', 'br'],
    ['*;q=1, br;q=0', 'gzip'],
    ['*;q=0, br;q=0.1', 'br'],
    ['br;q=0, gzip;q=0', undefined],
    ['identity;q=1, br;q=0.3', undefined],
    ['x-br, x-gzip', undefined],
    ['br;q=invalid, gzip', 'gzip'],
  ];
  for (const [header, encoding] of cases) {
    await t.test(`${header} → ${encoding ?? 'identity'}`, async () => {
      const plain = await get(base, '/html');
      const response = await get(base, '/html', header);
      assert.equal(response.status, 200);
      assert.equal(response.headers['content-encoding'], encoding);
      assert.deepEqual(decode(response.headers, response.buf), plain.buf);
      assert.match(response.headers.vary, /accept-encoding/i);
    });
  }
  for (const route of ['/html', '/json', '/stream', '/implicit', '/explicit-length', '/chunked', '/implicit-chunked']) {
    await t.test(`${route}: all supported representations forbidden → empty 406`, async () => {
      const response = await get(base, route, 'br;q=0, gzip;q=0, identity;q=0');
      assert.equal(response.status, 406);
      assert.equal(response.headers['content-encoding'], undefined);
      assert.equal(response.headers['content-length'], '0');
      assert.equal(response.headers['transfer-encoding'], undefined);
      assert.equal(response.headers.trailer, undefined);
      assert.equal(response.buf.length, 0);
      assert.match(response.headers.vary, /accept-encoding/i);
    });
  }
  for (const route of ['/implicit', '/explicit-length']) {
    for (const encoding of ['gzip', 'br', 'identity']) {
      await t.test(`${route}: ${encoding} preserves body/length and existing Vary`, async () => {
        const response = await get(base, route, encoding);
        assert.equal(response.status, 200);
        assert.equal(decode(response.headers, response.buf).toString(), PAYLOAD);
        assert.equal(response.headers['content-encoding'], encoding === 'identity' ? undefined : encoding);
        assert.equal(response.headers['content-length'], encoding === 'identity' ? String(Buffer.byteLength(PAYLOAD)) : undefined);
        assert.deepEqual(response.headers.vary.toLowerCase().split(',').map(s => s.trim()).sort(), ['accept-encoding', 'origin']);
      });
    }
  }
  for (const [route, status] of [['/sse', 200], ['/image', 200], ['/redirect', 302], ['/partial', 206], ['/no-content', 204], ['/not-modified', 304], ['/error', 404]]) {
    await t.test(`${route}: existing exclusion unchanged even with *;q=0`, async () => {
      const response = await get(base, route, '*;q=0');
      assert.equal(response.status, status);
      assert.equal(response.headers['content-encoding'], undefined);
      assert.deepEqual(response.buf, (await get(base, route)).buf);
    });
  }
  await t.test('upstream-encoded body is passed through without double compression/rejection', async () => {
    const response = await get(base, '/encoded', '*;q=0');
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-encoding'], 'gzip');
    assert.equal(zlib.gunzipSync(response.buf).toString(), PAYLOAD);
  });
  await t.test('HTML rewriting runs before weighted compression and does not leak a rejected body', async () => {
    for (const [accept, encoding] of [['br;q=0, gzip;q=1', 'gzip'], ['br', 'br'], ['identity', undefined]]) {
      const response = await get(base, '/rewritten', accept);
      assert.equal(response.status, 200);
      assert.equal(response.headers['content-encoding'], encoding);
      assert.equal(decode(response.headers, response.buf).toString(), '<body>عربي https://public.test/image<script>/* studio */</script></body>');
    }
    const rejected = await get(base, '/rewritten', '*;q=0');
    assert.equal(rejected.status, 406);
    assert.equal(rejected.buf.length, 0);
  });
  await t.test('HEAD finishes without body for compressed, identity and unacceptable requests', async () => {
    for (const [header, status, encoding] of [['gzip', 200, 'gzip'], ['identity', 200, undefined], ['*;q=0', 406, undefined]]) {
      const response = await get(base, '/html', header, 'HEAD');
      assert.equal(response.status, status);
      assert.equal(response.headers['content-encoding'], encoding);
      assert.equal(response.buf.length, 0);
    }
  });
});
