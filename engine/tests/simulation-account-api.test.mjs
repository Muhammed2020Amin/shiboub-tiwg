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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-account-api-'));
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
  return { dir, load, config, sim, state, client, placeOrder };
}

const seedWallet = (state, c, balance = 12.5, count = 3) => state.withSimulationStore(c.storeId, () => {
  const account = state.simulationDb().accounts[c.ident().account.id];
  account.wallet = { currency: 'USD', balance, transactions: Array.from({ length: count }, (_, i) => ({
    id: i + 1, order_id: null, transaction_type: 'credit', action_type: 'local-test', type: 'local-test', title: 'Local fixture',
    description: 'Explicit test data, not real funds', amount: 1, created_at: 1700000000 + i, expired_at: null,
  })) };
  state.persistSimulation();
});

test('customer account endpoints reject guests while the legacy guest unread count remains zero', async (t) => {
  const { client } = await setup(t), c = client();
  for (const [method, route] of [['GET', '/notifications'], ['PUT', '/notifications/1/read'], ['PUT', '/notifications/read-all'],
    ['GET', '/balance/wallet'], ['DELETE', '/profile']]) {
    const out = await c.call(route, { method });
    assert.equal(out?.status, 401, route); assert.equal(out.body.success, false);
  }
  assert.equal((await c.call('/profile/notifications/unread')).body.data.count, 0);
});

test('new and legacy accounts return valid empty notification and nested wallet contracts without fabricated funds', async (t) => {
  const { client, state } = await setup(t), c = client(); await c.register();
  const notifications = await c.call('/notifications');
  assert.equal(notifications?.status, 200); assert.deepEqual(notifications.body.data, []);
  assert.deepEqual(notifications.body.cursor, { current: 1, previous: null, next: null, count: 0 });
  const wallet = await c.call('/balance/wallet?page=1&per_page=10');
  assert.equal(wallet?.status, 200);
  assert.deepEqual(wallet.body.data, { transactions: { data: [], next_page_url: null }, balance: 0 });
  assert.equal((await c.call('/profile/notifications/unread')).body.data.count, 0);
  state.withSimulationStore('111', () => {
    const a = state.simulationDb().accounts[c.ident().account.id];
    delete a.notifications; delete a.wallet; state.persistSimulation();
  });
  assert.deepEqual((await c.call('/notifications')).body.data, []);
  assert.equal((await c.call('/balance/wallet')).body.data.balance, 0);
});

test('a local order creates a real unread notification; marking one or all changes persisted state idempotently', async (t) => {
  const { client, placeOrder, state } = await setup(t), c = client(); await c.register();
  const first = await placeOrder(c), second = await placeOrder(c);
  const list = (await c.call('/notifications')).body;
  assert.equal(list.data.length, 2); assert.equal(list.cursor.count, 2);
  assert.equal(list.data[0].id, second.id); assert.equal(list.data[1].id, first.id);
  for (const n of list.data) {
    for (const field of ['title', 'color', 'icon', 'url', 'body', 'time_ago']) assert.equal(typeof n[field], 'string', field);
    assert.equal(typeof n.created_at, 'number'); assert.equal(n.is_read, false);
    assert.match(n.url, /^\/ar\/account\/orders\/\d+$/);
  }
  assert.equal((await c.call('/profile/notifications/unread')).body.data.count, 2);
  for (let i = 0; i < 2; i++) assert.equal((await c.call(`/notifications/${first.id}/read`, { method: 'PUT' })).status, 200);
  assert.equal((await c.call('/profile/notifications/unread')).body.data.count, 1);
  const persisted = JSON.parse(fs.readFileSync(state.simulationFileForStore('111'), 'utf8'));
  assert.equal(persisted.accounts[c.ident().account.id].notifications.find(n => n.id === first.id).is_read, true);
  assert.equal((await c.call('/notifications/read-all', { method: 'PUT' })).status, 200);
  assert.equal((await c.call('/profile/notifications/unread')).body.data.count, 0);
  assert.ok((await c.call('/notifications')).body.data.every(n => n.is_read));
  assert.equal((await c.call('/notifications/123/read', { method: 'PUT' })).status, 404);
});

test('notification writes and wallet reads are isolated by account and store', async (t) => {
  const { client, placeOrder, state } = await setup(t), a = client(), b = client(), c = client('222');
  await a.register('a@example.test'); await b.register('b@example.test'); await c.register('a@example.test');
  const o = await placeOrder(a); seedWallet(state, a);
  for (const outsider of [b, c]) {
    assert.deepEqual((await outsider.call('/notifications')).body.data, []);
    assert.equal((await outsider.call(`/notifications/${o.id}/read`, { method: 'PUT' })).status, 404);
    assert.equal((await outsider.call('/balance/wallet')).body.data.balance, 0);
    await outsider.call('/notifications/read-all', { method: 'PUT' });
  }
  assert.equal((await a.call('/profile/notifications/unread')).body.data.count, 1);
  assert.equal((await a.call('/balance/wallet')).body.data.balance, 12.5);
});

test('wallet pagination preserves nested contract, stable balance and a local next URL; invalid paging is rejected', async (t) => {
  const { client, state } = await setup(t), c = client(); await c.register(); seedWallet(state, c);
  const first = (await c.call('/balance/wallet?page=1&per_page=2')).body.data;
  assert.equal(first.balance, 12.5); assert.deepEqual(first.transactions.data.map(x => x.id), [1, 2]);
  const next = new URL(first.transactions.next_page_url); assert.equal(next.origin, 'http://localhost:5180');
  assert.equal(next.pathname, '/store/v1/balance/wallet'); assert.equal(next.searchParams.get('page'), '2');
  const last = (await c.call(next.pathname.replace('/store/v1', '') + next.search)).body.data;
  assert.equal(last.balance, 12.5); assert.deepEqual(last.transactions.data.map(x => x.id), [3]);
  assert.equal(last.transactions.next_page_url, null);
  assert.deepEqual((await c.call('/balance/wallet?page=99')).body.data.transactions.data, []);
  for (const query of ['page=0', 'page=-1', 'page=1.5', 'page=no', 'per_page=0', 'per_page=101', 'per_page=Infinity', 'page=9007199254740992']) {
    assert.equal((await c.call('/balance/wallet?' + query)).status, 422, query);
    assert.equal((await c.call('/notifications?' + query)).status, 422, query);
  }
  assert.equal((await c.call('/balance/wallet', { extraHeaders: { currency: 'EUR' } })).status, 409);
  assert.equal((await c.call('/balance/wallet', { extraHeaders: { currency: 'USD' } })).status, 200);
});

test('notification paging exposes numeric cursor/count and reset clears generated account data without losing preferences', async (t) => {
  const { client, placeOrder, sim } = await setup(t), c = client(); await c.register(); await placeOrder(c); await placeOrder(c);
  const first = (await c.call('/notifications?page=1&per_page=1')).body;
  assert.equal(first.data.length, 1); assert.deepEqual(first.cursor, { current: 1, previous: null, next: 2, count: 2 });
  const second = (await c.call('/notifications?page=2&per_page=1')).body;
  assert.deepEqual(second.cursor, { current: 2, previous: 1, next: null, count: 2 });
  await c.call('/profile/settings', { method: 'POST', body: { name: 'is_notifiable', value: false } });
  sim.resetSimulation({ keepAccounts: true, storeId: '111' });
  assert.deepEqual((await c.call('/notifications')).body.data, []);
  assert.equal((await c.call('/auth/user')).body.data.is_notifiable, false);
});

test('DELETE profile removes only the caller and owned data, revokes old tokens and grants, and allows a fresh registration', async (t) => {
  const { client, placeOrder, state } = await setup(t), a = client(), b = client(), otherStore = client('222');
  const user = await a.register('delete-me@example.test'); await b.register('keep@example.test'); await otherStore.register('delete-me@example.test');
  const mine = await placeOrder(a), theirs = await placeOrder(b); seedWallet(state, a);
  const oldCookies = [...a.cookies], oldToken = a.cookies.get('token');
  const staleSession = client('111', oldCookies), bearerOnly = client();
  const result = await a.call('/profile', { method: 'DELETE', body: { id: b.ident().account.id } });
  assert.equal(result?.status, 200); assert.ok(result.headers['set-cookie'].every(c => c.includes('Max-Age=0')));
  assert.equal(a.cookies.has('token'), false);
  for (const c of [a, staleSession]) {
    assert.equal((await c.call('/auth/user')).status, 401);
    assert.equal((await c.call('/auth/refresh', { method: 'POST' })).status, 401);
    assert.equal((await c.call(`/orders/${mine.id}/thank-you`)).status, 404);
    assert.equal((await c.call(`/checkout/thank-you/${mine.id}`)).status, 410);
    assert.equal((await c.call('/profile', { method: 'DELETE' })).status, 401);
  }
  assert.equal((await bearerOnly.call('/notifications', { extraHeaders: { authorization: `Bearer ${oldToken}` } })).status, 401);
  assert.equal((await b.call(`/orders/${theirs.id}`)).status, 200);
  assert.equal((await otherStore.call('/auth/user')).status, 200);
  const persisted = JSON.parse(fs.readFileSync(state.simulationFileForStore('111'), 'utf8'));
  assert.equal(persisted.accounts[user.id], undefined); assert.equal(persisted.orders[mine.id], undefined);
  assert.ok(!Object.values(persisted.carts).some(c => String(c.owner?.account) === String(user.id)));
  assert.ok(!Object.values(persisted.sessions).some(s => Object.values(s.thankYouOrders || {}).some(g => String(g.accountId) === String(user.id))));
  assert.ok(!JSON.stringify(persisted).includes('delete-me@example.test'));
  const fresh = await a.register('delete-me@example.test'); assert.notEqual(fresh.id, user.id);
  assert.deepEqual((await a.call('/notifications')).body.data, []);
  assert.equal((await a.call('/balance/wallet')).body.data.balance, 0);
});

test('failed account-delete persistence restores active state and emits no logout cookies', async (t) => {
  const { client, placeOrder, state } = await setup(t), c = client(); await c.register(); const o = await placeOrder(c);
  const file = state.simulationFileForStore('111'), before = fs.readFileSync(file, 'utf8');
  const blocked = `${file}.${process.pid}.tmp`; fs.mkdirSync(blocked);
  let result; try { result = await c.call('/profile', { method: 'DELETE' }); } finally { fs.rmdirSync(blocked); }
  assert.equal(result?.status, 500); assert.equal(result.headers?.['set-cookie'], undefined);
  assert.equal((await c.call('/auth/user')).status, 200); assert.equal((await c.call(`/orders/${o.id}`)).status, 200);
  assert.equal((await c.call('/profile/notifications/unread')).body.data.count, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('read-state persistence failures roll back notification flags instead of reporting a false success', async (t) => {
  const { client, placeOrder, state } = await setup(t), c = client(); await c.register(); const o = await placeOrder(c);
  const file = state.simulationFileForStore('111'), blocked = `${file}.${process.pid}.tmp`; fs.mkdirSync(blocked);
  try {
    assert.equal((await c.call(`/notifications/${o.id}/read`, { method: 'PUT' }))?.status, 500);
    assert.equal((await c.call('/notifications/read-all', { method: 'PUT' })).status, 500);
  } finally { fs.rmdirSync(blocked); }
  assert.equal((await c.call('/profile/notifications/unread')).body.data.count, 1);
  assert.equal((await c.call('/notifications')).body.data[0].is_read, false);
});

test('notification read state, seeded wallet and account deletion survive separate fresh Node processes', async (t) => {
  const { dir, client, placeOrder, state } = await setup(t), c = client(); await c.register(); const o = await placeOrder(c);
  seedWallet(state, c); await c.call(`/notifications/${o.id}/read`, { method: 'PUT' });
  const cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const moduleUrl = pathToFileURL(path.join(dir, 'server/store-api/simulation.mjs')).href;
  const run = () => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
    const sim = await import(${JSON.stringify(moduleUrl)});
    const call = path => sim.handleSimulation({req:{method:'GET',headers:{host:'localhost:5180',cookie:${JSON.stringify(cookie)}}},url:new URL(path,'http://localhost'),apiPath:path,lang:'ar',storeId:'111'});
    console.log(JSON.stringify({n:await call('/notifications'),w:await call('/balance/wallet'),u:await call('/auth/user')}));
  `], { encoding: 'utf8' }));
  const before = run(); assert.equal(before.n?.body.data[0].is_read, true); assert.equal(before.w?.body.data.balance, 12.5);
  assert.equal((await c.call('/profile', { method: 'DELETE' })).status, 200);
  const after = run(); for (const x of Object.values(after)) assert.equal(x.status, 401);
});

test('an in-flight checkout cannot recreate a deleted account order after an awaited catalog read', async (t) => {
  const { client, state, sim } = await setup(t), c = client(); await c.register();
  sim.configureCommerce({ currency: 'USD', tax_rate_percent: 0, shipping_cost: 0 }, '111');
  const cart = (await c.call('/cart/latest')).body.data.cart.id;
  state.withSimulationStore('111', () => { state.simulationDb().carts[cart].items.push({ id: 1, product_id: 88, quantity: 1, currency: 'USD' }); });
  let resolveFetch, entered;
  const ready = new Promise(r => { entered = r; }), pending = new Promise(r => { resolveFetch = r; });
  const originalFetch = globalThis.fetch; globalThis.fetch = () => { entered(); return pending; };
  try {
    const checkout = sim.placeOrder(c.ident(), { address: { city: 'Test', street: 'Temporary' }, allowEstimate: true });
    const rejected = assert.rejects(checkout, { statusCode: 401 });
    await ready; assert.equal((await c.call('/profile', { method: 'DELETE' }))?.status, 200);
    resolveFetch(new Response(JSON.stringify({ data: { id: 88, name: 'Delayed', price: { amount: 10, currency: 'USD' }, currency: 'USD', quantity: 10, is_taxable: false, is_require_shipping: false } }), { status: 200 }));
    await rejected;
    assert.equal(state.withSimulationStore('111', () => Object.keys(state.simulationDb().orders).length), 0);
  } finally { globalThis.fetch = originalFetch; }
});

test('nonempty wallets need a known currency and invalid local monetary state never masquerades as a zero balance', async (t) => {
  const { client, state } = await setup(t), c = client(); await c.register(); seedWallet(state, c);
  state.withSimulationStore('111', () => { delete state.simulationDb().accounts[c.ident().account.id].wallet.currency; });
  const unknown = await c.call('/balance/wallet');
  assert.equal(unknown.status, 503); assert.equal(unknown.body.error.code, 'MOCK_WALLET_CURRENCY_UNAVAILABLE');
  for (const wallet of [{ balance: Infinity, transactions: [] }, { balance: 2, transactions: {} }]) {
    state.withSimulationStore('111', () => { state.simulationDb().accounts[c.ident().account.id].wallet = wallet; });
    assert.equal((await c.call('/balance/wallet')).status, 500);
  }
});
