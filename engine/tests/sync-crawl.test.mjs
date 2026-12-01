import test from 'node:test';
import assert from 'node:assert/strict';
import { crawlSyncRoute, syncTarget, syncOutcome } from '../server/sync-crawl.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
const origins = { internalOrigin: 'http://127.0.0.1:5180', publicOrigin: 'https://studio.sync.test' };
const html = (status = 200) => new Response('<html>test</html>', { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
const redirect = (location, status = 302) => new Response(null, { status, headers: location === null ? {} : { location } });
const crawl = (options = {}) => crawlSyncRoute({ ...origins, name: 'product:fr', path: '/fr/x/p77', headers: { 'x-studio-sync': 'private-token' }, ...options });

test('bounded manual redirects preserve local query, percent encoding, token headers and normalize the public alias to the internal origin', async () => {
  const calls = [];
  const result = await crawl({ read: async (url, options) => {
    calls.push(url); assert.equal(new URL(url).origin, origins.internalOrigin);
    assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'manual'); assert.equal(options.headers['x-studio-sync'], 'private-token');
    return calls.length === 1 ? redirect('https://studio.sync.test/dev-selected/fr/new/p77?q=a%26b&filter=1&filter=2#reviews', 301) : html();
  } });
  assert.equal(calls.length, 2); assert.equal(result.outcome, 'success'); assert.equal(result.redirects.length, 1);
  assert.equal(result.final_path, '/dev-selected/fr/new/p77?q=a%26b&filter=1&filter=2');
});
for (const value of ['https://evil.test/fr', 'https://studio.sync.test.evil.test/fr', '//evil.test/fr', 'https://user:pass@studio.sync.test/fr', 'http://127.0.0.1:9999/fr', 'http://studio.sync.test/fr', '/api-studio/sync', '/store/v1/products', '/editor', '/__studio/checkout', '/fr/api-studio/sync', '/fr/%61pi-editor/save', '/fr/x%2f..%2f..%2fapi-studio/sync', '/fr/\\evil', 'javascript:alert(1)']) {
  test(`secret cannot follow external or management redirect: ${value}`, async () => {
    let calls = 0;
    await assert.rejects(() => crawl({ read: async () => { calls++; return redirect(value); } }));
    assert.equal(calls, 1);
  });
}

test('loops, max redirect count, missing Location and unsupported redirect statuses cannot look successful', async () => {
  await assert.rejects(() => crawl({ read: async () => redirect('/fr/x/p77#another') }), { code: 'REDIRECT_LOOP' });
  let n = 0;
  await assert.rejects(() => crawl({ maxRedirects: 2, read: async () => redirect(`/fr/step${++n}`) }), { code: 'REDIRECT_LIMIT' });
  assert.equal(n, 3);
  await assert.rejects(() => crawl({ read: async () => redirect(null) }), { code: 'UNSAFE_REDIRECT' });
  await assert.rejects(() => crawl({ read: async () => new Response('multiple', { status: 300 }) }), { code: 'HTTP_ERROR' });
  await assert.rejects(() => crawl({ read: async () => redirect('/en/x/p77') }), { code: 'LANGUAGE_REDIRECT' });
});

test('all HTTP failures count except planned negative 404; unexpected home and guest redirects are failures', async () => {
  for (const status of [400, 401, 403, 404, 429, 500, 503]) await assert.rejects(() => crawl({ read: async () => html(status) }), { status, code: 'HTTP_ERROR' });
  assert.equal((await crawl({ name: 'not-found:fr', read: async () => html(404) })).outcome, 'expected-not-found');
  await assert.rejects(() => crawl({ name: 'not-found:fr', read: async () => html() }), { code: 'EXPECTED_404' });
  let n = 0;
  const read = async () => ++n === 1 ? redirect('/fr?intended_to=%2Ffr%2Faccount%2Forders') : html();
  assert.equal((await crawl({ name: 'account-orders(guest):fr', path: '/fr/account/orders', read })).outcome, 'expected-guest-redirect');
  n = 0; await assert.rejects(() => crawl({ read }), { code: 'UNEXPECTED_HOME_REDIRECT' });
  n = 0; await assert.rejects(() => crawl({ name: 'account-orders(guest):fr', read: async () => ++n === 1 ? redirect('/fr/unrelated') : html() }), { code: 'UNEXPECTED_GUEST_REDIRECT' });
});

test('non-HTML/empty documents, oversized streams, interrupted context and body timeout are not success', async () => {
  await assert.rejects(() => crawl({ read: async () => Response.json({ ok: true }) }), { code: 'NOT_HTML' });
  await assert.rejects(() => crawl({ read: async () => new Response(null, { status: 204 }) }), { code: 'EMPTY_HTML' });
  await assert.rejects(() => crawl({ maxBytes: 2, read: async () => html() }), { code: 'BODY_LIMIT' });
  let current = true;
  await assert.rejects(() => crawl({ assertCurrent: () => { if (!current) throw Object.assign(new Error('stale'), { code: 'STORE_CONTEXT_CHANGED' }); }, read: async () => { current = false; return redirect('/fr/new/p77'); } }), { code: 'STORE_CONTEXT_CHANGED' });
  // Keep Node alive for AbortSignal.timeout's unref timer, simulating an open network connection.
  const keepalive = setInterval(() => {}, 1000);
  try {
    await assert.rejects(() => crawl({ timeoutMs: 20, read: async () => new Response(new ReadableStream({ start() {} }), { headers: { 'content-type': 'text/html' } }) }), { name: 'TimeoutError' });
  } finally { clearInterval(keepalive); }
});

test('terminal classification distinguishes complete, partial, expected-only and interrupted jobs', () => {
  const good = [{ outcome: 'success' }], expected = [{ outcome: 'expected-not-found' }];
  assert.equal(syncOutcome({ results: good, errors: [], saved: 1 }), 'done');
  assert.equal(syncOutcome({ results: good, errors: [{}], saved: 1 }), 'partial');
  assert.equal(syncOutcome({ results: good, errors: [], warnings: [{}], saved: 1 }), 'partial');
  assert.equal(syncOutcome({ results: [], errors: [{}] }), 'failed');
  assert.equal(syncOutcome({ results: expected, errors: [] }), 'failed');
  assert.equal(syncOutcome({ results: good, errors: [], saved: 1, interrupted: true }), 'failed');
});

async function setup(t) {
  const root = fileURLToPath(new URL('../', import.meta.url)), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-sync-crawl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const folder of ['server', 'client']) fs.cpSync(path.join(root, folder), path.join(dir, folder), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'server/store-api/upstream.mjs'), `
export const ENGINE_HEADERS={'s-theme-type':'react'};
export const responseShape=()=> 'engine';
export class UpstreamUnavailable extends Error {}
export const probeUpstream=async()=>globalThis.__syncProbe?.()||({ok:true});
export const upstreamHealth=()=>({state:'up'});
export const fetchUpstream=async({apiPath,storeId})=>globalThis.__syncRead?.(apiPath,storeId)||({status:200,body:{data:apiPath==='/store/settings'
 ? {store:{id:storeId,url:'https://shop.example/fr'},languages:{FR:{code:'fr'}}}:[]}});`);
  const load = (name, suffix = '') => import(pathToFileURL(path.join(dir, 'server', name)).href + suffix);
  const config = await load('config.mjs'); config.saveStudioConfig({ store_id: '111', mode: 'mock' });
  const sync = await load('live-sync.mjs');
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; delete globalThis.__syncProbe; delete globalThis.__syncRead; });
  return { dir, load, sync, config };
}
const waitEnd = (sync) => new Promise((resolve) => { const off = sync.onSyncProgress((value) => {
  if (['done', 'partial', 'failed'].includes(value.state)) { off(); resolve(value); }
}); });

test('real coordinator records expected redirects/404, partial route/API failures, persists final state and releases locks', async (t) => {
  const { sync, dir } = await setup(t);
  let failCart = false, apiFail = false, first = true;
  globalThis.fetch = async (url, options) => {
    if (first) { first = false; assert.throws(() => sync.assertSyncIdle(), { statusCode: 409 }); }
    const token = options.headers['x-studio-sync'];
    sync.noteSynced('/products#fr', true, token);
    sync.noteSynced('/ignored-old-job', false, 'wrong-token', 500);
    if (apiFail) sync.noteSynced('/loyalty#fr', false, token, 400);
    const u = new URL(url);
    if (u.pathname.includes('this-page-does-not-exist')) return html(404);
    if (u.pathname.includes('/account/')) return redirect('/fr?intended_to=' + encodeURIComponent(u.pathname));
    if (failCart && u.pathname.endsWith('/cart')) return html(403);
    return html();
  };
  let finished = waitEnd(sync); await sync.startSync(); let end = await finished;
  assert.equal(end.state, 'done'); assert.equal(end.saved, 1); assert.equal(end.expected, 3); assert.equal(end.errors.length, 0);
  assert.equal(end.done, end.total); sync.assertSyncIdle();
  failCart = true; finished = waitEnd(sync); await sync.startSync(); end = await finished;
  assert.equal(end.state, 'partial'); assert.equal(end.failed_routes, 1); assert.ok(end.errors.some((row) => row.status === 403));
  apiFail = true; finished = waitEnd(sync); await sync.startSync(); end = await finished;
  assert.equal(end.state, 'partial'); assert.ok(end.errors.some((row) => row.source === 'store-api' && row.status === 400));
  assert.ok(end.results.some((row) => row.redirects.length));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'data/sync-status.json'))).state, 'partial');
  assert.ok(sync.listBackups().length >= 1); sync.assertSyncIdle();
});

test('all failures, zero saved responses, preflight failure and forced store switch never reuse old successful counters', async (t) => {
  const { sync, config, load, dir } = await setup(t);
  globalThis.fetch = async () => html(500);
  let finished = waitEnd(sync); await sync.startSync(); let end = await finished;
  assert.equal(end.state, 'failed'); assert.equal(end.saved, 0); assert.equal(end.failed_routes, end.total);
  globalThis.fetch = async (url) => new URL(url).pathname.includes('this-page-does-not-exist') ? html(404) : html();
  finished = waitEnd(sync); await sync.startSync(); end = await finished;
  assert.equal(end.state, 'partial'); assert.ok(end.warnings.some((row) => row.code === 'NO_RESPONSES_SAVED'));
  globalThis.__syncProbe = () => ({ ok: false, reason: 'offline' });
  await assert.rejects(() => sync.startSync(), { statusCode: 503 });
  end = sync.syncStatus(); assert.equal(end.state, 'failed'); assert.equal(end.done, 0); assert.equal(end.total, 0); assert.equal(end.backup, null);
  sync.assertSyncIdle(); delete globalThis.__syncProbe;
  let calls = 0;
  globalThis.fetch = async () => { calls++; config.saveStudioConfig({ store_id: '222' }); return html(); };
  finished = waitEnd(sync); await sync.startSync(); end = await finished;
  assert.equal(end.state, 'failed'); assert.equal(calls, 1); assert.ok(end.errors.some((row) => row.code === 'STORE_CONTEXT_CHANGED'));
  sync.assertSyncIdle();
  const restarted = await load('live-sync.mjs', '?restart'); assert.equal(restarted.syncStatus().state, 'failed');
  const file = path.join(dir, 'data/sync-status.json'); fs.writeFileSync(file, JSON.stringify({ state: 'running', store_id: '222' }));
  const interrupted = await load('live-sync.mjs', '?interrupted'); assert.equal(interrupted.syncStatus().state, 'interrupted');
});

test('discovery source failure and unavailable language metadata are explicit partial-coverage outcomes', async (t) => {
  const { sync } = await setup(t);
  let failSource = true;
  globalThis.__syncRead = (apiPath, storeId) => apiPath === '/store/settings'
    ? { status: 200, body: { data: { store: { id: storeId, url: 'https://shop.example/ar' }, ...(failSource ? { languages: ['ar'] } : {}) } } }
    : failSource && apiPath === '/categories' ? { status: 503, body: {} } : { status: 200, body: { data: [] } };
  globalThis.fetch = async (url, options) => {
    sync.noteSynced('/products', true, options.headers['x-studio-sync']);
    return new URL(url).pathname.includes('this-page-does-not-exist') ? html(404) : html();
  };
  let finished = waitEnd(sync); await sync.startSync(); let end = await finished;
  assert.equal(end.state, 'partial'); assert.ok(end.errors.some((row) => row.source === 'discovery' && row.path === '/categories' && row.status === 503));
  failSource = false;
  finished = waitEnd(sync); await sync.startSync(); end = await finished;
  assert.equal(end.state, 'partial'); assert.ok(end.warnings.some((row) => row.code === 'LANGUAGES_UNAVAILABLE'));
  assert.equal(end.languages_available, false);
});

test('real HTTP transport follows only mapped internal requests and consumes the final streamed HTML', async (t) => {
  const http = await import('node:http'), { once } = await import('node:events');
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, token: req.headers['x-studio-sync'], store: req.headers['x-studio-store'] });
    if (req.url === '/fr/start/p77') { res.writeHead(307, { location: 'https://studio.sync.test/fr/final/p77?q=1&filter=a&filter=b' }); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html' }); res.write('<html>'); setImmediate(() => res.end('final</html>'));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const result = await crawlSyncRoute({ name: 'product:fr', path: '/fr/start/p77', internalOrigin: `http://127.0.0.1:${server.address().port}`,
    publicOrigin: 'https://studio.sync.test', headers: { 'x-studio-sync': 'private', 'x-studio-store': '111' } });
  assert.equal(result.outcome, 'success'); assert.equal(result.redirects[0].status, 307);
  assert.deepEqual(seen.map((row) => row.url), ['/fr/start/p77', '/fr/final/p77?q=1&filter=a&filter=b']);
  assert.ok(seen.every((row) => row.token === 'private' && row.store === '111'));
});

test('failure persisting initial crawl status releases the unstarted job lock and retains the safety backup', async (t) => {
  const { sync } = await setup(t);
  const rename = fs.renameSync;
  fs.renameSync = (source, destination) => {
    if (String(destination).endsWith('sync-status.json') && JSON.parse(fs.readFileSync(source)).phase === 'crawling') throw new Error('simulated disk failure');
    return rename(source, destination);
  };
  try {
    await assert.rejects(() => sync.startSync(), /simulated disk failure/);
    sync.assertSyncIdle(); assert.equal(sync.syncStatus().state, 'failed'); assert.equal(sync.listBackups().length, 1);
  } finally { fs.renameSync = rename; }
});

test('actual Store API handler reports failures hidden by SSR 200 and sync never runs mock customer mutations', async (t) => {
  const { sync, load, dir } = await setup(t);
  const { handleStoreApi } = await load('store-api/index.mjs');
  const { Readable } = await import('node:stream');
  let upstreamWrites = 0;
  globalThis.__syncRead = (apiPath) => {
    if (apiPath === '/loyalty') return { status: 403, body: { success: false } };
    if (apiPath === '/ratings') return { status: 200, body: { success: false } };
    if (apiPath === '/cart') upstreamWrites++;
  };
  let first = true;
  globalThis.fetch = async (url, options) => {
    if (first) {
      first = false;
      for (const [method, apiPath] of [['GET', '/loyalty'], ['GET', '/ratings'], ['POST', '/cart']]) {
        const req = Readable.from([]); req.method = method; req.headers = { ...options.headers, host: '127.0.0.1:5180', 'accept-language': 'fr' };
        let status;
        const res = { writeHead(value) { status = value; }, end() {} };
        await handleStoreApi(req, res, new URL('http://127.0.0.1:5180/store/v1' + apiPath));
        assert.equal(status, apiPath === '/cart' ? 409 : apiPath === '/loyalty' ? 403 : 200);
      }
    }
    return new URL(url).pathname.includes('this-page-does-not-exist') ? html(404) : html();
  };
  const finished = waitEnd(sync); await sync.startSync(); const end = await finished;
  assert.equal(end.state, 'partial'); assert.equal(upstreamWrites, 0); assert.equal(end.saved, 0);
  for (const status of [200, 403, 409]) assert.ok(end.errors.some((row) => row.source === 'store-api' && row.status === status));
  assert.ok(!fs.existsSync(path.join(dir, 'data/simulation')));
});
