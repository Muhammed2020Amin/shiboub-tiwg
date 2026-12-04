import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import http from 'node:http';

// Only disposable state is touched. No SDK, real customer, or upstream requests.
const root = fileURLToPath(new URL('../', import.meta.url));
async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-catalog-api-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['server', 'client']) fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const load = (name) => import(pathToFileURL(path.join(dir, 'server', name)).href);
  const config = await load('config.mjs');
  config.saveStudioConfig({ store_id: '111', mode: 'mock' });
  const sim = await load('store-api/simulation.mjs'), state = await load('store-api/simulation-state.mjs');
  function client(storeId = '111', initialCookies = []) {
    const cookies = new Map(initialCookies);
    const headers = () => ({ host: 'localhost:5180', cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; ') });
    const call = async (route, { method = 'GET', body, extraHeaders = {} } = {}) => {
      const req = { method, headers: { ...headers(), 'content-type': 'application/json', 's-theme-type': 'react', ...extraHeaders } };
      const out = await sim.handleSimulation({ req, url: new URL(route, 'http://localhost'), apiPath: route.split('?')[0],
        lang: 'ar', rawBody: body !== undefined ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0), storeId, origin: 'http://localhost:5180' });
      for (const value of out?.headers?.['set-cookie'] || []) {
        const [key, ...parts] = value.split(';')[0].split('=');
        if (/Max-Age=0(?:;|$)/.test(value)) cookies.delete(key); else cookies.set(key, parts.join('='));
      }
      return out;
    };
    const register = async (email = 'owner@example.test') => {
      const r = await call('/auth/register', { method: 'POST', body: { first_name: 'Local', last_name: 'Audit', email } });
      assert.equal(r.status, 200); return r.body.data.user;
    };
    const ident = () => sim.identityOf({ headers: headers() }, { create: false, storeId });
    return { call, cookies, register, ident, storeId };
  }
  async function placeOrder(c) {
    sim.rememberProducts('ar', '/products/77/details', { data: { id: 77, name: 'Local product', currency: 'USD',
      price: { amount: 10, currency: 'USD' }, quantity: 100, is_taxable: false, is_require_shipping: false } }, c.storeId);
    const cart = (await c.call('/cart/latest')).body.data.cart.id;
    const added = await c.call(`/cart/${cart}/item/77/add`, { method: 'POST', body: { quantity: 1 } });
    assert.equal(added.status, 200);
    return sim.placeOrder(c.ident(), { address: { city: 'Test', street: 'Disposable' }, allowEstimate: true });
  }
  return { dir, load, config, sim, state, client, placeOrder, fx: await load('store-api/fixtures.mjs') };
}

const scope = (storeId = '111', extra = {}) => JSON.stringify([storeId, extra.currency || '', extra.type || '', extra.branch || '', '', extra.version || '', extra.shape || 'engine']);
const req = (extra = {}) => ({ method: 'GET', path: '/categories', query: '', lang: 'ar', scope: scope(), ...extra });
const category = (id, name = `Category ${id}`, children = []) => ({ id: `hash-${id}`, id_: id, name, url: `https://shop.example.test/ar/c${id}`, image: null, sub_categories: children, items: null });
const detail = (fx, id, node, extra = {}) => fx.saveFixture({ method: 'GET', path: `/categories/${id}`, query: '', lang: 'ar', scope: scope(), ...extra }, 200, { status: 200, success: true, data: node });
const catalog = async (load) => (await load('store-api/catalog-fixtures.mjs')).findCategoryListFixture;

test('derived categories preserve recorded fields/tree, deduplicate child roots and never mutate/write fixtures', async (t) => {
  const { load, fx, dir } = await setup(t), child = category(2, 'Child'), parent = category(1, 'Parent', [child]);
  detail(fx, 1, parent); detail(fx, 2, child);
  const before = JSON.stringify(fx.allFixtures()), files = fs.readdirSync(path.join(dir, 'data/fixtures'));
  const hit = (await catalog(load))(req());
  assert.equal(hit.kind, 'derived'); assert.equal(hit.approximate, true); assert.equal(hit.fixture.status, 200);
  assert.deepEqual(hit.fixture.body.data.map(c => c.id), ['hash-1']);
  assert.deepEqual(hit.fixture.body.data[0].sub_categories, [child]);
  hit.fixture.body.data[0].sub_categories[0].name = 'Mutated response';
  assert.equal(JSON.stringify(fx.allFixtures()), before);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'data/fixtures')), files);
});

test('category derivation isolates store, locale, branch, currency, version and response shape', async (t) => {
  const { load, fx } = await setup(t), find = await catalog(load);
  detail(fx, 1, category(1, 'Arabic'));
  detail(fx, 2, category(2, 'English'), { lang: 'en' });
  detail(fx, 3, category(3, 'Other store'), { scope: scope('222') });
  detail(fx, 4, category(4, 'Branch'), { scope: scope('111', { type: 'branch', branch: '8' }) });
  detail(fx, 5, category(5, 'Version'), { scope: scope('111', { version: '99' }) });
  detail(fx, 6, category(6, 'Currency'), { scope: scope('111', { currency: 'USD' }) });
  detail(fx, 7, category(7, 'Twig'), { scope: scope('111', { shape: 'twig' }) });
  assert.deepEqual(find(req()).fixture.body.data.map(c => c.name), ['Arabic']);
  assert.deepEqual(find(req({ lang: 'en' })).fixture.body.data.map(c => c.name), ['English']);
  assert.deepEqual(find(req({ scope: scope('222') })).fixture.body.data.map(c => c.name), ['Other store']);
  assert.deepEqual(find(req({ scope: scope('111', { type: 'branch', branch: '8' }) })).fixture.body.data.map(c => c.name), ['Branch']);
  assert.deepEqual(find(req({ scope: scope('111', { version: '99' }) })).fixture.body.data.map(c => c.name), ['Version']);
  assert.deepEqual(find(req({ scope: scope('111', { currency: 'USD' }) })).fixture.body.data.map(c => c.name), ['Currency']);
  assert.deepEqual(find(req({ scope: scope('111', { shape: 'twig' }) })).fixture.body.data.map(c => c.name), ['Twig']);
  assert.deepEqual(find(req({ lang: 'fr' })).fixture.body.data, []);
});

test('legacy category details require proven ownership, no extra scope and exact locale; scoped rows win', async (t) => {
  const { load, fx } = await setup(t), find = await catalog(load);
  fx.saveFixture({ method: 'GET', path: '/store/settings', lang: 'ar' }, 200, { data: { store: { id: 111 } } });
  detail(fx, 1, category(1, 'Legacy'), { scope: undefined });
  detail(fx, 2, category(2, 'Only legacy'), { scope: undefined });
  detail(fx, 1, category(1, 'Scoped'));
  assert.deepEqual(find(req()).fixture.body.data.map(c => c.name), ['Scoped', 'Only legacy']);
  assert.deepEqual(find(req({ scope: scope('222') })).fixture.body.data, []);
  assert.deepEqual(find(req({ scope: scope('111', { version: '33' }) })).fixture.body.data, []);
  assert.deepEqual(find(req({ lang: 'en' })).fixture.body.data, []);
});

test('category fallback does not synthesize strict catalog/filter requests or mask error/invalid detail payloads', async (t) => {
  const { load, fx } = await setup(t), find = await catalog(load);
  detail(fx, 1, category(1));
  detail(fx, 2, category(2), { scope: 'bad-json' });
  detail(fx, 3, { id: 3, name: 'missing URL' });
  fx.saveFixture({ method: 'GET', path: '/categories/4', scope: scope(), lang: 'ar' }, 404, { data: category(4) });
  fx.saveFixture({ method: 'GET', path: '/categories/5', scope: scope(), lang: 'ar' }, 200, { success: false, data: category(5) });
  fx.saveFixture({ method: 'GET', path: '/categories/6', scope: scope(), lang: 'ar' }, 200, { data: category(99) });
  for (const request of [req({ method: 'POST' }), req({ path: '/categories/1' }), req({ scope: 'bad-json' }), req({ scope: '[]' }), req({ query: 'page=2' }), req({ query: 'parent_id=1' })]) assert.equal(find(request), null);
  assert.equal(find(req(), { strictCatalog: true }), null);
  assert.deepEqual(find(req()).fixture.body.data.map(c => c.id_), [1]);
  assert.deepEqual(find(req({ query: 'lang=ar' })).fixture.body.data.map(c => c.id_), [1]);
});

test('explicitly empty derived category list is marked partial, not represented as a complete recorded catalog', async (t) => {
  const { load } = await setup(t), hit = (await catalog(load))(req());
  assert.equal(hit.kind, 'derived'); assert.equal(hit.approximate, true);
  assert.deepEqual(hit.fixture.body.data, []);
  assert.equal(hit.fixture.body.simulation.partial, true);
  assert.equal(hit.fixture.body.simulation.source, 'category-detail-fixtures');
});

async function apiServer(t, load) {
  const { handleStoreApi } = await load('store-api/index.mjs');
  const server = http.createServer((req, res) => handleStoreApi(req, res, new URL(req.url, 'http://localhost')).catch(e => { res.writeHead(500); res.end(String(e)); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const call = async (route, headers = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/store/v1${route}`, { headers: { 's-theme-type': 'react', 's-source': 'twilight', lang: 'ar', ...headers } });
    return { status: response.status, source: response.headers.get('x-studio-source'), body: await response.json() };
  };
  return call;
}

test('HTTP categories use derived fallback only in mock, respect strict mode, and preserve recorded success/empty/error precedence', async (t) => {
  const { load, fx } = await setup(t), call = await apiServer(t, load);
  detail(fx, 1, category(1));
  const derived = await call('/categories');
  assert.equal(derived.status, 200); assert.equal(derived.source, 'mock~derived');
  assert.deepEqual(derived.body.data.map(c => c.id_), [1]);
  assert.equal((await call('/categories', { 'x-studio-catalog': '1' })).status, 404);
  for (const [status, body] of [[200, { status: 200, success: true, data: [] }], [200, { status: 200, success: true, data: [category(9)] }], [403, { status: 403, success: false, error: { message: 'Forbidden' } }]]) {
    fx.saveFixture(req(), status, body);
    const recorded = await call('/categories');
    assert.equal(recorded.status, status); assert.equal(recorded.source, 'mock');
    assert.deepEqual(recorded.body, body);
  }
});

test('recorded category aliases deduplicate, malformed children are excluded, and derivation survives fixture reload', async (t) => {
  const { load, fx } = await setup(t), find = await catalog(load);
  detail(fx, 1, category(1, 'Parent', [category(2), { id: 8, name: 'invalid child' }]));
  detail(fx, 'hash-1', category(1, 'Parent', [category(2)]));
  const first = find(req()); assert.equal(first.fixture.body.data.length, 1);
  assert.equal(first.fixture.body.data[0].sub_categories.length, 1);
  fx.reloadFixtures(); assert.deepEqual(find(req()).fixture.body.data, first.fixture.body.data);
});

test('order ratings default to an empty array for an existing owned order and never borrow another order fixture', async (t) => {
  const { client, placeOrder, fx } = await setup(t), c = client(); await c.register(); const o = await placeOrder(c);
  const route = `/orders/${o.id}/ratings`;
  fx.saveFixture({ method: 'GET', path: route, lang: 'ar', scope: scope() }, 200,
    { data: [{ id: 99, rating: 5, content: 'Another recorded customer', status: 'approved', type: 'rating', images: null }] });
  const out = await c.call(route);
  assert.equal(out?.status, 200); assert.deepEqual(out.body.data, []);
});

test('ratings require an authenticated owner; guests, other accounts/stores and a thank-you guest grant cannot read them', async (t) => {
  const { client, placeOrder } = await setup(t), a = client(), b = client(), other = client('222'), guest = client();
  await a.register('a@example.test'); await b.register('b@example.test'); await other.register('a@example.test'); const o = await placeOrder(a);
  const route = `/orders/${o.id}/ratings`;
  assert.equal((await guest.call(route))?.status, 400);
  assert.equal((await b.call(route)).status, 404); assert.equal((await other.call(route)).status, 404);
  assert.equal((await a.call('/orders/123456/ratings')).status, 404);
  for (const id of ['not-a-number', '__proto__', 'constructor', 'toString'])
    assert.equal((await a.call(`/orders/${id}/ratings`)).status, 404);
  await a.call('/auth/logout', { method: 'POST' });
  assert.equal((await a.call(`/orders/${o.id}/thank-you`)).status, 200);
  assert.equal((await a.call(route)).status, 400);
});

test('ratings return only persisted order data, survive restart and do not change snapshots or fabricate reviews', async (t) => {
  const { client, placeOrder, state, dir } = await setup(t), c = client(); await c.register(); const o = await placeOrder(c);
  const ratings = [{ id: 7, rating: 4, content: 'Explicit local test', status: 'pending', type: 'rating', images: ['https://images.example.test/review.jpg'] }];
  state.withSimulationStore('111', () => { state.simulationDb().orders[o.id].ratings = ratings; state.persistSimulation(); });
  const before = fs.readFileSync(state.simulationFileForStore('111'), 'utf8');
  const result = await c.call(`/orders/${o.id}/ratings`);
  assert.equal(result?.status, 200); assert.deepEqual(result.body.data, ratings);
  assert.equal(fs.readFileSync(state.simulationFileForStore('111'), 'utf8'), before);
  const cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; '), moduleUrl = pathToFileURL(path.join(dir, 'server/store-api/simulation.mjs')).href;
  const restart = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
    const sim = await import(${JSON.stringify(moduleUrl)}); const route='/orders/${o.id}/ratings';
    console.log(JSON.stringify(await sim.handleSimulation({req:{method:'GET',headers:{host:'localhost:5180',cookie:${JSON.stringify(cookie)}}},url:new URL(route,'http://localhost'),apiPath:route,lang:'ar',storeId:'111'})));
  `], { encoding: 'utf8' }));
  assert.deepEqual(restart.body.data, ratings);
  await c.call('/profile', { method: 'DELETE' });
  assert.equal((await c.call(`/orders/${o.id}/ratings`)).status, 400);
});

test('HTTP ratings enforce local ownership even if a matching fixture contains private recorded reviews', async (t) => {
  const { client, placeOrder, fx, load } = await setup(t), owner = client(); await owner.register(); const o = await placeOrder(owner), call = await apiServer(t, load);
  const route = `/orders/${o.id}/ratings`;
  fx.saveFixture({ ...req(), path: route }, 200, { data: [{ content: 'Recorded private content' }] });
  assert.equal((await call(route)).status, 400);
  const allowed = await call(route, { cookie: [...owner.cookies].map(([k, v]) => `${k}=${v}`).join('; ') });
  assert.equal(allowed.status, 200); assert.equal(allowed.source, 'sim'); assert.deepEqual(allowed.body.data, []);
});

test('scoped child details override older embedded legacy child fields while preserving the recorded hierarchy', async (t) => {
  const { load, fx } = await setup(t), find = await catalog(load);
  fx.saveFixture({ method: 'GET', path: '/store/settings', lang: 'ar' }, 200, { data: { store: { id: 111 } } });
  detail(fx, 1, category(1, 'Legacy parent', [category(2, 'Old embedded name')]), { scope: undefined });
  detail(fx, 2, category(2, 'Scoped child'));
  const rows = find(req()).fixture.body.data;
  assert.equal(rows.length, 1); assert.equal(rows[0].sub_categories[0].name, 'Scoped child');
  assert.deepEqual(find(req({ scope: scope('111', { shape: 'twig' }) })).fixture.body.data, []);
});

test('invalid stored ratings fail explicitly; ratings responses are independent copies and never authorize through a fixture', async (t) => {
  const { client, placeOrder, state } = await setup(t), c = client(); await c.register(); const o = await placeOrder(c);
  state.withSimulationStore('111', () => { state.simulationDb().orders[o.id].ratings = [{ id: 1, content: 'Stored review' }]; });
  const result = await c.call(`/orders/${o.id}/ratings`); result.body.data[0].content = 'Mutated response';
  assert.equal((await c.call(`/orders/${o.id}/ratings`)).body.data[0].content, 'Stored review');
  state.withSimulationStore('111', () => { state.simulationDb().orders[o.id].ratings = {}; });
  assert.equal((await c.call(`/orders/${o.id}/ratings`)).status, 500);
});
