import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { handleRecommendations } from '../server/recommendations-api.mjs';
import { installStudioTransport } from '../client/transport.js';

const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { resolve, promise }; };
async function proxy(t, options) {
  const server = http.createServer((req, res) => void handleRecommendations(req, res, new URL(req.url, 'http://localhost'), options));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); });
  return `http://127.0.0.1:${server.address().port}`;
}
for (const mode of ['live', 'record', 'mock']) {
  test(`recommendations ${mode}: stale store is rejected before source access`, async (t) => {
    let calls = 0;
    const base = await proxy(t, { config: { mode, storeId: '222' }, fetchImpl: async () => { calls++; return Response.json({ data: [] }); } });
    const r = await fetch(base + '/recommendations/v1/items', { headers: { 'x-studio-store': '111' } });
    assert.equal(r.status, 409); assert.equal((await r.json()).error.code, 'STUDIO_STORE_CHANGED'); assert.equal(calls, 0);
  });
  test(`recommendations ${mode}: no selected store returns setup-required, never synthetic success`, async (t) => {
    const base = await proxy(t, { config: { mode, storeId: null }, fetchImpl: () => { throw new Error('no upstream'); } });
    const r = await fetch(base + '/recommendations/v1/items');
    assert.equal(r.status, 428); assert.equal((await r.json()).error.code, 'STUDIO_SETUP_REQUIRED');
  });
}

test('recommendations forwards only the pinned identity and strips internal context from upstream', async (t) => {
  let captured;
  const base = await proxy(t, { config: { mode: 'live', storeId: '111' }, fetchImpl: async (_, init) => {
    captured = init; return Response.json({ data: [{ id: 7 }] });
  } });
  const r = await fetch(base + '/recommendations/v1/items', { headers: { 'x-studio-store': '111', 'x-studio-draft': 'private-draft', 'store-identifier': '999' } });
  assert.equal(r.status, 200); assert.equal(r.headers.get('x-studio-store'), '111');
  assert.equal(captured.headers['store-identifier'], '111');
  assert.equal(captured.headers['x-studio-store'], undefined); assert.equal(captured.headers['x-studio-draft'], undefined);
});

for (const change of ['store', 'mode']) {
  test(`recommendations rejects ${change} changes while request body is still arriving`, async (t) => {
    let selected = { mode: 'live', storeId: '111' }, calls = 0;
    const entered = deferred();
    const base = await proxy(t, { getConfig: () => { entered.resolve(); return selected; }, fetchImpl: async () => { calls++; return Response.json({ data: [] }); } });
    const response = new Promise((resolve, reject) => {
      const req = http.request(base + '/recommendations/v1/items', { method: 'POST', headers: { 'x-studio-store': '111', 'content-type': 'application/json' } }, (res) => {
        res.resume(); res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject); req.write('{"product":');
      void entered.promise.then(() => { selected = change === 'store' ? { ...selected, storeId: '222' } : { ...selected, mode: 'mock' }; req.end('7}'); });
    });
    assert.equal(await response, 409); assert.equal(calls, 0);
  });
}

test('late upstream response after store switch is cancelled and not delivered as another store', async (t) => {
  let selected = { mode: 'live', storeId: '111' }, cancelled = false;
  const entered = deferred(), gate = deferred();
  const base = await proxy(t, { getConfig: () => selected, fetchImpl: async () => {
    entered.resolve(); await gate.promise;
    return new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  } });
  const pending = fetch(base + '/recommendations/v1/items', { headers: { 'x-studio-store': '111' } });
  await entered.promise; selected = { ...selected, storeId: '222' }; gate.resolve();
  const r = await pending; assert.equal(r.status, 409); await r.text();
  // Cancellation is awaited by the handler after writing the truthful context error.
  await new Promise((r) => setImmediate(r)); assert.equal(cancelled, true);
});

test('transport pins recommendations and Store API identities but never drafts to recommendations or headers to other hosts', async () => {
  const calls = [], target = { fetch: async (req) => { calls.push(req); return Response.json({}); } };
  const restore = installStudioTransport({ target, origin: 'http://studio.test', getMode: () => 'live', getStoreId: () => '111', getDraft: () => 'private-draft' });
  try {
    for (const url of ['https://api.salla.dev/recommendations/v1/items', '/recommendations/v1/items', '/store/v1/products', 'https://other.test/recommendations/v1/items', '/recommendations/v10/items']) await target.fetch(url);
    for (const index of [0, 1, 2]) assert.equal(calls[index].headers.get('x-studio-store'), '111');
    for (const index of [0, 1, 3, 4]) assert.equal(calls[index].headers.has('x-studio-draft'), false);
    for (const index of [3, 4]) assert.equal(calls[index].headers.has('x-studio-store'), false);
  } finally { restore(); }
});

test('transport captures store identity before buffering a slow recommendations upload', async () => {
  let store = '111'; const gate = deferred(), entered = deferred(), calls = [];
  const target = { fetch: async (r) => { calls.push(r); return Response.json({}); } };
  const restore = installStudioTransport({ target, origin: 'http://studio.test', getMode: () => 'live', getStoreId: () => store, getDraft: () => null });
  try {
    const body = new ReadableStream({ async start(controller) { entered.resolve(); await gate.promise; controller.enqueue(new TextEncoder().encode('{}')); controller.close(); } });
    const pending = target.fetch(new Request('https://api.salla.dev/recommendations/v1/items', { method: 'POST', body, duplex: 'half' }));
    await entered.promise; store = '222'; gate.resolve(); await pending;
    assert.equal(calls[0].headers.get('x-studio-store'), '111'); assert.equal(await calls[0].text(), '{}');
  } finally { restore(); }
});
