import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { calculateCartPricing, normalizeCommerceOverrides, currencyDigits, roundMoney } from '../server/store-api/simulation-commerce.mjs';
import { formatSimulationMoney } from '../server/sim-pages.mjs';

const policy = (overrides = {}) => ({ currency: 'USD', tax_rate_percent: 10, prices_include_tax: true,
  shipping_taxable: false, shipping_cost: 7, free_shipping_min: null, sources: {}, ...overrides });
const line = (overrides = {}) => ({ total: 110, quantity: 1, currency: 'USD', is_taxable: true,
  requires_shipping: true, is_free_shipping: false, ...overrides });

test('unknown commerce values never imply SAR, 15% VAT, 25 shipping or a free-shipping threshold', () => {
  const quote = calculateCartPricing([line()], policy({ currency: null, tax_rate_percent: null, prices_include_tax: null, shipping_cost: null, shipping_taxable: null }));
  assert.equal(quote.currency, null); assert.equal(quote.total, 110);
  assert.equal(quote.pricing.tax.amount, null); assert.equal(quote.pricing.shipping.amount, null);
  assert.equal(quote.free_shipping_bar, null); assert.equal(quote.pricing.complete, false);
  assert.deepEqual(quote.pricing.warnings.sort(), ['currency_unavailable', 'product_currency_mismatch', 'shipping_cost_unavailable', 'tax_calculation_unavailable']);
});

test('inclusive tax is extracted from discounted taxable items, not tax-free lines or an undiscounted grand total', () => {
  const q = calculateCartPricing([line(), line({ is_taxable: false })], policy(), { type: 'percentage', value: 10 });
  assert.equal(q.sub_total, 220); assert.equal(q.discount, 22); assert.equal(q.tax_amount, 9);
  assert.equal(q.total, 205); assert.equal(q.lines[0].discount, 11); assert.equal(q.lines[0].tax_amount, 9);
  assert.equal(q.lines[1].tax_amount, 0); assert.equal(q.pricing.complete, true);
});

test('exclusive tax is added after coupon allocation, with explicit shipping taxability', () => {
  const q = calculateCartPricing([line({ total: 100 })], policy({ prices_include_tax: false, shipping_cost: 10, shipping_taxable: true }), { type: 'percentage', value: 10 });
  assert.equal(q.tax_amount, 10); assert.equal(q.total, 110);
  assert.equal(q.lines[0].tax_amount, 9); assert.equal(q.lines[0].total_after_tax, 99);
  assert.equal(q.pricing.shipping.tax_amount, 1);
});

test('zero tax and zero shipping are explicit valid values, unlike null', () => {
  const q = calculateCartPricing([line({ is_taxable: null })], policy({ tax_rate_percent: 0, prices_include_tax: null, shipping_taxable: null, shipping_cost: 0 }));
  assert.equal(q.pricing.complete, true); assert.equal(q.real_shipping_cost, 0); assert.equal(q.tax_amount, 0);
});

test('unknown product taxability and unknown shipping tax are not invented', () => {
  const missingProduct = calculateCartPricing([line({ is_taxable: null })], policy());
  assert.equal(missingProduct.pricing.tax.status, 'unavailable');
  const missingShipping = calculateCartPricing([line()], policy({ shipping_taxable: null }));
  assert.equal(missingShipping.pricing.tax.status, 'unavailable');
  assert.equal(missingShipping.pricing.shipping.tax_amount, null);
  assert.equal(missingShipping.pricing.complete, false);
});

test('digital and explicitly free-shipping products need no tariff; FREESHIP remains an explicit test coupon', () => {
  for (const product of [line({ requires_shipping: false }), line({ is_free_shipping: true })]) {
    const q = calculateCartPricing([product], policy({ shipping_cost: null }));
    assert.equal(q.real_shipping_cost, 0); assert.equal(q.pricing.complete, true);
  }
  const q = calculateCartPricing([line()], policy({ shipping_cost: null }), { type: 'free_shipping' });
  assert.equal(q.pricing.shipping.status, 'known'); assert.equal(q.pricing.complete, true);
});

test('configured free-shipping threshold uses post-discount subtotal and supports zero', () => {
  const p = policy({ free_shipping_min: 100 });
  assert.equal(calculateCartPricing([line()], p).real_shipping_cost, 0);
  const q = calculateCartPricing([line()], p, { type: 'percentage', value: 10 });
  assert.equal(q.real_shipping_cost, 7); assert.equal(q.free_shipping_bar.remaining, 1);
  assert.equal(calculateCartPricing([line()], policy({ free_shipping_min: 0, shipping_cost: null })).real_shipping_cost, 0);
});

test('currency precision and proportional allocation conserve minor units for JPY and KWD', () => {
  assert.equal(currencyDigits('JPY'), 0); assert.equal(currencyDigits('KWD'), 3);
  assert.equal(roundMoney(1.2346, 'KWD'), 1.235); assert.equal(roundMoney(10.075, 'USD'), 10.08); assert.equal(roundMoney(100.6, 'JPY'), 101);
  for (const currency of ['JPY', 'USD', 'KWD']) {
    const q = calculateCartPricing([line({ currency, total: 1 }), line({ currency, total: 1 }), line({ currency, total: 1 })], policy({ currency, tax_rate_percent: 0, shipping_cost: 0 }), { type: 'percentage', value: 10 });
    assert.equal(roundMoney(q.lines.reduce((sum, row) => sum + row.discount, 0), currency), q.discount);
    assert.equal(q.total, roundMoney(q.sub_total - q.discount, currency));
  }
  assert.match(formatSimulationMoney(1234.567, 'en', 'KWD'), /1,234\.567/);
  assert.match(formatSimulationMoney(1234.567, 'en', 'JPY'), /1,235/);
  assert.match(formatSimulationMoney(10, 'en', null), /currency unavailable/);
});

test('only the documented store include-tax flag or explicit local setting determines tax inclusion', () => {
  assert.equal(calculateCartPricing([line({ with_tax: true })], policy({ prices_include_tax: null })).pricing.tax.status, 'unavailable');
  const q = calculateCartPricing([line({ with_tax: true })], policy({ prices_include_tax: false, sources: { prices_include_tax: 'local-override' } }));
  assert.equal(q.tax_amount, 11); assert.equal(q.total, 128);
});

test('mock overrides validate finite numeric limits, currency codes and booleans without coercing null or strings', () => {
  assert.deepEqual(normalizeCommerceOverrides({ currency: 'kwd', tax_rate_percent: 0, prices_include_tax: false, shipping_cost: null }), { currency: 'KWD', tax_rate_percent: 0, prices_include_tax: false });
  for (const input of [null, [], { currency: 'BAD' }, { tax_rate_percent: 101 }, { shipping_cost: -1 }, { shipping_cost: Infinity }, { shipping_cost: '25' }, { prices_include_tax: 'false' }, { field: true }]) {
    assert.throws(() => normalizeCommerceOverrides(input), { statusCode: 400 });
  }
});

const root = fileURLToPath(new URL('../', import.meta.url));
async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-commerce-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['server', 'client']) fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const load = (name, suffix = '') => import(pathToFileURL(path.join(dir, 'server', name)).href + suffix);
  const config = await load('config.mjs'); config.saveStudioConfig({ store_id: '111', mode: 'mock' });
  const sim = await load('store-api/simulation.mjs'), commerce = await load('store-api/simulation-commerce.mjs');
  const fx = await load('store-api/fixtures.mjs'), state = await load('store-api/simulation-state.mjs');
  const cookies = new Map();
  const call = async (storeId, route, { method = 'GET', body, currency } = {}) => {
    const req = { method, headers: { host: 'localhost:5180', 'content-type': 'application/json',
      cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '), ...(currency ? { currency } : {}) } };
    const out = await sim.handleSimulation({ req, url: new URL(route, 'http://localhost'), apiPath: route.split('?')[0], lang: 'ar',
      rawBody: body ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0), origin: 'http://localhost:5180', storeId });
    for (const value of out.headers?.['set-cookie'] || []) { const [key, ...parts] = value.split(';')[0].split('='); cookies.set(key, parts.join('=')); }
    return out;
  };
  return { dir, load, config, sim, commerce, fx, state, call, cookies };
}
const scope = (storeId, currency = '') => JSON.stringify([storeId, currency, '', '', '', '', 'engine']);
const product = (currency = 'USD', amount = 110) => ({ id: 77, name: `Price-${currency}`, currency, price: { amount, currency }, quantity: 10, is_taxable: true, is_require_shipping: true });

test('store fixture identity, unique base rate and product evidence determine currency; customer PKR and buy-now are not base evidence', async (t) => {
  const { sim, commerce, fx } = await setup(t);
  fx.saveFixture({ method: 'GET', path: '/store/settings', scope: scope('111') }, 200, { data: {
    store: { id: 111, settings: { tax: { taxable_prices_enabled: true }, buy_now: { currency: 'SAR' } } },
    currencies: { USD: { code: 'USD', amount: 1 }, PKR: { code: 'PKR', amount: 280 } }, user: { currency_code: 'PKR' } } });
  fx.saveFixture({ method: 'GET', path: '/store/settings', scope: scope('222') }, 200, { data: { store: { id: 222, currency: 'KWD' } } });
  const a = commerce.commerceProfile('111'), b = commerce.commerceProfile('222');
  assert.equal(a.currency, 'USD'); assert.equal(a.prices_include_tax, true);
  assert.equal(a.tax_rate_percent, null); assert.equal(a.shipping_cost, null); assert.equal(a.free_shipping_min, null);
  assert.equal(b.currency, 'KWD'); assert.equal(b.prices_include_tax, null);
  assert.equal(commerce.commerceProfile('333').currency, null);
  sim.rememberProducts('ar', '/products/77/details', { data: product('JPY', 100) }, '333');
  assert.equal(commerce.commerceProfile('333').currency, 'JPY');
  sim.rememberProducts('ar', '/products/77/details', { data: product('USD') }, '333');
  assert.equal(commerce.commerceProfile('333').currency, null, 'mixed evidence must not select whichever currency was seen last');
});

test('settings with ambiguous currency mapping never default to SAR or to the customer preferred currency', async (t) => {
  const { commerce, fx } = await setup(t);
  fx.saveFixture({ method: 'GET', path: '/store/settings', scope: scope('111') }, 200, { data: { user: { currency_code: 'PKR' },
    store: { id: 111, settings: { buy_now: { currency: 'SAR' }, tax: { number: '123', taxable_prices_enabled: false } } },
    currencies: { USD: { code: 'USD', amount: 1 }, SAR: { code: 'SAR', amount: 1 } } } });
  const p = commerce.commerceProfile('111'); assert.equal(p.currency, null); assert.equal(p.tax_rate_percent, null);
  assert.equal(p.prices_include_tax, false);
});

test('per-store overrides survive reload/reset and do not leak; account and settings overlay use pricing currency', async (t) => {
  const { sim, commerce, state, load, call } = await setup(t);
  sim.configureCommerce({ currency: 'KWD', tax_rate_percent: 5, prices_include_tax: false, shipping_cost: 1.234, shipping_taxable: true }, '111');
  sim.configureCommerce({ currency: 'JPY', tax_rate_percent: 0, shipping_cost: 0 }, '222');
  await call('111', '/auth/register', { method: 'POST', body: { first_name: 'Test', last_name: 'Account', email: 'test@example.test' } });
  const user = (await call('111', '/auth/user')).body.data;
  assert.equal(user.currency, 'KWD'); assert.equal(sim.configUser(Object.values(state.withSimulationStore('111', () => state.simulationDb().accounts))[0], { currency_code: 'PKR' }, '111').currency_code, 'KWD');
  const { simulationOverlay } = await load('store-api/sim-overlay.mjs');
  const original = { data: { user: { currency_code: 'PKR' }, login: { url: 'https://accounts.salla.com' } } };
  const overlaid = simulationOverlay({ mode: 'mock', apiPath: '/store/settings', storeId: '111', req: { headers: { host: 'localhost:5180' } } }, 200, original);
  assert.equal(overlaid.data.user.currency_code, 'KWD'); assert.equal(original.data.user.currency_code, 'PKR');
  assert.equal(simulationOverlay({ mode: 'live', apiPath: '/store/settings' }, 200, original), original);
  sim.resetSimulation({ storeId: '111' }); assert.equal(commerce.commerceProfile('111').currency, 'KWD');
  assert.equal(commerce.commerceProfile('222').currency, 'JPY');
  const restoredState = await load('store-api/simulation-state.mjs', '?restart');
  assert.equal(restoredState.withSimulationStore('111', () => restoredState.simulationDb().commerce_overrides.shipping_cost), 1.234);
  assert.throws(() => sim.configureCommerce({ currency: 'BAD' }, '111'), { statusCode: 400 });
  assert.equal(commerce.commerceProfile('111').currency, 'KWD');
  sim.configureCommerce({}, '111'); assert.equal(commerce.commerceProfile('111').currency, null);
});

test('currency-qualified product cache and request guard never mix identical IDs priced in different currencies', async (t) => {
  const { sim, call } = await setup(t);
  sim.configureCommerce({ currency: 'USD', tax_rate_percent: 0, shipping_cost: 0 }, '111');
  sim.rememberProducts('ar', '/products/77/details', { data: product('USD', 110) }, '111');
  sim.rememberProducts('ar', '/products/77/details', { data: product('KWD', 33.123) }, '111');
  const id = (await call('111', '/cart/latest')).body.data.cart.id;
  const q = (await call('111', `/cart/${id}/item/77/add`, { method: 'POST', body: { quantity: 1 }, currency: 'USD' })).body.data.cart;
  assert.equal(q.sub_total, 110); assert.equal(q.currency, 'USD'); assert.equal(q.items[0].currency, 'USD');
  assert.equal((await call('111', '/cart/latest', { currency: 'KWD' })).status, 409);
  sim.configureCommerce({ currency: 'KWD', tax_rate_percent: 0, shipping_cost: 0 }, '111');
  const q2 = (await call('111', '/cart/latest', { currency: 'KWD' })).body.data.cart;
  assert.equal(q2.sub_total, 33.123); assert.equal(q2.currency, 'KWD');
});

test('orders require explicit estimate consent if incomplete; immutable snapshots retain old currency, amounts and policy', async (t) => {
  const { sim, call, state } = await setup(t);
  await call('111', '/auth/register', { method: 'POST', body: { first_name: 'Order', last_name: 'Test', email: 'orders@example.test' } });
  sim.rememberProducts('ar', '/products/77/details', { data: product('USD') }, '111');
  const cart = (await call('111', '/cart/latest')).body.data.cart.id;
  await call('111', `/cart/${cart}/item/77/add`, { method: 'POST', body: { quantity: 1 } });
  const account = state.withSimulationStore('111', () => Object.values(state.simulationDb().accounts)[0]);
  const ident = { storeId: '111', account }, options = { address: { city: 'Test', street: 'Test' } };
  await assert.rejects(() => sim.placeOrder(ident, options), { statusCode: 422 });
  const estimate = await sim.placeOrder(ident, { ...options, allowEstimate: true });
  assert.equal(estimate.pricing.complete, false); assert.equal(estimate.amounts.tax.percent, null);
  assert.equal(estimate.items[0].amounts.tax.amount, null); assert.match(estimate.instructions, /تقدير محلي/);
  const snapshot = JSON.stringify(estimate);
  sim.configureCommerce({ currency: 'KWD', tax_rate_percent: 10, prices_include_tax: false, shipping_cost: 2, shipping_taxable: true }, '111');
  assert.equal(JSON.stringify(state.withSimulationStore('111', () => state.simulationDb().orders[estimate.id])), snapshot);
  sim.rememberProducts('ar', '/products/77/details', { data: product('KWD', 10) }, '111');
  await call('111', `/cart/${cart}/item/77/add`, { method: 'POST', body: { quantity: 1 } });
  const completed = await sim.placeOrder(ident, options);
  assert.equal(completed.currency, 'KWD'); assert.equal(completed.amounts.total.amount, 13.2);
  assert.equal(completed.amounts.tax.amount.amount, 1.2); assert.equal(completed.items[0].amounts.total.amount, 11);
  assert.deepEqual(completed.exchange_rate, { base_currency: 'KWD', exchange_currency: 'KWD', rate: '1.00000000' });
  assert.equal(completed.pricing.complete, true);
  assert.equal(JSON.stringify(state.withSimulationStore('111', () => state.simulationDb().orders[estimate.id])), snapshot);
});
