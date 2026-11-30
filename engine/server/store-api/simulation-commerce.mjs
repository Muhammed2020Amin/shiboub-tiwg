// Mock-only commerce policy: public store evidence where available; explicit local settings otherwise.
import { allFixtures } from './fixtures.mjs';
import { fixtureBelongsToStore } from '../store-resources.mjs';
import { simulationDb, simulationEntry, simulationStoreId, withSimulationStore } from './simulation-state.mjs';

const codes = new Set(Intl.supportedValuesOf('currency'));
export const currencyCode = (value) => typeof value === 'string' && codes.has(value.toUpperCase()) ? value.toUpperCase() : null;
export const productCurrency = (product) => currencyCode(product?.price?.currency) || currencyCode(product?.currency) || currencyCode(product?.__pricing_currency);
const digitsCache = new Map();
export function currencyDigits(code) {
  if (!code) return 2;
  if (!digitsCache.has(code)) digitsCache.set(code, new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits);
  return digitsCache.get(code);
}
const minorUnits = (value, digits) => {
  const [coefficient, exponent = '0'] = String(Number(value)).split('e');
  return Math.round(Number(`${coefficient}e${Number(exponent) + digits}`));
};
export function roundMoney(value, code) {
  const digits = currencyDigits(code);
  return minorUnits(value, digits) / 10 ** digits;
}
export function normalizeCommerceOverrides(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Object.assign(new Error('Invalid mock pricing settings'), { statusCode: 400 });
  const fields = ['currency', 'tax_rate_percent', 'prices_include_tax', 'shipping_taxable', 'shipping_cost', 'free_shipping_min'];
  const out = {};
  for (const [key, input] of Object.entries(value)) {
    if (!fields.includes(key)) throw Object.assign(new Error(`Unknown mock pricing field: ${key}`), { statusCode: 400 });
    if (input == null) continue; // null removes the explicit override and returns to store evidence/unavailable.
    const valid = key === 'currency' ? currencyCode(input) !== null
      : ['prices_include_tax', 'shipping_taxable'].includes(key) ? typeof input === 'boolean'
        : typeof input === 'number' && Number.isFinite(input) && input >= 0 && input <= (key === 'tax_rate_percent' ? 100 : 1e9);
    if (!valid) throw Object.assign(new Error(`Invalid mock pricing field: ${key}`), { statusCode: 400 });
    out[key] = key === 'currency' ? currencyCode(input) : input;
  }
  return out;
}
export function commerceProfile(storeId) {
  return withSimulationStore(storeId, () => {
    const id = simulationStoreId(), overrides = normalizeCommerceOverrides(simulationDb().commerce_overrides || {});
    const settings = allFixtures().filter((fx) => fx.request?.method === 'GET' && fx.request.path === '/store/settings'
      && fx.status >= 200 && fx.status < 300 && fixtureBelongsToStore(fx, id, { allowLegacy: true }))
      .sort((a, b) => String(b.recorded_at || '').localeCompare(String(a.recorded_at || '')));
    const found = {}, sources = {};
    for (const fx of settings) {
      const data = fx.body?.data || {}, tax = data.store?.settings?.tax;
      if (data.store?.id != null && String(data.store.id) !== id) continue;
      const explicit = currencyCode(data.store?.currency_code) || currencyCode(data.store?.currency?.code) || currencyCode(data.store?.currency);
      const base = Object.values(data.currencies || {}).filter((row) => row && Number(row.amount) === 1 && currencyCode(row.code));
      const code = explicit || (base.length === 1 ? currencyCode(base[0].code) : null);
      if (!found.currency && code) { found.currency = code; sources.currency = 'store-fixture'; }
      // Installed engine's StoreSettings.tax documents this boolean as "Prices include tax".
      if (found.prices_include_tax === undefined && typeof tax?.taxable_prices_enabled === 'boolean') {
        found.prices_include_tax = tax.taxable_prices_enabled; sources.prices_include_tax = 'store-fixture';
      }
    }
    // Never take a customer's preferred display currency as the base currency.
    if (!found.currency) {
      const currencies = new Set([...simulationEntry().products.values()].map(productCurrency).filter(Boolean));
      if (currencies.size === 1) { found.currency = [...currencies][0]; sources.currency = 'product-prices'; }
    }
    const profile = { store_id: id, currency: null, tax_rate_percent: null, prices_include_tax: null,
      shipping_taxable: null, shipping_cost: null, free_shipping_min: null, ...found, ...overrides };
    for (const key of ['currency', 'tax_rate_percent', 'prices_include_tax', 'shipping_taxable', 'shipping_cost', 'free_shipping_min'])
      sources[key] = Object.hasOwn(overrides, key) ? 'local-override' : sources[key] || 'unavailable';
    return { ...profile, digits: currencyDigits(profile.currency), sources, overrides,
      warnings: Object.entries(sources).filter(([key, source]) => source === 'unavailable' && key !== 'free_shipping_min').map(([key]) => `${key}_unavailable`) };
  });
}

/** Integer minor units, proportional coupon allocation, tax only after discounts. No FX guessing. */
export function calculateCartPricing(lines, policy, coupon = null) {
  const digits = currencyDigits(policy.currency), scale = 10 ** digits, units = (n) => minorUnits(n, digits), amount = (n) => n / scale;
  const warnings = new Set();
  if (!policy.currency) warnings.add('currency_unavailable');
  const rows = lines.map((line) => ({ ...line, minor: units(line.total) }));
  const subtotal = rows.reduce((sum, line) => sum + line.minor, 0);
  const discount = coupon?.type === 'percentage' ? Math.round(subtotal * coupon.value / 100) : 0;
  let allocated = 0;
  for (const line of rows) {
    const share = subtotal ? discount * line.minor / subtotal : 0;
    line.discountMinor = Math.floor(share); line.remainder = share - line.discountMinor; allocated += line.discountMinor;
  }
  for (const line of [...rows].sort((a, b) => b.remainder - a.remainder).slice(0, discount - allocated)) line.discountMinor++;
  let addedTax = 0, knownTax = 0, unknownTax = false;
  const taxFor = (minor, taxable, included) => {
    if (!minor || taxable === false || policy.tax_rate_percent === 0) return 0;
    if (policy.tax_rate_percent === null || included === null || taxable === null) { unknownTax = true; return null; }
    const rate = policy.tax_rate_percent / 100;
    const tax = Math.round(included ? minor * rate / (1 + rate) : minor * rate);
    if (!included) addedTax += tax;
    knownTax += tax; return tax;
  };
  for (const line of rows) {
    if (!line.currency) warnings.add('product_currency_unavailable');
    else if (line.currency !== policy.currency) warnings.add('product_currency_mismatch');
    const net = line.minor - line.discountMinor;
    const included = policy.prices_include_tax;
    const tax = taxFor(net, typeof line.is_taxable === 'boolean' ? line.is_taxable : null, included);
    line.discount = amount(line.discountMinor); line.tax_amount = tax === null ? null : amount(tax);
    line.total_after_discount = amount(net);
    line.total_after_tax = amount(net + (included === false && tax !== null ? tax : 0));
  }
  const needsShipping = rows.some((line) => line.requires_shipping);
  const paidShipping = rows.some((line) => line.requires_shipping && !line.is_free_shipping);
  const afterDiscount = subtotal - discount;
  const threshold = policy.free_shipping_min === null ? null : units(policy.free_shipping_min);
  const free = !paidShipping || coupon?.type === 'free_shipping' || (threshold !== null && afterDiscount >= threshold);
  const shippingKnown = free || policy.shipping_cost !== null;
  const shipping = free || !shippingKnown ? 0 : units(policy.shipping_cost);
  if (!shippingKnown) warnings.add('shipping_cost_unavailable');
  const shippingTax = taxFor(shipping, policy.shipping_taxable, policy.prices_include_tax);
  if (unknownTax) warnings.add('tax_calculation_unavailable');
  const complete = !warnings.size;
  return {
    sub_total: amount(subtotal), discount: amount(discount), total: amount(afterDiscount + shipping + addedTax),
    tax_amount: amount(knownTax), real_shipping_cost: amount(shipping), has_shipping: shipping > 0, is_require_shipping: needsShipping,
    free_shipping_bar: threshold === null ? null : { minimum_amount: policy.free_shipping_min, has_free_shipping: free,
      percent: threshold === 0 ? 100 : Math.min(100, Math.round(afterDiscount / threshold * 100)), remaining: amount(Math.max(0, threshold - afterDiscount)) },
    currency: policy.currency,
    pricing: { complete, estimated: !complete, currency: policy.currency, sources: policy.sources,
      tax_rate_percent: policy.tax_rate_percent, prices_include_tax: policy.prices_include_tax,
      tax: { status: unknownTax ? 'unavailable' : 'known', amount: unknownTax ? null : amount(knownTax) },
      shipping: { status: shippingKnown ? 'known' : 'unavailable', amount: shippingKnown ? amount(shipping) : null, tax_amount: shippingTax === null ? null : amount(shippingTax) },
      warnings: [...warnings] },
    lines: rows.map(({ minor, discountMinor, remainder, ...line }) => line),
  };
}
