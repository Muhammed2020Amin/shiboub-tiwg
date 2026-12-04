import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

// Only disposable state is touched. No SDK, real customer, or upstream requests.
const root = fileURLToPath(new URL('../', import.meta.url));
async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-order-loyalty-'));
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

const localScope = store => JSON.stringify([store, '', '', '', '', '', 'engine']);
const program = () => ({ id: 10, loyalty_program_id: 10, name: 'Explicit local test program',
  customer: { id: 999, first_name: 'Recorded', last_name: 'Customer', email: 'recorded@example.test', loyalty_program_points: 9000 },
  points: [{ id: 11, type: 'action', key: 'VISIT_STORE', name: 'Explicit test action', description: 'Test fixture only',
    points: 1, icon: 'sicon-star', color: '#000000', url: '', status: true, is_completed: true, target_url: '',
    share_store_url: '', steps: [], branches: [], conditions: [] }], prizes: [] });
const ledger = (state, c, balance, completed = []) => state.withSimulationStore(c.storeId, () => {
  const account = state.simulationDb().accounts[c.ident().account.id];
  account.loyalty = { balance, completed, transactions: [1, 2, 3].map(id => ({ key: 'LOCAL_TEST', expires_at: 1900000000,
    type: 'local-test', amount: id, order_id: 0, redeemed_at: null, status: 'active', created_at: 1700000000 + id })) };
  state.persistSimulation();
});
async function orders(t, count = 4) {
  const env = await setup(t), c = env.client(); await c.register(); const list = [];
  for (let i = 0; i < count; i++) list.push(await env.placeOrder(c));
  return { ...env, c, list };
}

test('order filters use persisted status slug/id and feedback_status with AND semantics, not guessed rating states', async t => {
  const { c, list, state } = await orders(t);
  state.withSimulationStore('111', () => {
    list[0].status = { id: 2, slug: 'completed', name: 'Completed' }; list[0].feedback_status = 'submitted';
    list[1].status = { id: 2, slug: 'completed', name: 'Completed' }; list[1].feedback_status = 'pending';
    list[2].feedback_status = 'pending'; list[3].ratings = [{ status: 'pending' }]; state.persistSimulation();
  });
  assert.deepEqual((await c.call('/orders?status=completed')).body.data.map(o => o.id), [list[1].id, list[0].id]);
  assert.deepEqual((await c.call('/orders?status=2&feedback_status=pending')).body.data.map(o => o.id), [list[1].id]);
  assert.equal((await c.call('/orders?feedback_status=pending')).body.data.length, 2);
  const unknown = await c.call('/orders?status=not-a-real-status&page=99');
  assert.deepEqual(unknown.body.data, []); assert.equal(unknown.body.cursor.count, 0);
});

test('with_items is opt-in, strips private detail fields, and list response mutation cannot alter order snapshots', async t => {
  const { c, list, state } = await orders(t, 1), o = list[0];
  const before = JSON.stringify(o);
  const basic = (await c.call('/orders')).body.data[0];
  assert.equal(Object.hasOwn(basic, 'items'), false);
  for (const key of ['customer', 'receiver', 'payment', 'source', 'ratings']) assert.equal(Object.hasOwn(basic, key), false);
  const full = (await c.call('/orders?with_items=1')).body.data[0]; assert.equal(full.items.length, 1);
  full.items[0].name = 'Mutated response'; full.amounts.total.amount = 999;
  assert.equal(state.withSimulationStore('111', () => JSON.stringify(state.simulationDb().orders[o.id])), before);
  for (const value of ['0', 'false']) assert.equal(Object.hasOwn((await c.call('/orders?with_items=' + value)).body.data[0], 'items'), false);
});

test('order pages and opaque next/previous cursors preserve filters, size and with_items when only cursor is returned', async t => {
  const { c, list } = await orders(t, 4);
  const first = await c.call('/orders?status=under_review&with_items=1&per_page=2');
  assert.equal(first.body.data.length, 2); assert.equal(first.body.cursor.current, 1); assert.equal(first.body.cursor.count, 4);
  assert.equal(first.body.cursor.previous, null); assert.equal(typeof first.body.cursor.next, 'string');
  const second = await c.call('/orders?cursor=' + encodeURIComponent(first.body.cursor.next));
  assert.equal(second.status, 200); assert.equal(second.body.cursor.current, 2); assert.equal(second.body.cursor.next, null);
  assert.deepEqual(second.body.data.map(o => o.id), [list[1].id, list[0].id]); assert.equal(second.body.data[0].items.length, 1);
  const previous = await c.call('/orders?cursor=' + encodeURIComponent(second.body.cursor.previous));
  assert.deepEqual(previous.body.data, first.body.data);
  const direct = await c.call('/orders?page=2&per_page=2'); assert.deepEqual(direct.body.data.map(o => o.id), [list[1].id, list[0].id]);
});

test('invalid page/flag/cursor inputs reject instead of silently returning every order', async t => {
  const { c } = await orders(t, 3);
  for (const query of ['page=0', 'page=-1', 'page=1.5', 'page=Infinity', 'page=9007199254740992', 'per_page=101', 'per_page=0', 'with_items=yes', 'cursor=garbage', 'cursor=https%3A%2F%2Fevil.example'])
    assert.equal((await c.call('/orders?' + query)).status, 422, query);
  const token = (await c.call('/orders?per_page=1')).body.cursor.next;
  const changed = token.slice(0, -2) + (token.endsWith('aa') ? 'bb' : 'aa');
  assert.equal((await c.call('/orders?cursor=' + encodeURIComponent(changed))).status, 422);
  for (const extra of ['page=1', 'per_page=2', 'status=completed', 'feedback_status=pending', 'with_items=1'])
    assert.equal((await c.call('/orders?cursor=' + encodeURIComponent(token) + '&' + extra)).status, 422, extra);
});

test('order ownership is rechecked despite duplicate, stale, inherited or another account references; cursor cannot cross customers/stores', async t => {
  const { c, state, client, placeOrder } = await orders(t, 3), other = client(), store = client('222'), guest = client();
  await other.register('other@example.test'); await store.register(); const foreign = await placeOrder(other);
  const token = (await c.call('/orders?per_page=1')).body.cursor.next;
  for (const visitor of [other, store]) assert.equal((await visitor.call('/orders?cursor=' + encodeURIComponent(token))).status, 422);
  assert.equal((await guest.call('/orders')).status, 401);
  state.withSimulationStore('111', () => {
    const account = state.simulationDb().accounts[c.ident().account.id];
    account.orders.push(foreign.id, foreign.id, 'constructor', 'missing', account.orders[0]);
  });
  const out = await c.call('/orders'); assert.equal(out.status, 200); assert.equal(out.body.data.length, 3);
  assert.ok(!out.body.data.some(o => o.id === foreign.id));
});

test('cursors explicitly expire on a changed order dataset, rather than duplicate or skip entries silently', async t => {
  const { c, placeOrder } = await orders(t, 3), first = await c.call('/orders?per_page=1');
  await placeOrder(c);
  const stale = await c.call('/orders?cursor=' + encodeURIComponent(first.body.cursor.next));
  assert.equal(stale.status, 409); assert.equal(stale.body.error.code, 'LOCAL_CURSOR_STALE');
});

test('valid order cursor survives process restart and GET reads never write active account state', async t => {
  const { c, state, dir } = await orders(t, 3);
  const before = fs.readFileSync(state.simulationFileForStore('111'), 'utf8');
  const token = (await c.call('/orders?per_page=1')).body.cursor.next;
  const cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; '), moduleUrl = pathToFileURL(path.join(dir, 'server/store-api/simulation.mjs')).href;
  const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
    const sim=await import(${JSON.stringify(moduleUrl)}), route='/orders?cursor='+encodeURIComponent(${JSON.stringify(token)});
    console.log(JSON.stringify(await sim.handleSimulation({req:{method:'GET',headers:{host:'localhost:5180',cookie:${JSON.stringify(cookie)}}},url:new URL(route,'http://localhost'),apiPath:'/orders',lang:'ar',storeId:'111'})));
  `], { encoding: 'utf8' }));
  assert.equal(result.status, 200); assert.equal(result.body.cursor.current, 2); assert.equal(result.body.data.length, 1);
  assert.equal(fs.readFileSync(state.simulationFileForStore('111'), 'utf8'), before);
});

test('default order list uses a bounded page instead of all local orders', async t => {
  const { c, state, list } = await orders(t, 1);
  state.withSimulationStore('111', () => {
    const db = state.simulationDb(), account = db.accounts[c.ident().account.id];
    for (let i = 0; i < 20; i++) { const id = db.seq++; db.orders[id] = { ...structuredClone(list[0]), id }; account.orders.unshift(id); }
  });
  const out = await c.call('/orders'); assert.equal(out.body.data.length, 15); assert.equal(out.body.cursor.count, 21);
  assert.equal(typeof out.body.cursor.next, 'string');
});

test('successful recorded loyalty program keeps real rules but never exposes the recorded customer or recorded completion flags', async t => {
  const { client, state, load } = await setup(t), c = client(); const user = await c.register(); ledger(state, c, 25, ['VISIT_STORE']);
  const { simulationOverlay } = await load('store-api/sim-overlay.mjs'), stored = { status: 200, success: true, data: program() }, before = JSON.stringify(stored);
  const ctx = cookie => ({ mode: 'mock', storeId: '111', apiPath: '/loyalty', req: { method: 'GET', headers: { cookie } } });
  const guest = simulationOverlay(ctx(''), 200, stored); assert.equal(guest.data.customer, null); assert.equal(guest.data.points[0].is_completed, false);
  const allowed = simulationOverlay(ctx([...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ')), 200, stored);
  assert.equal(allowed.data.customer.id, user.id); assert.equal(allowed.data.customer.loyalty_program_points, 25);
  assert.notEqual(allowed.data.customer.email, 'recorded@example.test'); assert.equal(allowed.data.points[0].is_completed, true);
  assert.equal(allowed.data.name, stored.data.name); assert.deepEqual(allowed.data.prizes, stored.data.prizes); assert.equal(JSON.stringify(stored), before);
  assert.equal(simulationOverlay({ ...ctx(''), mode: 'live' }, 200, stored), stored);
  assert.equal(simulationOverlay({ ...ctx(''), mode: 'record' }, 200, stored), stored);
  const error = { success: false, error: { message: 'Unavailable' } }; assert.equal(simulationOverlay(ctx(''), 400, error), error);
});

test('points balance reads actual local ledger at top level, paginates records, isolates accounts/stores and awards nothing on checkout', async t => {
  const { c, state, client, placeOrder } = await orders(t, 1), other = client(), store = client('222');
  await other.register('other@example.test'); await store.register(); ledger(state, c, 25);
  const first = await c.call('/balance/points?per_page=2');
  assert.equal(first.body.balance, 25); assert.equal(first.body.data.length, 2); assert.equal(first.body.cursor.next, '2');
  const last = await c.call('/balance/points?per_page=2&page=2'); assert.equal(last.body.data.length, 1); assert.equal(last.body.balance, 25);
  assert.deepEqual((await c.call('/balance/points?per_page=2&cursor=2')).body, last.body);
  for (const visitor of [other, store]) assert.equal((await visitor.call('/balance/points')).body.balance, 0);
  await placeOrder(c); assert.equal((await c.call('/balance/points')).body.balance, 25);
  assert.equal((await client().call('/balance/points')).status, 400);
  assert.equal((await c.call('/balance/points?page=0')).status, 422);
});

test('invalid local points data fails explicitly; resetting kept accounts clears local points without clearing preferences', async t => {
  const { client, state, sim } = await setup(t), c = client(); await c.register();
  for (const value of [{ balance: -1, transactions: [] }, { balance: 25, transactions: {} }, { balance: Infinity, transactions: [] }]) {
    state.withSimulationStore('111', () => { state.simulationDb().accounts[c.ident().account.id].loyalty = value; });
    assert.equal((await c.call('/balance/points')).status, 500);
  }
  ledger(state, c, 25); await c.call('/profile/settings', { method: 'POST', body: { name: 'is_hidden_name', value: true } });
  sim.resetSimulation({ storeId: '111', keepAccounts: true });
  assert.equal((await c.call('/balance/points')).body.balance, 0); assert.equal((await c.call('/auth/user')).body.data.is_hidden_name, true);
});

test('a successful loyalty fixture is opt-in, while an unavailable fixture stays an error rather than becoming a fictional program', async t => {
  const { fx, load, client } = await setup(t), c = client(); await c.register();
  const { applyOverlays, registerOverlay } = await load('store-api/overlays.mjs');
  const { simulationOverlay } = await load('store-api/sim-overlay.mjs'); registerOverlay(simulationOverlay);
  const request = { method: 'GET', path: '/loyalty', query: '', lang: 'ar', scope: localScope('111') };
  fx.saveFixture(request, 400, { status: 400, success: false, error: { message: 'Unavailable' } });
  const failed = fx.findFixture(request).fixture;
  const ctx = { mode: 'mock', storeId: '111', apiPath: '/loyalty', req: { headers: { cookie: [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; '), host: 'localhost:5180' } } };
  assert.equal(applyOverlays(ctx, failed.status, failed.body).success, false);
  fx.saveFixture(request, 200, { status: 200, success: true, data: program() });
  const successful = fx.findFixture(request).fixture, out = applyOverlays(ctx, successful.status, successful.body);
  assert.equal(out.data.customer.id, c.ident().account.id); assert.equal(out.data.customer.loyalty_program_points, 0);
  assert.equal(out.data.loyalty_program_id, 10);
});

test('persisted local loyalty points and completed action flags agree after a fresh process restart', async t => {
  const { client, state, dir } = await setup(t), c = client(); await c.register(); ledger(state, c, 25, ['VISIT_STORE']);
  const cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const moduleUrl = pathToFileURL(path.join(dir, 'server/store-api/simulation.mjs')).href;
  const overlayUrl = pathToFileURL(path.join(dir, 'server/store-api/sim-overlay.mjs')).href;
  const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
    const sim=await import(${JSON.stringify(moduleUrl)}), {simulationOverlay}=await import(${JSON.stringify(overlayUrl)});
    const req={method:'GET',headers:{host:'localhost:5180',cookie:${JSON.stringify(cookie)}}};
    const points=await sim.handleSimulation({req,url:new URL('/balance/points','http://localhost'),apiPath:'/balance/points',lang:'ar',storeId:'111'});
    const program=simulationOverlay({req,apiPath:'/loyalty',mode:'mock',storeId:'111'},200,{data:${JSON.stringify(program())}});
    console.log(JSON.stringify({points,program}));
  `], { encoding: 'utf8' }));
  assert.equal(result.points.body.balance, 25); assert.equal(result.program.data.customer.loyalty_program_points, 25);
  assert.equal(result.program.data.points[0].is_completed, true);
});
