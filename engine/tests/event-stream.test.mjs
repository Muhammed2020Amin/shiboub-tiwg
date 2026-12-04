import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { EventEmitter, once } from 'node:events';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { createEventStream, MAX_SSE_BUFFER_BYTES, SSE_DRAIN_TIMEOUT_MS } from '../server/event-stream.mjs';
import { installCompression } from '../server/compression.mjs';

function client() {
  const req = new EventEmitter(), res = new EventEmitter();
  Object.assign(res, { statusCode: 0, headers: {}, writes: [], writableLength: 0, ready: true, destroyed: false });
  res.writeHead = (status, headers) => { res.statusCode = status; res.headers = headers; };
  res.write = (payload) => { res.writes.push(payload); return res.ready; };
  res.end = () => { res.writableEnded = true; };
  res.destroy = () => { res.destroyed = true; res.writableLength = 0; res.emit('close'); };
  return { req, res };
}
function setup(t, options) {
  const stream = createEventStream(options);
  t.after(() => stream.close());
  const c = client(); stream.open(c.req, c.res);
  return { stream, ...c };
}

test('SSE hello preserves protocol/metadata and every ordered event for a healthy client', (t) => {
  const { stream, res } = setup(t, { hello: () => ({ revision: 7, store_id: 'fixture' }) });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'text/event-stream; charset=utf-8');
  assert.equal(res.headers['x-accel-buffering'], 'no');
  assert.match(res.writes[0], /^retry: 2000\nevent: hello\ndata: /);
  assert.match(res.writes[0], /"revision":7,"store_id":"fixture","clients":1/);
  for (let i = 0; i < 500; i++) stream.broadcast('theme-change', { revision: i });
  assert.equal(res.writes.length, 501);
  res.writes.slice(1).forEach((payload, i) => assert.equal(payload, `event: theme-change\ndata: {"revision":${i}}\n\n`));
  assert.deepEqual(stream.stats(), { sseClients: 1, sseBufferedBytes: 0, sseBlockedClients: 0 });
});

test('SSE write(false) is not written twice; queued events resume in order on drain', (t) => {
  const { stream, res } = setup(t);
  res.ready = false; stream.broadcast('change', { n: 1 });
  stream.broadcast('change', { n: 2 }); stream.broadcast('change', { n: 3 });
  assert.equal(res.writes.length, 2, 'hello + accepted write(false); no writes until drain');
  assert.equal(stream.stats().sseBlockedClients, 1);
  assert.ok(stream.stats().sseBufferedBytes > 0);
  res.ready = true; res.emit('drain');
  assert.equal(res.writes.length, 4);
  assert.deepEqual(res.writes.slice(1).map(x => JSON.parse(x.split('data: ')[1]).n), [1, 2, 3]);
  assert.deepEqual(stream.stats(), { sseClients: 1, sseBufferedBytes: 0, sseBlockedClients: 0 });
});

test('SSE repeated backpressure during flushing pauses again without dropping/reordering events', (t) => {
  const { stream, res } = setup(t);
  res.ready = false;
  for (let n = 1; n <= 4; n++) stream.broadcast('change', { n });
  res.emit('drain');
  assert.equal(res.writes.length, 3, 'flush accepts exactly one more blocked write');
  res.ready = true; res.emit('drain');
  assert.deepEqual(res.writes.slice(1).map(x => JSON.parse(x.split('data: ')[1]).n), [1, 2, 3, 4]);
});

test('SSE bounds pending bytes, drops only the slow client, and releases its slot immediately', (t) => {
  const { stream, res } = setup(t);
  const healthy = client(); stream.open(healthy.req, healthy.res);
  res.ready = false;
  let peak = 0;
  for (let i = 0; i < 20000; i++) {
    stream.broadcast('hot', { file: 'ملف'.repeat(170), i });
    peak = Math.max(peak, stream.stats().sseBufferedBytes);
  }
  assert.ok(peak <= MAX_SSE_BUFFER_BYTES, peak);
  assert.equal(res.destroyed, true);
  assert.equal(res.writes.length, 2, 'no continued writes after backpressure');
  assert.equal(healthy.res.destroyed, false);
  assert.equal(healthy.res.writes.length, 20001);
  assert.equal(stream.stats().sseClients, 1);
  const replacement = client(); stream.open(replacement.req, replacement.res);
  assert.match(replacement.res.writes[0], /"clients":2/);
  assert.equal(res.listenerCount('drain'), 0);
});

test('SSE byte cap counts UTF-8 and native writableLength, not just JS string length', (t) => {
  const { stream, res } = setup(t, { maxBufferedBytes: 1024 });
  res.writableLength = 700;
  stream.broadcast('change', { text: 'ع'.repeat(200) });
  assert.equal(res.destroyed, true, '400 UTF-8 bytes plus existing700 bytes exceed1024');
  assert.equal(res.writes.length, 1);
  assert.equal(stream.stats().sseBufferedBytes, 0);
});

test('SSE oversized single frames are never written/queued', (t) => {
  const { stream, res } = setup(t);
  stream.broadcast('hot', { text: 'x'.repeat(MAX_SSE_BUFFER_BYTES) });
  assert.equal(res.writes.length, 1);
  assert.equal(res.destroyed, true);
  assert.equal(stream.stats().sseClients, 0);
});

test('SSE includes bytes Node adds during write and drops a transport exceeding the bound', (t) => {
  const { stream, res } = setup(t);
  res.write = () => { res.writableLength = MAX_SSE_BUFFER_BYTES + 1; return true; };
  stream.broadcast('hot', {});
  assert.equal(res.destroyed, true);
  assert.equal(stream.stats().sseClients, 0);
});

test('SSE stalled drain expires even with no further events; slot can reconnect with fresh hello', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let revision = 1;
  const { stream, res } = setup(t, { hello: () => ({ revision }) });
  res.ready = false; stream.broadcast('change', {});
  t.mock.timers.tick(SSE_DRAIN_TIMEOUT_MS - 1);
  assert.equal(res.destroyed, false);
  t.mock.timers.tick(1);
  assert.equal(res.destroyed, true);
  revision = 2;
  const next = client(); stream.open(next.req, next.res);
  assert.match(next.res.writes[0], /"revision":2,"clients":1/);
});

test('SSE a successful drain clears its timeout rather than disconnecting a recovered client', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { stream, res } = setup(t);
  res.ready = false; stream.broadcast('change', {});
  res.ready = true; res.emit('drain');
  t.mock.timers.tick(SSE_DRAIN_TIMEOUT_MS + 1);
  assert.equal(res.destroyed, false);
  assert.equal(stream.stats().sseClients, 1);
});

test('SSE heartbeat write errors are isolated and cannot interrupt healthy clients', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { stream, res } = setup(t, { heartbeatMs: 100 });
  const healthy = client(); stream.open(healthy.req, healthy.res);
  res.write = () => { throw new Error('disconnected'); };
  assert.doesNotThrow(() => t.mock.timers.tick(100));
  assert.equal(res.destroyed, true);
  assert.equal(healthy.res.writes.at(-1), ': ping\n\n');
});

test('SSE blocked clients do not accumulate heartbeat comments', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { stream, res } = setup(t, { heartbeatMs: 100 });
  res.ready = false; stream.broadcast('change', { n: 1 });
  stream.broadcast('change', { n: 2 });
  const buffered = stream.stats().sseBufferedBytes;
  t.mock.timers.tick(1000);
  assert.equal(res.writes.length, 2);
  assert.equal(stream.stats().sseBufferedBytes, buffered);
});

for (const [target, event] of [['req', 'close'], ['res', 'close'], ['req', 'error'], ['res', 'error']]) {
  test(`SSE ${target}.${event} clears queues, drain listener and timer; late errors are harmless`, (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const { stream, req, res } = setup(t);
    res.ready = false; stream.broadcast('change', { n: 1 }); stream.broadcast('change', { n: 2 });
    ({ req, res })[target].emit(event, new Error('disconnect'));
    assert.equal(stream.stats().sseClients, 0);
    assert.equal(stream.stats().sseBufferedBytes, 0);
    assert.equal(res.listenerCount('drain'), 0);
    assert.equal(req.listenerCount('close'), 0);
    assert.equal(res.listenerCount('close'), 0);
    assert.doesNotThrow(() => { req.emit('error', new Error('late')); res.emit('error', new Error('late')); });
    res.emit('drain'); t.mock.timers.tick(SSE_DRAIN_TIMEOUT_MS + 1);
    assert.equal(res.writes.length, 2);
  });
}

test('SSE handles initial write/header failure and synchronous error without leaking client slots', (t) => {
  const stream = createEventStream(); t.after(() => stream.close());
  for (const kind of ['headers', 'write', 'emit']) {
    const { req, res } = client();
    if (kind === 'headers') res.writeHead = () => { throw new Error('closed headers'); };
    else if (kind === 'write') res.write = () => { throw new Error('closed write'); };
    else res.write = () => { res.emit('error', new Error('transport')); return false; };
    assert.doesNotThrow(() => stream.open(req, res));
    assert.equal(stream.stats().sseClients, 0);
    assert.equal(res.destroyed, true);
  }
});

test('SSE failed hello metadata never writes headers or occupies a slot', (t) => {
  const stream = createEventStream({ hello: () => { throw new Error('metadata failure'); } });
  t.after(() => stream.close());
  const { req, res } = client();
  assert.throws(() => stream.open(req, res), /metadata failure/);
  assert.equal(res.statusCode, 0);
  assert.equal(stream.stats().sseClients, 0);
});

test('SSE hub.close releases all clients and its heartbeat', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { stream, res } = setup(t, { heartbeatMs: 100 });
  res.ready = false; stream.broadcast('change', {});
  stream.close(); stream.close();
  t.mock.timers.tick(30000);
  assert.equal(res.destroyed, true);
  assert.equal(res.writes.length, 2);
  assert.equal(stream.stats().sseClients, 0);
});

test('SSE real TCP slow reader is evicted while a healthy HTTP reader receives20,000 ordered events', { timeout: 20000 }, async (t) => {
  const stream = createEventStream();
  const records = new Map();
  const server = http.createServer((req, res) => {
    installCompression(res);
    records.set(req.url, res);
    stream.open(req, res);
  });
  let slow, fastReq, fast;
  t.after(async () => {
    slow?.destroy(); fastReq?.destroy(); fast?.destroy(); stream.close();
    await new Promise(resolve => server.close(resolve));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = server.address().port;
  slow = net.connect(port, '127.0.0.1'); await once(slow, 'connect');
  slow.write('GET /slow HTTP/1.1\r\nHost: localhost\r\n\r\n');
  await once(slow, 'data'); slow.pause();
  fastReq = http.get({ hostname: '127.0.0.1', port, path: '/fast', headers: { 'accept-encoding': 'br, gzip' } });
  [fast] = await once(fastReq, 'response');
  assert.equal(fast.headers['content-encoding'], undefined, 'SSE remains uncompressed');
  let tail = '', count = 0, orderError = null;
  fast.setEncoding('utf8');
  fast.on('data', chunk => {
    tail += chunk;
    let end;
    while ((end = tail.indexOf('\n\n')) >= 0) {
      const frame = tail.slice(0, end); tail = tail.slice(end + 2);
      if (!frame.startsWith('event: hot')) continue;
      const n = JSON.parse(frame.split('data: ')[1]).n;
      if (n !== count) orderError = `Expected${count}, received${n}`;
      count++;
    }
  });
  const slowRes = records.get('/slow');
  let peakBuffered = 0, peakNative = 0;
  for (let n = 0; n < 20000; n++) {
    stream.broadcast('hot', { n, file: 'x'.repeat(1000) });
    peakBuffered = Math.max(peakBuffered, stream.stats().sseBufferedBytes);
    peakNative = Math.max(peakNative, slowRes.writableLength);
    if (n % 16 === 15) await nextTurn();
  }
  for (let i = 0; i < 200 && count < 20000; i++) await delay(5);
  assert.equal(orderError, null);
  assert.equal(count, 20000);
  assert.equal(fast.destroyed, false);
  assert.equal(slowRes.destroyed, true);
  assert.equal(stream.stats().sseClients, 1);
  assert.ok(peakBuffered <= 2 * MAX_SSE_BUFFER_BYTES, peakBuffered);
  assert.ok(peakNative <= MAX_SSE_BUFFER_BYTES, peakNative);
  t.diagnostic(JSON.stringify({ events: count, peakCombinedBufferedBytes: peakBuffered, peakSlowNativeBytes: peakNative, remainingClients: stream.stats().sseClients }));
});

test('SSE editor API integration: reconnect hello reads the latest disposable store revision', { timeout: 10000 }, async (t) => {
  const { default: fs } = await import('node:fs');
  const { default: os } = await import('node:os');
  const { default: path } = await import('node:path');
  const { fileURLToPath, pathToFileURL } = await import('node:url');
  const engine = fileURLToPath(new URL('../', import.meta.url));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-sse-integration-'));
  for (const name of ['server', 'client']) fs.cpSync(path.join(engine, name), path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const load = name => import(pathToFileURL(path.join(dir, name)).href);
  let storeId;
  for (const name of fs.readdirSync(path.join(engine, 'data/fixtures')).sort().filter(x => x.includes('store_settings'))) {
    storeId = JSON.parse(fs.readFileSync(path.join(engine, 'data/fixtures', name))).body?.data?.store?.id;
    if (storeId) break;
  }
  assert.ok(storeId, 'Read the fixture store dynamically; never use the configured live store');
  const config = await load('server/config.mjs');
  config.saveStudioConfig({ mode: 'mock', store_id: String(storeId) });
  const api = await load('server/editor-api.mjs');
  const state = await load('server/theme-state.mjs');
  const requests = new Set();
  const server = http.createServer((req, res) => {
    installCompression(res);
    void api.handleEditorApi(req, res, new URL(req.url, 'http://localhost'));
  });
  t.after(async () => {
    for (const req of requests) req.destroy();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  async function hello() {
    const req = http.get({ hostname: '127.0.0.1', port: server.address().port, path: '/api-editor/events' });
    requests.add(req);
    const [res] = await once(req, 'response');
    assert.equal(res.statusCode, 200);
    const [body] = await once(res, 'data');
    const meta = JSON.parse(String(body).split('data: ')[1]);
    req.destroy();
    for (let i = 0; i < 100 && api.editorStats().sseClients; i++) await delay(2);
    assert.equal(api.editorStats().sseClients, 0);
    return meta;
  }
  assert.deepEqual(await hello(), { store_id: String(storeId), revision: 0, clients: 1 });
  state.saveState({ color: { primary: '#123456' } }, { expectedRevision: 0 });
  assert.deepEqual(await hello(), { store_id: String(storeId), revision: 1, clients: 1 });
});
