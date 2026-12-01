import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildPreviewCatalog, createPreviewCatalog } from '../server/preview-catalog.mjs';
import { entityPreviewPath, catalogPreviewId } from '../client/page-paths.js';
import { themeRoutes, previewRoutePlan } from '../server/routes-list.mjs';

const response = (data) => ({ status: 200, body: { success: true, data } });
const settings = (id = '111') => response({ store: { id, url: 'https://shop.example/ar/', username: 'selected' } });
const emptySources = () => Object.fromEntries(['products', 'categories', 'brands', 'articles', 'header', 'footer'].map((k) => [k, response([])]));
const sources = () => ({ ...emptySources(),
  products: response([{ id: 101, name: 'متجر مختار', is_available: true, has_options: true, url: 'https://untrusted.example/p999' }]),
  categories: response([{ id: 'encoded', id_: 202 }]), brands: response([{ id: 303 }]),
  articles: response([{ id: 404, author: { id: 505 } }]),
  footer: response([{ children: [{ title: 'Policy', url: 'https://shop.example/ar/privacy/page-606' }] }]),
});
const build = (overrides = {}) => buildPreviewCatalog({ storeId: '111', mode: 'live', lang: 'ar', settings: settings(), sources: sources(), ...overrides });

test('canonical entity route contracts contain IDs only from input, reject unsafe IDs and order guesses', () => {
  for (const bad of [null, '', 0, 'x', '1/evil', '../1', '1?x=2', '1e3']) assert.equal(entityPreviewPath('product', bad), null);
  assert.equal(entityPreviewPath('product', 789), '/x/p789');
  assert.equal(catalogPreviewId('category', { id: 'encoded', id_: 123 }), '123');
  assert.equal(catalogPreviewId('product', { id: '456' }), '456');
  assert.equal(entityPreviewPath('thankyou', 789), null);
});

test('all preview types come from selected-store data, including encoded category IDs and nested menus', () => {
  const catalog = build();
  assert.deepEqual(catalog.paths, {
    product: '/x/p101', category: '/x/c202', brand: '/brands/303', article: '/blog/-/a-404',
    author: '/blog/author/505', page: '/x/page-606', search: '/search?q=' + encodeURIComponent('متجر مختار'),
  });
  assert.equal(catalog.variants['product-options'], '/x/p101');
  assert.equal(catalog.paths.thankyou, undefined);
  assert.ok(catalog.reasons.thankyou.includes('طلبًا مصرحًا'));
});

test('empty catalogs omit all entity routes without invented IDs or a demo search term', () => {
  const catalog = build({ sources: emptySources() });
  assert.deepEqual(catalog.paths, { search: '/search' });
  for (const kind of ['product', 'category', 'brand', 'article', 'author', 'page', 'thankyou']) assert.ok(catalog.reasons[kind]);
  assert.ok(themeRoutes('en', catalog).every(([, route]) => route === '/en' || route.startsWith('/en/')));
  assert.ok(!themeRoutes('en', catalog).some(([, route]) => /\/(?:p\d|c\d|page-\d|thankyou\/)/.test(route)));
});

test('unavailable sources are reported differently from successful empty lists', () => {
  const catalog = build({ sources: { ...emptySources(), products: { status: 503 } } });
  assert.match(catalog.reasons.product, /تعذّر/);
  assert.match(catalog.reasons.brand, /لا توجد/);
});

test('discovery rejects mismatched settings identity and non-success bodies', () => {
  assert.throws(() => build({ settings: settings('222') }), { statusCode: 503 });
  assert.throws(() => build({ settings: { ...settings(), status: 403 } }), { statusCode: 503 });
  assert.throws(() => build({ settings: { status: 200, body: { success: false, data: settings().body.data } } }), { statusCode: 503 });
});

test('menu pages reject external/shared-host-other-store/unsafe URLs and accept local links', () => {
  for (const url of ['https://evil.example/ar/x/page-666', '//evil.example/x/page-666', 'javascript:/x/page-666', '/\\evil/page-666']) {
    const catalog = build({ sources: { ...emptySources(), footer: response([{ url }]) } });
    assert.equal(catalog.paths.page, undefined, url);
  }
  const catalog = build({ settings: response({ store: { id: '111', url: 'https://shared.example/ar/selected/', username: 'selected' } }),
    sources: { ...emptySources(), footer: response([{ url: 'https://shared.example/ar/other/x/page-666' }, { url: '/ar/policy/page-707' }]) } });
  assert.equal(catalog.paths.page, '/x/page-707');
});

test('route plan is data-driven, locale-specific, deduplicated and skips authorized-only pages', () => {
  const ar = build(), en = build({ lang: 'en' });
  const plan = previewRoutePlan([ar, en]);
  assert.ok(plan.routes.some(([name, route]) => name === 'product:en' && route === '/en/x/p101'));
  assert.equal(plan.routes.length, new Set(plan.routes.map(([, route]) => route)).size);
  assert.ok(plan.routes.every(([, route]) => !route.includes('/thankyou/')));
  assert.equal(plan.skipped.filter((x) => x.type === 'thankyou').length, 2);
});

test('discovery pins concurrent reads and isolates cache by store, mode and language', async () => {
  let config = { mode: 'live', storeId: '111' }, calls = 0, time = 0;
  const read = async (captured, lang, route) => {
    calls++; assert.ok(['111', '222'].includes(captured.storeId));
    if (route.startsWith('/store/settings')) return settings(captured.storeId);
    if (route.startsWith('/products')) return response([{ id: Number(captured.storeId), name: lang }]);
    return response([]);
  };
  const discover = createPreviewCatalog({ getConfig: () => config, read, now: () => time, ttl: 10, max: 2 });
  const [a, b] = await Promise.all([discover('ar'), discover('ar')]);
  assert.equal(calls, 7); assert.deepEqual(a, b);
  a.paths.product = 'mutated';
  assert.equal((await discover('ar')).paths.product, '/x/p111');
  config = { ...config, storeId: '222' };
  assert.equal((await discover('ar')).paths.product, '/x/p222');
  await discover('en'); assert.equal(calls, 21);
  config = { ...config, mode: 'mock' }; await discover('en'); assert.equal(calls, 28);
  time = 11; await discover('en'); assert.equal(calls, 35);
  await assert.rejects(discover('../ar'), { statusCode: 400 });
});

test('store switch in flight rejects old result, and partial source failures retry immediately', async () => {
  let config = { mode: 'live', storeId: '111' }, release, started, fail = true, calls = 0;
  const gate = new Promise((r) => { release = r; });
  const ready = new Promise((r) => { started = r; });
  const discover = createPreviewCatalog({ getConfig: () => config, read: async (captured, lang, route) => {
    if (route.startsWith('/store/settings')) { started(); await gate; return settings(captured.storeId); }
    if (route.startsWith('/products')) { calls++; return fail ? { status: 503 } : response([{ id: 900 }]); }
    return response([]);
  } });
  const old = discover('ar'); await ready;
  config = { mode: 'live', storeId: '222' }; release();
  await assert.rejects(old, { statusCode: 409 });
  const failed = await discover('ar'); assert.equal(failed.paths.product, undefined);
  fail = false;
  assert.equal((await discover('ar')).paths.product, '/x/p900');
  assert.equal(calls, 3);
});

test('isolated server: editor endpoint follows arbitrary store, strict mock scopes, and sync uses fresh remote samples', async (t) => {
  const engine = fileURLToPath(new URL('../', import.meta.url));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-preview-pages-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  for (const folder of ['server', 'client']) fs.cpSync(path.join(engine, folder), path.join(tmp, folder), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(tmp, 'server/store-api/upstream.mjs'), `
export const ENGINE_HEADERS={'s-theme-type':'react','s-source':'twilight'};
export const responseShape=()=> 'engine';
export class UpstreamUnavailable extends Error {}
export const upstreamHealth=()=>({state:'up'});
export const probeUpstream=async({storeId})=>({ok:true,store:{id:storeId}});
export const fetchUpstream=(input)=>globalThis.__previewTestRead(input);`);
  const load = (p) => import(pathToFileURL(path.join(tmp, p)).href);
  const config = await load('server/config.mjs');
  const fx = await load('server/store-api/fixtures.mjs');
  const { handleEditorApi } = await load('server/editor-api.mjs');
  const sync = await load('server/live-sync.mjs');
  const server = http.createServer((req, res) => handleEditorApi(req, res, new URL(req.url, 'http://localhost')));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const originalFetch = globalThis.fetch;
  t.after(async () => { globalThis.fetch = originalFetch; delete globalThis.__previewTestRead;
    server.closeAllConnections(); await new Promise((r) => server.close(r)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  let remoteCalls = 0, release, block = false, sampleOffset = 1;
  globalThis.__previewTestRead = async ({ method, storeId, apiPath, search, reqHeaders }) => {
    remoteCalls++; assert.equal(method, 'GET'); assert.ok(!reqHeaders.authorization);
    assert.match(search, /lang=ar/);
    if (apiPath === '/store/settings') {
      if (block) { block = false; await new Promise((r) => { release = r; }); }
      return settings(storeId);
    }
    return apiPath === '/products' ? response([{ id: Number(storeId) + sampleOffset, name: 'Current sample' }]) : response([]);
  };
  const pages = (fresh = false) => originalFetch(`${origin}/api-editor/pages?lang=ar${fresh ? '&fresh=1' : ''}`).then((r) => r.json());
  const product = (j) => j.groups.flatMap((g) => g.pages).find((p) => p.key === 'product');
  config.saveStudioConfig({ mode: 'live', store_id: '111' });
  assert.equal(product(await pages()).path, '/x/p112');
  sampleOffset = 2;
  assert.equal(product(await pages()).path, '/x/p112', 'normal reads reuse the scoped TTL cache');
  assert.equal(product(await pages(true)).path, '/x/p113', 'explicit refresh discovers updated store data');
  sampleOffset = 1;
  config.saveStudioConfig({ mode: 'live', store_id: '777' });
  const current = await pages();
  assert.equal(current.store_id, '777'); assert.equal(product(current).path, '/x/p778');
  assert.ok(current.groups.flatMap((g) => g.pages).find((p) => p.key === 'brand').disabled);
  assert.ok(current.skipped.some((x) => x.type === 'thankyou'));
  config.saveStudioConfig({ mode: 'mock', store_id: '777' });
  const before = remoteCalls;
  // Legacy/foreign fixtures are not trusted for route discovery, unlike the general mock fallback policy.
  fx.saveFixture({ method: 'GET', path: '/store/settings', query: '', lang: 'ar' }, 200, settings('777').body);
  assert.equal((await originalFetch(`${origin}/api-editor/pages`)).status, 503);
  const scope = JSON.stringify(['777', '', '', '', '', '', 'engine']);
  for (const route of ['/store/settings', '/products', '/categories', '/brands', '/blog/articles', '/menus/header', '/menus/footer']) {
    const body = route === '/store/settings' ? settings('777').body : response(route === '/products' ? [{ id: 880 }] : []).body;
    fx.saveFixture({ method: 'GET', path: route, query: '', lang: 'ar', scope }, 200, body);
  }
  assert.equal(product(await pages()).path, '/x/p880');
  assert.equal(remoteCalls, before, 'mock discovery must not contact upstream');
  const { readPreviewSource } = await load('server/preview-catalog.mjs');
  const versionScope = (id, currency = '') => JSON.stringify([id, currency, '', '', '', 'theme-version', 'engine']);
  for (const [id, currency, lang, productId] of [['888', '', 'ar', 881], ['999', '', 'ar', 991], ['888', 'USD', 'ar', 882], ['888', '', 'en', 883]]) {
    fx.saveFixture({ method: 'GET', path: '/products', query: 'per_page=10', lang, scope: versionScope(id, currency) }, 200, response([{ id: productId }]).body);
  }
  const recorded = await readPreviewSource({ mode: 'mock', storeId: '888' }, 'ar', '/products?per_page=30');
  assert.equal(recorded.body.data[0].id, 881, 'versioned SSR recording is usable without crossing store/currency/language');
  assert.equal((await readPreviewSource({ mode: 'mock', storeId: '101010' }, 'ar', '/products')).status, 503);

  // An explicit sync in mock must discover remote 778, not cached mock 880. HTML fetches are intercepted.
  const visited = [];
  globalThis.fetch = async (url, options) => { visited.push(String(url)); assert.equal(options.method || 'GET', 'GET'); return new Response('<html></html>', { headers: { 'content-type': 'text/html' } }); };
  block = true;
  const starting = sync.startSync({ lang: 'ar', extraLangs: [] });
  // Yield until the stub settings read is waiting (no network and no live instance involved).
  while (!release) await new Promise((r) => setImmediate(r));
  assert.throws(() => sync.assertSyncIdle(), { statusCode: 409 });
  assert.throws(() => sync.restore(), { statusCode: 409 });
  release();
  const finished = new Promise((resolve) => { const off = sync.onSyncProgress((p) => { if (['done', 'partial', 'failed'].includes(p.state)) { off(); resolve(p); } }); });
  await starting;
  await finished;
  assert.ok(visited.some((url) => url.endsWith('/ar/x/p778')));
  assert.ok(visited.every((url) => !url.includes('/p880') && !url.includes('/thankyou/')));
  assert.ok(sync.syncStatus().unavailable.some((x) => x.type === 'thankyou'));
  sync.assertSyncIdle();
});
