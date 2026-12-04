// Mock-only, explicitly partial product-route inventory. Never infer a merchant's custom URL.
import { allFixtures } from './fixtures.mjs';
import { fixtureBelongsToStore } from '../store-resources.mjs';

const object = v => v && typeof v === 'object' && !Array.isArray(v);
const validId = v => (Number.isSafeInteger(v) && v > 0) || (typeof v === 'string' && /^\d{1,20}$/.test(v));
const validTag = t => object(t) && validId(t.id) && typeof t.name === 'string' && t.name.trim()
  && typeof t.url === 'string' && t.url.trim();
function inventory(req) {
  let parts;
  try { parts = JSON.parse(req.scope); } catch { return []; }
  if (!Array.isArray(parts) || parts.length !== 7 || !parts.every(p => typeof p === 'string') || !/^\d{1,20}$/.test(parts[0])) return [];
  const legacy = parts.slice(1, 6).every(p => p === '') && parts[6] === 'engine';
  const rows = new Map();
  for (const fx of allFixtures()) {
    const r = fx.request, m = /^\/products\/(\d+)\/details$/.exec(r?.path || ''), p = fx.body?.data;
    if (r?.method !== 'GET' || !m || r.lang !== req.lang || !Number.isInteger(fx.status) || fx.status < 200 || fx.status >= 300
      || fx.body?.success === false || !object(p) || !validId(p.id) || String(p.id) !== m[1]) continue;
    const exact = r.scope === req.scope;
    if (!exact && (r.scope || !legacy || !fixtureBelongsToStore(fx, parts[0], { allowLegacy: true }))) continue;
    const previous = rows.get(String(p.id));
    const candidate = { product: p, rank: exact ? 1 : 0, at: Date.parse(fx.recorded_at) || 0, query: r.query || '' };
    if (!previous || candidate.rank > previous.rank || (candidate.rank === previous.rank
      && (candidate.at > previous.at || (candidate.at === previous.at && candidate.query < previous.query)))) rows.set(String(p.id), candidate);
  }
  return [...rows.values()].map(row => row.product).sort((a,b) => String(a.id).localeCompare(String(b.id), 'en', {numeric:true}));
}
function allowedQuery(req, names) {
  return [...new URLSearchParams(req.query || '')].every(([k,v]) => names.includes(k) && (k !== 'lang' || v === req.lang));
}
function derived(req, body) {
  return { kind: 'derived', approximate: true, fixture: { request: { ...req }, status: 200,
    body: structuredClone({ status: 200, success: true, ...body, simulation: { partial: true, source: 'product-detail-fixtures' } }) } };
}
export function findProductRouteFixture(req, { strictCatalog = false } = {}) {
  if (strictCatalog || req.method !== 'GET') return null;
  const skuPath = /^\/products\/sku\/([^/]+)\/details$/.exec(req.path);
  const tagPath = /^\/products\/tags\/(\d+)$/.exec(req.path);
  const q = new URLSearchParams(req.query || ''), tagList = req.path === '/products' && q.get('source') === 'tags';
  if (!skuPath && !tagPath && !tagList) return null;
  if (skuPath) {
    if (!allowedQuery(req, ['with[]', 'lang'])) return null;
    let sku;
    try { sku = decodeURIComponent(skuPath[1]); } catch { return null; }
    if (!sku || sku.length > 256 || /[\u0000-\u001f\u007f]/.test(sku)) return null;
    const matches = inventory(req).filter(p => typeof p.sku === 'string' && p.sku === sku);
    return matches.length === 1 ? derived(req, { data: matches[0] }) : null;
  }
  if (tagPath) {
    if (!allowedQuery(req, ['lang'])) return null;
    const tags = inventory(req).flatMap(p => Array.isArray(p.tags) ? p.tags : []).filter(t => validTag(t) && String(t.id) === tagPath[1]);
    if (!tags.length || tags.some(t => t.name !== tags[0].name || t.url !== tags[0].url)) return null;
    return derived(req, { tag: tags[0] }); // product.tag() reads the top-level tag, not data.
  }
  if (!allowedQuery(req, ['source', 'source_value[]', 'page', 'per_page', 'lang'])
    || ['source','page','per_page','lang'].some(k => q.getAll(k).length > 1)) return null;
  const ids = q.getAll('source_value[]');
  if (!ids.length || ids.length > 100 || !ids.every(validId)) return null;
  const positive = (v, fallback) => v == null ? fallback : /^\d+$/.test(v) && Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : null;
  const page = positive(q.get('page'), 1), size = positive(q.get('per_page'), 16);
  if (!page || !size || size > 100) return null;
  const rows = inventory(req).filter(p => Array.isArray(p.tags) && p.tags.some(t => validTag(t) && ids.includes(String(t.id))));
  if (!rows.length) return null; // An unrecorded tag is not evidence of an empty/complete merchant inventory.
  const link = n => { const params = new URLSearchParams(q); params.set('page', String(n)); return `/store/v1/products?${params}`; };
  return derived(req, { data: rows.slice((page - 1) * size, page * size), cursor: { current: page,
    next: page * size < rows.length ? link(page + 1) : null, previous: page > 1 ? link(page - 1) : null, count: rows.length } });
}
