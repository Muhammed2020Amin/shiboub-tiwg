import { routeLocale } from '../client/locales.js';
// Read-only, selected-store preview samples shared by editor and crawler. Not a full entity catalog.
import { loadStudioConfig } from './config.mjs';
import { ENGINE_HEADERS, fetchUpstream } from './store-api/upstream.mjs';
import { allFixtures, findFixture, normalizeQuery } from './store-api/fixtures.mjs';
import { storefrontIdentity, localizeStorefrontLink } from './store-api/storefront-links.mjs';
import { entityPreviewPath, previewEntityId } from '../client/page-paths.js';

const SOURCES = {
  products: '/products?per_page=30', categories: '/categories', brands: '/brands',
  articles: '/blog/articles?per_page=30', header: '/menus/header', footer: '/menus/footer',
};
export const sampleRows = (body, key) => {
  const data = body?.data;
  const rows = Array.isArray(data) ? data : Array.isArray(data?.[key]) ? data[key] : Array.isArray(data?.data) ? data.data : [];
  return rows.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
};
const flatten = (rows, depth = 0) => (Array.isArray(rows) ? rows : []).filter((row) => row && typeof row === 'object')
  .flatMap((row) => [row, ...(depth < 12 ? flatten(row.sub_categories || row.children || [], depth + 1) : [])]);
const ok = (r) => r?.status >= 200 && r.status < 300 && r.body?.success !== false;

/** Pure builder: no customer/order endpoints and no fallback demo data. */
export function buildPreviewCatalog({ storeId, mode, lang, settings, sources }) {
  const identity = ok(settings) && storefrontIdentity(settings.body?.data?.store, storeId);
  if (!identity) throw Object.assign(new Error('تعذّر التحقق من هوية المتجر المحدد لقائمة المعاينة'), { statusCode: 503 });
  const paths = {}, reasons = {}, samples = {};
  const rows = (key) => ok(sources[key]) ? sampleRows(sources[key].body, key) : [];
  const set = (type, row, id, sourceKeys) => {
    const path = row && entityPreviewPath(type, id);
    if (path) { paths[type] = path; samples[type] = { id: String(id), name: String(row.name || row.title || '') }; }
    else reasons[type] = sourceKeys.some((key) => !ok(sources[key]))
      ? 'تعذّر جلب بيانات هذا النوع من المتجر — أعد المحاولة'
      : 'لا توجد عينة متاحة لهذا النوع في بيانات المتجر';
  };
  const first = (list, idOf = (x) => x.id) => list.find((x) => previewEntityId(idOf(x)));
  const products = rows('products');
  const product = first(products);
  set('product', product, product?.id, ['products']);
  const category = first(flatten(rows('categories')), (x) => x.id_ ?? x.id);
  set('category', category, category?.id_ ?? category?.id, ['categories']);
  const brand = first(rows('brands'));
  set('brand', brand, brand?.id, ['brands']);
  const articles = rows('articles');
  const article = first(articles);
  set('article', article, article?.id, ['articles']);
  const author = first(articles.map((x) => x.author).filter(Boolean));
  set('author', author, author?.id, ['articles']);
  // Informational pages have no list endpoint: discover IDs only from this store's own menu links.
  let page;
  for (const item of flatten([...rows('header'), ...rows('footer')])) {
    const value = String(item.url || '');
    const local = localizeStorefrontLink(value, identity);
    if (!local.startsWith('/') || local.startsWith('//') || /[\u0000-\u0020\u007f\\]/.test(local)) continue;
    let match;
    try { match = /\/page-(\d+)\/?$/.exec(new URL(local, 'https://preview.invalid').pathname); } catch { continue; }
    if (match) { page = { ...item, id: match[1] }; break; }
  }
  set('page', page, page?.id, ['header', 'footer']);
  reasons.thankyou = 'تتطلب هذه الصفحة طلبًا مصرحًا؛ لا يُستخدم رقم طلب تجريبي أو طلب عميل عشوائي';
  paths.search = product?.name ? `/search?q=${encodeURIComponent(product.name)}` : '/search';
  const variants = {};
  for (const [name, predicate] of [
    ['product-instock', (x) => x.is_available === true && x.is_out_of_stock !== true],
    ['product-options', (x) => x.has_options === true],
  ]) {
    const row = first(products.filter(predicate));
    if (row) variants[name] = entityPreviewPath('product', row.id);
  }
  return { store_id: String(storeId), mode, lang, paths, reasons, samples, variants };
}

/** Every live request is pinned to its captured store ID. Mock never contacts upstream or uses unscoped fixtures. */
export async function readPreviewSource(config, lang, route) {
  const url = new URL(route, 'https://preview.invalid');
  url.searchParams.set('lang', lang);
  if (config.mode === 'mock') {
    const scope = JSON.stringify([config.storeId, '', '', '', '', '', 'engine']);
    const hit = findFixture({ method: 'GET', path: url.pathname, query: normalizeQuery(url.searchParams), lang, scope });
    if (hit && hit.fixture.request.lang === lang && hit.fixture.status >= 200 && hit.fixture.status < 300)
      return { status: hit.fixture.status, body: hit.fixture.body };
    // SSR recordings can carry s-version-id. Accept those public engine-shaped samples from this
    // store and exact language only, never legacy/another store/currency/branch/customer data.
    const candidates = allFixtures().filter((fixture) => {
      const req = fixture.request;
      if (req.method !== 'GET' || req.path !== url.pathname || req.lang !== lang || fixture.status < 200 || fixture.status >= 300) return false;
      try {
        const parts = JSON.parse(req.scope);
        return Array.isArray(parts) && parts.length === 7 && parts[0] === config.storeId
          && parts.slice(1, 5).every((part) => part === '') && parts[6] === 'engine';
      } catch { return false; }
    }).sort((a, b) => String(b.recorded_at || '').localeCompare(String(a.recorded_at || '')));
    return candidates[0] ? { status: candidates[0].status, body: candidates[0].body } : { status: 503 };
  }
  return fetchUpstream({ method: 'GET', apiPath: url.pathname, search: url.search,
    reqHeaders: { ...ENGINE_HEADERS, lang, 'accept-language': lang }, storeId: config.storeId });
}

export function createPreviewCatalog({ getConfig = loadStudioConfig, read = readPreviewSource, now = Date.now, ttl = 45_000, max = 16 } = {}) {
  const cache = new Map(), pending = new Map();
  const keyOf = (config, lang) => JSON.stringify([config.mode, config.storeId, lang]);
  return async function discover(lang = 'ar', { fresh = false } = {}) {
    lang = routeLocale(lang);
    if (!lang) throw Object.assign(new Error('Invalid preview language'), { statusCode: 400 });
    const config = { ...getConfig() }, key = keyOf(config, lang);
    let entry = cache.get(key);
    if (fresh || !entry || now() - entry.at >= ttl) {
      let task = pending.get(key);
      if (!task) {
        task = (async () => {
          const settings = await read(config, lang, '/store/settings?include[]=store');
          if (!ok(settings) || String(settings.body?.data?.store?.id) !== config.storeId)
            throw Object.assign(new Error('تعذّر التحقق من هوية المتجر المحدد لقائمة المعاينة'), { statusCode: 503 });
          const pairs = await Promise.all(Object.entries(SOURCES).map(async ([name, route]) => {
            try { return [name, await read(config, lang, route)]; } catch { return [name, { status: 503 }]; }
          }));
          const value = buildPreviewCatalog({ ...config, lang, settings, sources: Object.fromEntries(pairs) });
          // Partial failures must be retryable, not sticky for the normal TTL.
          if (pairs.every(([, result]) => ok(result))) {
            cache.delete(key); cache.set(key, { at: now(), value });
            while (cache.size > max) cache.delete(cache.keys().next().value);
          }
          return { at: now(), value };
        })().finally(() => pending.delete(key));
        pending.set(key, task);
      }
      entry = await task;
    }
    if (keyOf(getConfig(), lang) !== key) throw Object.assign(new Error('تغيّر المتجر أثناء تحميل قائمة المعاينة — أعد المحاولة'), { statusCode: 409 });
    return structuredClone(entry.value); // UI enrichment must not mutate cached samples.
  };
}
export const discoverPreviewCatalog = createPreviewCatalog();
