import './support/editor-imports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const scope = (id) => JSON.stringify([id, '', '', '', '', '', 'engine']);
const sid = 'a'.repeat(40);
async function setup(t, { legacy = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-resource-isolation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['server', 'client']) fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const load = (name, suffix = '') => import(pathToFileURL(path.join(dir, 'server', name)).href + suffix);
  const config = await load('config.mjs'); config.saveStudioConfig({ store_id: '111', mode: 'mock' });
  const legacyFile = path.join(config.SECRETS_DIR, 'simulation.json');
  if (legacy) fs.writeFileSync(legacyFile, JSON.stringify({ version: 1, secret: 'c'.repeat(64), seq: 900000002,
    sessions: { [sid]: { created: Date.now(), touched: Date.now(), cartId: null } }, carts: {},
    accounts: { '900000001': { id: 900000001, first_name: 'Legacy', last_name: 'A', email: 'legacy@example.test', created: Date.now(), wishlist: [77], orders: [], cartId: null } }, orders: {} }));
  const state = await load('store-api/simulation-state.mjs'), sim = await load('store-api/simulation.mjs');
  const resources = await load('store-resources.mjs'), fx = await load('store-api/fixtures.mjs');
  const cookies = new Map();
  const call = async (storeId, route, { method = 'GET', body, token, cookie = true } = {}) => {
    const req = { method, headers: { host: 'localhost:5180', 'content-type': 'application/json',
      ...(cookie ? { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } };
    const out = await sim.handleSimulation({ req, url: new URL(route, 'http://localhost'), apiPath: route.split('?')[0], lang: 'ar',
      rawBody: body ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0), origin: 'http://localhost:5180', storeId });
    for (const value of out.headers?.['set-cookie'] || []) { const [key, ...parts] = value.split(';')[0].split('='); cookies.set(key, parts.join('=')); }
    return out;
  };
  const register = async (id, name = id) => {
    const result = await call(id, '/auth/register', { method: 'POST', body: { first_name: name, last_name: 'Test', email: `${name}@example.test` } });
    assert.equal(result.status, 200, JSON.stringify(result.body)); return result.body.data.token;
  };
  return { dir, load, config, legacyFile, state, sim, resources, fx, call, cookies, register };
}
const product = (name, amount = 100) => ({ id: 77, name, price: { amount, currency: 'SAR' }, quantity: 20, image: { url: `https://cdn.example.test/${name}.png` } });

test('legacy simulation migrates only to boot store, preserves original/secret/accounts, and reset is store-only', async (t) => {
  const { config, legacyFile, state, sim, load } = await setup(t);
  const before = fs.readFileSync(legacyFile, 'utf8');
  assert.deepEqual(state.initializeSimulation(), { owner_store_id: '111' });
  assert.equal(sim.simSummary('111').accounts[0].name, 'Legacy A');
  assert.equal(fs.statSync(state.simulationFileForStore('111')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(state.SIM_MIGRATION_FILE)).mode & 0o777, 0o700);
  config.saveStudioConfig({ store_id: '222' });
  assert.equal(sim.simSummary().accounts.length, 0);
  sim.resetSimulation({ storeId: '222' });
  assert.equal(sim.simSummary('111').accounts.length, 1);
  const fresh = await load('store-api/simulation-state.mjs', '?restart');
  fresh.initializeSimulation();
  assert.equal(fresh.withSimulationStore('111', () => fresh.simulationDb().secret), 'c'.repeat(64));
  assert.equal(Object.keys(fresh.withSimulationStore('222', fresh.simulationDb).accounts).length, 0);
  assert.equal(fs.readFileSync(legacyFile, 'utf8'), before);
});

test('interrupted simulation migration claims its owner before data write, even when restart selects another store', async (t) => {
  const { config, state, load } = await setup(t);
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => { if (to === state.simulationFileForStore('111')) throw new Error('disk-full'); return rename(from, to); };
  try { assert.throws(() => state.initializeSimulation(), /disk-full/); } finally { fs.renameSync = rename; }
  assert.equal(JSON.parse(fs.readFileSync(state.SIM_MIGRATION_FILE)).owner_store_id, '111');
  config.saveStudioConfig({ store_id: '222' });
  const fresh = await load('store-api/simulation-state.mjs', '?interruption'); fresh.initializeSimulation();
  assert.equal(Object.keys(fresh.withSimulationStore('222', fresh.simulationDb).accounts).length, 0);
  assert.equal(Object.keys(fresh.withSimulationStore('111', fresh.simulationDb).accounts).length, 1);
});

test('corrupt simulation state, wrong store identity, and corrupt migration never silently reset data', async (t) => {
  const { state, load } = await setup(t); state.initializeSimulation();
  const file = state.simulationFileForStore('111'), before = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, '{bad');
  let fresh = await load('store-api/simulation-state.mjs', '?corrupt');
  assert.throws(() => fresh.withSimulationStore('111', fresh.simulationDb), SyntaxError);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(before), store_id: '222' }));
  fresh = await load('store-api/simulation-state.mjs', '?wrong-owner');
  assert.throws(() => fresh.withSimulationStore('111', fresh.simulationDb), /identity mismatch/);
  fs.writeFileSync(state.SIM_MIGRATION_FILE, '{bad');
  fresh = await load('store-api/simulation-state.mjs', '?bad-plan');
  assert.throws(() => fresh.initializeSimulation(), SyntaxError);
});

test('same browser retains separate guest cookies/carts, and legacy session cookie is read only by migration owner', async (t) => {
  const { call, cookies, sim } = await setup(t);
  cookies.set('studio_sim', sid);
  const a = await call('111', '/cart/latest'), b = await call('222', '/cart/latest');
  assert.notEqual(a.body.data.cart.id, b.body.data.cart.id);
  assert.equal(sim.simIdFromCookie(`studio_sim=${sid}`, '222'), null);
  assert.equal(sim.simIdFromCookie(`studio_sim=${sid}`, '111'), sid);
  assert.ok(cookies.has('studio_sim_222'));
  assert.equal((await call('111', '/cart/latest')).body.data.cart.id, a.body.data.cart.id);
  assert.equal((await call('222', `/cart/${a.body.data.cart.id}`)).status, 404);
});

test('accounts/JWTs, wishlist, cart product cache and orders stay distinct with identical product/account IDs', async (t) => {
  const { sim, call, register, cookies, state } = await setup(t, { legacy: false });
  const tokenA = await register('111', 'CustomerA');
  const tokenB = await register('222', 'CustomerB');
  assert.equal(JSON.parse(Buffer.from(tokenA.split('.')[1], 'base64url')).sub, JSON.parse(Buffer.from(tokenB.split('.')[1], 'base64url')).sub);
  assert.equal((await call('222', '/auth/user', { token: tokenA, cookie: false })).status, 401);
  assert.equal((await call('111', '/auth/user', { token: tokenB, cookie: false })).status, 401);
  assert.equal((await call('111', '/auth/user')).body.data.first_name, 'CustomerA');
  sim.rememberProducts('ar', '/products/77/details', { data: product('StoreA', 100) }, '111');
  sim.rememberProducts('ar', '/products/77/details', { data: product('StoreB', 250) }, '222');
  const cartA = (await call('111', '/cart/latest')).body.data.cart.id;
  const cartB = (await call('222', '/cart/latest')).body.data.cart.id;
  const a = await call('111', `/cart/${cartA}/item/77/add`, { method: 'POST', body: { quantity: 1 } });
  const b = await call('222', `/cart/${cartB}/item/77/add`, { method: 'POST', body: { quantity: 1 } });
  assert.equal(a.body.data.cart.items[0].product_name, 'StoreA');
  assert.equal(b.body.data.cart.items[0].product_name, 'StoreB');
  await call('111', '/products/favorites/77', { method: 'POST' });
  assert.equal((await call('111', '/products/favorites')).body.data.length, 1);
  assert.equal((await call('222', '/products/favorites')).body.data.length, 0);
  const identA = sim.identityOf({ headers: { host: 'localhost:5180', authorization: `Bearer ${tokenA}` } }, { create: false, storeId: '111' });
  const order = await sim.placeOrder(identA, { address: { city: 'Test city', street: 'Test street' }, allowEstimate: true });
  assert.equal((await call('111', '/orders')).body.data.length, 1);
  assert.equal((await call('222', '/orders')).body.data.length, 0);
  assert.equal((await call('222', `/orders/${order.id}`)).status, 404);
  await call('222', '/auth/logout', { method: 'POST' });
  assert.equal(cookies.get('studio_token_222'), '');
  assert.equal((await call('111', '/auth/user')).status, 200);
  const diskA = JSON.parse(fs.readFileSync(state.simulationFileForStore('111')));
  sim.resetSimulation({ storeId: '222', keepAccounts: true });
  assert.equal(sim.simSummary('222').accounts.length, 1);
  assert.equal(sim.simSummary('222').carts, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(state.simulationFileForStore('111'))), diskA);
});

test('fixture warmup and gallery include only matching store, survive switching/restart and reflect new fixtures immediately', async (t) => {
  const { config, resources, fx, sim, call, load } = await setup(t, { legacy: false });
  fs.mkdirSync(resources.UPLOADS_DIR, { recursive: true }); fs.writeFileSync(path.join(resources.UPLOADS_DIR, 'old.png'), 'old upload');
  resources.initializeStoreResources();
  for (const id of ['111', '222']) { fs.mkdirSync(resources.uploadsForStore(id), { recursive: true }); fs.writeFileSync(path.join(resources.uploadsForStore(id), `${id}.png`), id); }
  fx.saveFixture({ method: 'GET', path: '/products', lang: 'ar', scope: scope('111') }, 200, { data: [product('WarmA')] });
  fx.saveFixture({ method: 'GET', path: '/products', lang: 'ar', scope: scope('222') }, 200, { data: [product('WarmB')] });
  fx.saveFixture({ method: 'GET', path: '/brands', lang: 'ar', scope: scope('222') }, 200, { data: { image: 'https://cdn.example.test/brand-b.png' } });
  fx.saveFixture({ method: 'GET', path: '/categories', lang: 'ar' }, 200, { data: { image: 'https://cdn.example.test/unknown-legacy.png' } });
  fx.saveFixture({ method: 'GET', path: '/store/settings', lang: 'ar' }, 200, { data: { store: { id: 222, logo: 'https://cdn.example.test/proven-b.png' } } });
  const { gallery } = await load('editor-extras.mjs');
  const a = gallery('111').map((i) => i.url), b = gallery('222').map((i) => i.url);
  assert.ok(a.includes('/__studio/uploads/old.png')); assert.ok(!b.includes('/__studio/uploads/old.png'));
  assert.ok(a.includes('https://cdn.example.test/WarmA.png')); assert.ok(!a.includes('https://cdn.example.test/WarmB.png'));
  assert.ok(b.includes('https://cdn.example.test/proven-b.png')); assert.ok(!a.includes('https://cdn.example.test/proven-b.png'));
  assert.ok(!b.includes('https://cdn.example.test/unknown-legacy.png'));
  fx.saveFixture({ method: 'GET', path: '/brands/5', lang: 'ar', scope: scope('111') }, 200, { data: { image: 'https://cdn.example.test/new-a.png' } });
  assert.ok(gallery('111').some((i) => i.url.endsWith('new-a.png')));
  for (const [id, name] of [['111', 'WarmA'], ['222', 'WarmB']]) {
    const cart = (await call(id, '/cart/latest')).body.data.cart.id;
    const out = await call(id, `/cart/${cart}/item/77/add`, { method: 'POST', body: { quantity: 1 } });
    assert.equal(out.body.data.cart.items[0].product_name, name);
  }
  config.saveStudioConfig({ store_id: '222' });
  const restarted = await load('store-resources.mjs', '?restart'); restarted.initializeStoreResources();
  assert.deepEqual(restarted.legacyUploadsForStore('222'), []);
  assert.equal(fs.readFileSync(path.join(resources.UPLOADS_DIR, 'old.png'), 'utf8'), 'old upload');
});

async function serverFor(t, h) {
  const editor = await h.load('editor-api.mjs'), studio = await h.load('studio-api.mjs'), store = await h.load('store-api/index.mjs'), pages = await h.load('sim-pages.mjs');
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api-editor/')) return editor.handleEditorApi(req, res, url);
    if (url.pathname.startsWith('/api-studio/')) return studio.handleStudioApi(req, res, url);
    if (url.pathname.startsWith('/store/v1')) return store.handleStoreApi(req, res, url);
    if (await editor.serveEditorStatic(req, res, url)) return;
    if (await pages.handleSimPages(req, res, url)) return;
    res.writeHead(404); res.end();
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (route, { storeId = '111', method = 'GET', body, raw } = {}) => fetch(base + route, { method,
    headers: { origin: base, ...(storeId ? { 'x-studio-store': storeId } : {}), 'content-type': 'application/json' }, body: raw ?? (body && JSON.stringify(body)) });
  return { request, server, base };
}

test('real HTTP upload/gallery/static URLs/reset require pinned context; old media URLs remain valid and never alias a new store', async (t) => {
  const h = await setup(t); const { request } = await serverFor(t, h);
  fs.mkdirSync(h.resources.UPLOADS_DIR, { recursive: true }); fs.writeFileSync(path.join(h.resources.UPLOADS_DIR, 'old.png'), 'legacy-image');
  const missing = await request('/api-editor/upload?name=test.png', { storeId: null, method: 'POST', raw: 'A' }); assert.equal(missing.status, 428);
  const a = await (await request('/api-editor/upload?name=test.png', { method: 'POST', raw: 'A' })).json();
  assert.match(a.url, /^\/__studio\/uploads\/111\//);
  h.config.saveStudioConfig({ store_id: '222' });
  assert.equal((await request('/api-editor/gallery')).status, 409);
  assert.equal((await request('/api-studio/sim/reset', { method: 'POST' })).status, 409);
  assert.equal((await request('/api-studio/sim/reset', { method: 'POST', storeId: null })).status, 428);
  const b = await (await request('/api-editor/upload?name=test.png', { storeId: '222', method: 'POST', raw: 'B' })).json();
  assert.notEqual(a.url, b.url);
  const galleryB = await (await request('/api-editor/gallery', { storeId: '222' })).json();
  assert.equal(galleryB.store_id, '222'); assert.ok(galleryB.items.some((i) => i.url === b.url)); assert.ok(!galleryB.items.some((i) => i.url === a.url || i.url.endsWith('/old.png')));
  assert.equal(await (await request(a.url)).text(), 'A'); assert.equal(await (await request(b.url)).text(), 'B');
  assert.equal(await (await request('/__studio/uploads/old.png')).text(), 'legacy-image');
  assert.equal((await request('/__studio/uploads/222/missing/old.png')).status, 404);
  await request('/api-studio/sim/reset', { storeId: '222', method: 'POST' });
  assert.equal(h.sim.simSummary('111').accounts.length, 1);
});

test('body-in-flight store switch blocks mock writes, uploads, resets and checkout without affecting either store', async (t) => {
  const h = await setup(t); h.state.initializeSimulation();
  const { server, base } = await serverFor(t, h);
  for (const route of ['/store/v1/auth/register', '/api-editor/upload?name=test.png', '/api-studio/sim/reset', '/__studio/checkout?_store=111']) {
    h.config.saveStudioConfig({ store_id: '111', mode: 'mock' });
    const response = new Promise((resolve, reject) => {
      const req = http.request(base + route, { method: 'POST', headers: { origin: base, 'x-studio-store': '111', 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject); req.flushHeaders(); req.write('{');
      server.once('request', () => { setImmediate(() => { h.config.saveStudioConfig({ store_id: '222' }); req.end('}'); }); });
    });
    assert.equal(await response, 409, route);
  }
  assert.equal(h.sim.simSummary('111').accounts.length, 1);
  assert.equal(h.sim.simSummary('222').accounts.length, 0);
  assert.equal(fs.existsSync(h.resources.uploadsForStore('222')), false);
});

test('old mock account/checkout pages are pinned; live mode never exposes local simulation pages', async (t) => {
  const h = await setup(t); const { request } = await serverFor(t, h);
  let page = await request('/__studio/accounts/111'); assert.equal(page.status, 200);
  assert.match(await page.text(), /const STORE_ID="111"/);
  assert.equal((await request('/__studio/accounts/222')).status, 409);
  const checkout = await request('/__studio/checkout?_store=222'); assert.equal(checkout.status, 409);
  h.config.saveStudioConfig({ mode: 'live' });
  assert.equal((await request('/__studio/accounts/111')).status, 410);
  assert.equal((await request('/__studio/checkout?_store=111')).status, 410);
});

test('in-flight simulation product fetch stays bound to original store after config switches; events identify the owner', async (t) => {
  const h = await setup(t, { legacy: false });
  const a = (await h.call('111', '/cart/latest')).body.data.cart.id;
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  let release, entered; const ready = new Promise((resolve) => { entered = resolve; });
  globalThis.fetch = async (url, options) => {
    assert.equal(options.headers['x-studio-store'], '111'); entered();
    await new Promise((resolve) => { release = resolve; });
    return Response.json({ data: product('CapturedA') });
  };
  const events = []; h.sim.onSimChange((event) => events.push(event));
  const pending = h.call('111', `/cart/${a}/item/77/add`, { method: 'POST', body: { quantity: 1 } });
  await ready; h.config.saveStudioConfig({ store_id: '222' });
  h.sim.rememberProducts('ar', '/products/77/details', { data: product('OtherB') }, '222');
  release();
  // Return product on subsequent pricing reads without another blocked fetch.
  globalThis.fetch = async () => Response.json({ data: product('CapturedA') });
  const result = await pending;
  assert.equal(result.body.data.cart.store_id, 111);
  assert.ok(events.some((event) => event.store_id === '111' && event.kind === 'cart'));
  assert.equal(h.sim.simSummary('222').carts, 0);
});

test('mock SSR restores selected-store SDK token; full reset revokes old tokens even when account IDs are reused', async (t) => {
  const h = await setup(t, { legacy: false });
  const a = await h.register('111', 'BeforeResetA'), b = await h.register('222', 'OtherB');
  const req = { headers: { host: 'localhost:5180', cookie: `token=${b}; studio_token_111=${a}; studio_token_222=${b}` } };
  const auth = h.sim.simulationAuthForPage(req, '111');
  assert.ok(auth.cookie.includes(`token=${a}`)); assert.ok(auth.setCookies.some((v) => v.startsWith(`token=${a};`)));
  assert.equal(h.sim.simulationAuthForPage(req, '333').cookie.includes('; token='), false);
  h.sim.resetSimulation({ storeId: '111' });
  await h.register('111', 'AfterResetA');
  assert.equal((await h.call('111', '/auth/user', { token: a, cookie: false })).status, 401);
  assert.equal((await h.call('222', '/auth/user', { token: b, cookie: false })).status, 200);
});

test('resource owner record is persistent, corruption is an error, and side fixtures never inherit another store', async (t) => {
  const h = await setup(t, { legacy: false }); h.resources.initializeStoreResources();
  h.fx.saveFixture({ method: 'GET', path: '/rating/summary/77', lang: 'ar', scope: scope('111') }, 200, { data: [{ image: 'https://cdn.example.test/a.png' }] });
  const hit = h.fx.findSideFixture({ method: 'GET', path: '/rating/summary/88', lang: 'ar', scope: scope('222') });
  assert.equal(hit.kind, 'empty');
  assert.equal(h.resources.fixtureBelongsToStore({ request: { scope: '{bad' } }, '111', { allowLegacy: true }), false);
  fs.writeFileSync(h.resources.RESOURCE_MIGRATION_FILE, '{bad');
  const fresh = await h.load('store-resources.mjs', '?corrupt');
  assert.throws(() => fresh.initializeStoreResources(), SyntaxError);
});

test('real frontend gallery ignores late responses/selections and upload completion from a previous store', async (t) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="gallery-overlay"><div id="gal-grid"></div><input id="gal-search"><button id="gallery-close"></button></div>', { url: 'http://localhost:5180/editor/' });
  const before = { document: globalThis.document, fetch: globalThis.fetch };
  globalThis.document = dom.window.document;
  const core = await import('../editor/js/core.js'), fields = await import('../editor/js/fields.js');
  t.after(() => { Object.assign(globalThis, before); dom.window.close(); });
  const pending = [];
  globalThis.fetch = (url, options) => new Promise((resolve) => { pending.push({ url, options, resolve }); });
  const picked = [];
  core.ED.storeId = '111'; core.ED.gallery = null; fields.openGallery((url) => picked.push(url));
  assert.equal(pending[0].options.headers['x-studio-store'], '111');
  core.ED.storeId = '222'; core.ED.gallery = null; fields.openGallery((url) => picked.push(url));
  pending[0].resolve(Response.json({ store_id: '111', items: [{ url: 'https://cdn.example.test/a.png', name: 'A' }] }));
  await new Promise(setImmediate);
  assert.equal(core.ED.gallery, null); assert.equal(document.querySelectorAll('.gal-item').length, 0);
  pending[1].resolve(Response.json({ store_id: '222', items: [{ url: 'https://cdn.example.test/b.png', name: 'B' }] }));
  await new Promise(setImmediate);
  assert.equal(core.ED.gallery[0].name, 'B');
  const button = document.querySelector('.gal-item');
  core.ED.storeId = '111'; button.click(); assert.deepEqual(picked, []);
  const upload = fields.uploadImage(new dom.window.File(['a'], 'test.png', { type: 'image/png' }));
  core.ED.storeId = '222'; pending[2].resolve(Response.json({ ok: true, store_id: '111', url: '/__studio/uploads/111/a.png' }));
  await assert.rejects(upload, /تغيّر المتجر أثناء الرفع/);
});

test('mock SDK storage adapter scopes token/user/cart before initialization without touching live keys or other stores', async () => {
  const { JSDOM } = await import('jsdom');
  const { installSimulationStorage } = await import('../client/simulation-storage.js');
  const first = new JSDOM('', { url: 'http://localhost:5180' }), w = first.window;
  const token = `header.${Buffer.from(JSON.stringify({ sim: true, store_id: 111 })).toString('base64url')}.signature`;
  const rawGet = w.Storage.prototype.getItem;
  w.localStorage.setItem('token', JSON.stringify('real-live-token'));
  w.localStorage.setItem('cart', JSON.stringify({ id: 'real-cart' }));
  w.document.cookie = `token=${token}; Path=/`;
  installSimulationStorage({ mode: 'mock', storeId: '111' }, w);
  assert.equal(JSON.parse(w.localStorage.getItem('token')), token);
  w.localStorage.setItem('cart', JSON.stringify({ id: 'mock-a' }));
  w.sessionStorage.setItem('user', JSON.stringify({ id: 123 }));
  w.localStorage.setItem('language', 'ar');
  assert.equal(w.localStorage.getItem('studio:sim:111:cart'), '{"id":"mock-a"}');
  assert.equal(w.localStorage.getItem('studio:sim:111:token'), JSON.stringify(token));
  assert.equal(w.sessionStorage.getItem('studio:sim:111:user'), '{"id":123}');
  // New document, same persisted browser storage, but different selected mock store.
  const second = new JSDOM('', { url: 'http://localhost:5180' }), b = second.window;
  for (let i = 0; i < w.localStorage.length; i++) { const k = w.localStorage.key(i); b.localStorage.setItem(k, rawGet.call(w.localStorage, k)); }
  assert.equal(b.localStorage.getItem('token'), JSON.stringify('real-live-token'));
  assert.equal(b.localStorage.getItem('cart'), '{"id":"real-cart"}');
  installSimulationStorage({ mode: 'mock', storeId: '222' }, b);
  assert.equal(b.localStorage.getItem('cart'), null); assert.equal(b.localStorage.getItem('token'), null);
  b.localStorage.setItem('cart', '{"id":"mock-b"}');
  assert.equal(b.localStorage.getItem('studio:sim:111:cart'), '{"id":"mock-a"}');
  const live = new JSDOM('', { url: 'http://localhost:5180' });
  const get = live.window.Storage.prototype.getItem;
  installSimulationStorage({ mode: 'live', storeId: '111' }, live.window);
  assert.equal(live.window.Storage.prototype.getItem, get); assert.equal(live.window.__STUDIO_SIM_STORAGE__, undefined);
  first.window.close(); second.window.close(); live.window.close();
});

test('unscoped fixture ownership uses recorded settings evidence, not a newly selected unrelated boot store', async (t) => {
  const h = await setup(t, { legacy: false });
  h.fx.saveFixture({ method: 'GET', path: '/store/settings', lang: 'ar' }, 200, { data: { store: { id: 222 } } });
  h.fx.saveFixture({ method: 'GET', path: '/products', lang: 'ar' }, 200, { data: [product('legacy-b')] });
  const plan = h.resources.initializeStoreResources();
  assert.equal(plan.owner_store_id, '111'); assert.equal(plan.legacy_fixture_store_id, '222');
  const req = { method: 'GET', path: '/products', lang: 'ar', scope: scope('111') };
  assert.equal(h.fx.findFixture(req, { allowLegacy: true }), null);
  assert.ok(h.fx.findFixture({ ...req, scope: scope('222') }, { allowLegacy: true }));
  h.config.saveStudioConfig({ store_id: '333' });
  const fresh = await h.load('store-resources.mjs', '?fixture-owner');
  assert.equal(fresh.initializeStoreResources().legacy_fixture_store_id, '222');
});

test('simulation LRU eviction and module restart retain per-store accounts and signing keys', async (t) => {
  const h = await setup(t, { legacy: false });
  const token = await h.register('111', 'LRU_A');
  for (let i = 1000; i < 1035; i++) await h.register(String(i), 'LRU_' + i);
  assert.equal((await h.call('111', '/auth/user', { token, cookie: false })).status, 200);
  const fresh = await h.load('store-api/simulation-state.mjs', '?lru-restart');
  assert.equal(Object.keys(fresh.withSimulationStore('111', fresh.simulationDb).accounts).length, 1);
  assert.equal(Object.keys(fresh.withSimulationStore('1034', fresh.simulationDb).accounts).length, 1);
  assert.equal(Object.keys(fresh.withSimulationStore('9999', fresh.simulationDb).accounts).length, 0);
});
