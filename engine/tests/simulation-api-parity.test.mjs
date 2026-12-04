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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-api-parity-'));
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

test('profile settings persist real booleans and agree across auth/user, configUser and settings overlay', async (t) => {
  const { sim, state, load, client } = await setup(t), c = client();
  const user = await c.register();
  for (const [name, value] of [['is_notifiable', false], ['is_hidden_name', true]]) {
    const r = await c.call('/profile/settings', { method: 'POST', body: { name, value } });
    assert.equal(r.status, 200);
    assert.equal((await c.call('/auth/user')).body.data[name], value);
  }
  const account = state.withSimulationStore('111', () => state.simulationDb().accounts[user.id]);
  const configUser = sim.configUser(account, {}, '111');
  assert.equal(configUser.is_notifiable, false); assert.equal(configUser.is_hidden_name, true);
  const { simulationOverlay } = await load('store-api/sim-overlay.mjs');
  const result = simulationOverlay({ mode: 'mock', storeId: '111', apiPath: '/store/settings', req: { headers: { host: 'localhost:5180', cookie: [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } } },
    200, { data: { user: { type: 'guest', is_notifiable: true, is_hidden_name: false } } });
  assert.equal(result.data.user.is_notifiable, false); assert.equal(result.data.user.is_hidden_name, true);
  const persisted = JSON.parse(fs.readFileSync(state.simulationFileForStore('111'), 'utf8'));
  assert.equal(persisted.accounts[user.id].is_notifiable, false);
  assert.equal(persisted.accounts[user.id].is_hidden_name, true);
  const repeat = await c.call('/profile/settings', { method: 'POST', body: { name: 'is_hidden_name', value: true } });
  assert.equal(repeat.status, 200); // idempotent
});

test('profile settings reject invalid names/values and guests without mass assignment or false success', async (t) => {
  const { client } = await setup(t), c = client(), guest = client();
  assert.equal((await guest.call('/profile/settings', { method: 'POST', body: { name: 'is_hidden_name', value: true } })).status, 401);
  await c.register();
  for (const body of [{}, null, [], { name: 'is_notifiable' }, { name: 'is_notifiable', value: 'false' },
    { name: 'is_notifiable', value: 0 }, { name: 'is_notifiable', value: null }, { name: 'id', value: true },
    { name: '__proto__', value: true }, { name: 'constructor', value: true }, { name: 'first_name', value: true }]) {
    const out = await c.call('/profile/settings', { method: 'POST', body });
    assert.equal(out.status, 422, JSON.stringify(body)); assert.equal(out.body.success, false);
  }
  await c.call('/profile/settings', { method: 'POST', body: { name: 'is_hidden_name', value: true, first_name: 'Injected' } });
  const after = (await c.call('/auth/user')).body.data;
  assert.equal(after.first_name, 'Local'); assert.equal(after.is_notifiable, true); assert.equal(after.is_hidden_name, true);
  await c.call('/profile/update', { method: 'POST', body: { first_name: 'Updated', is_hidden_name: false } });
  assert.equal((await c.call('/auth/user')).body.data.is_hidden_name, true);
});

test('preference defaults are backward compatible and updates are account/store scoped', async (t) => {
  const { sim, client } = await setup(t), a = client(), b = client(), otherStore = client('222');
  await a.register('a@example.test'); await b.register('b@example.test'); await otherStore.register('a@example.test');
  assert.equal((await a.call('/auth/user')).body.data.is_notifiable, true);
  assert.equal((await a.call('/auth/user')).body.data.is_hidden_name, false);
  await a.call('/profile/settings', { method: 'POST', body: { name: 'is_notifiable', value: false } });
  for (const c of [b, otherStore]) assert.equal((await c.call('/auth/user')).body.data.is_notifiable, true);
  await a.call('/profile/settings', { method: 'POST', body: { name: 'is_notifiable', value: true } });
  assert.equal((await a.call('/auth/user')).body.data.is_notifiable, true);
  assert.equal(sim.configUser({ id: 1 }, {}, '111').is_hidden_name, false);
});

test('thank-you order has React and component shapes, and existing order API remains owner-only', async (t) => {
  const { client, placeOrder } = await setup(t), c = client(); await c.register();
  const o = await placeOrder(c);
  const react = await c.call(`/orders/${o.id}/thank-you`);
  assert.equal(react?.status, 200); assert.equal(react.body.data.id, o.id);
  assert.equal(react.body.data.amounts.total.currency, 'USD');
  assert.equal(react.body.data.items[0].quantity, 1);
  const twig = await c.call(`/orders/${o.id}/thank-you`, { extraHeaders: { 's-theme-type': '' } });
  assert.equal(twig.status, 200); assert.equal(typeof twig.body.data.total, 'number');
  assert.equal(typeof twig.body.data.items[0].product.image, 'object');
  assert.equal((await c.call(`/orders/${o.id}`)).status, 200);
  assert.equal((await c.call(`/checkout/thank-you/${o.id}`)).status, 200);
  assert.ok(!JSON.stringify(react.body).includes('thankYouOrders'));
});

test('thank-you guest access requires the checkout session, expires, and cannot authorize another account/store', async (t) => {
  const { client, placeOrder, state } = await setup(t), owner = client(), stranger = client(), other = client();
  await owner.register(); const o = await placeOrder(owner);
  const route = `/orders/${o.id}/thank-you`, legacy = `/checkout/thank-you/${o.id}`;
  assert.equal((await stranger.call(route))?.status, 404);
  assert.equal((await stranger.call(legacy)).status, 410);
  await other.register('other@example.test'); assert.equal((await other.call(route)).status, 404);
  const copiedSessionOtherAccount = client('111', other.cookies);
  copiedSessionOtherAccount.cookies.set('studio_sim_111', owner.cookies.get('studio_sim_111'));
  assert.equal((await copiedSessionOtherAccount.call(route)).status, 404);
  const copiedOtherStore = client('222', owner.cookies);
  assert.equal((await copiedOtherStore.call(route)).status, 404);
  await owner.call('/auth/logout', { method: 'POST' });
  assert.equal((await owner.call('/auth/user')).status, 401);
  assert.equal((await owner.call(`/orders/${o.id}`)).status, 400);
  assert.equal((await owner.call(route)).status, 200);
  assert.equal((await owner.call(legacy)).status, 200);
  const sid = owner.cookies.get('studio_sim_111');
  state.withSimulationStore('111', () => { state.simulationDb().sessions[sid].thankYouOrders[o.id].expires = Date.now() - 1; });
  assert.equal((await owner.call(route)).status, 404);
  assert.equal((await owner.call(legacy)).status, 410);
  assert.equal((await stranger.call('/orders/123456/thank-you')).status, 404);
});

test('old orders without a guest grant are owner-readable, never made public by knowing an id', async (t) => {
  const { client, placeOrder, state } = await setup(t), c = client(); await c.register(); const o = await placeOrder(c);
  const sid = c.cookies.get('studio_sim_111');
  state.withSimulationStore('111', () => { delete state.simulationDb().sessions[sid].thankYouOrders; });
  assert.equal((await c.call(`/orders/${o.id}/thank-you`))?.status, 200);
  await c.call('/auth/logout', { method: 'POST' });
  assert.equal((await c.call(`/orders/${o.id}/thank-you`)).status, 404);
});

test('preferences and checkout-session grant survive a fresh Node process without mutating the order snapshot', async (t) => {
  const { dir, client, placeOrder, state } = await setup(t), c = client(); await c.register();
  await c.call('/profile/settings', { method: 'POST', body: { name: 'is_notifiable', value: false } });
  const o = await placeOrder(c), before = JSON.stringify(o);
  const cookie = [...c.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const moduleUrl = pathToFileURL(path.join(dir, 'server/store-api/simulation.mjs')).href;
  const run = (cookies) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
    const sim = await import(${JSON.stringify(moduleUrl)});
    const call = async path => sim.handleSimulation({req:{method:'GET',headers:{host:'localhost:5180',cookie:${JSON.stringify(cookies)},'s-theme-type':'react'}},url:new URL(path,'http://localhost'),apiPath:path,lang:'ar',storeId:'111'});
    const user=await call('/auth/user'),order=await call('/orders/${o.id}/thank-you');
    console.log(JSON.stringify({user,order}));
  `], { encoding: 'utf8' }));
  const authenticated = run(cookie);
  assert.equal(authenticated.user.body.data.is_notifiable, false);
  assert.equal(authenticated.order?.status, 200);
  const guestCookie = `studio_sim_111=${c.cookies.get('studio_sim_111')}`;
  assert.equal(run(guestCookie).order.status, 200);
  assert.equal(state.withSimulationStore('111', () => JSON.stringify(state.simulationDb().orders[o.id])), before);
});

test('checkout-session grants are bounded, discard expired entries and do not limit authenticated owners', async (t) => {
  const { client, placeOrder, state } = await setup(t), c = client(); const user = await c.register();
  const sid = c.cookies.get('studio_sim_111'), now = Date.now();
  state.withSimulationStore('111', () => {
    state.simulationDb().sessions[sid].thankYouOrders = Object.fromEntries([
      ['expired', { accountId: user.id, expires: now - 1 }],
      ...Array.from({ length: 25 }, (_, i) => [String(i), { accountId: user.id, expires: now + 100000 + i }]),
    ]);
  });
  const o = await placeOrder(c);
  const grants = state.withSimulationStore('111', () => state.simulationDb().sessions[sid].thankYouOrders);
  assert.equal(Object.keys(grants).length, 20); assert.equal(grants.expired, undefined); assert.equal(grants[0], undefined);
  assert.equal(grants[o.id].accountId, user.id);
  assert.ok(grants[o.id].expires >= now + 10 * 60 * 1000);
  grants[o.id].expires = now - 1;
  assert.equal((await c.call(`/orders/${o.id}/thank-you`)).status, 200);
  await c.call('/auth/logout', { method: 'POST' });
  assert.equal((await c.call(`/orders/${o.id}/thank-you`)).status, 404);
});
