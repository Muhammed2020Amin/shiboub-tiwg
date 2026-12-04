// مخزن fixtures لردود Salla Store API — يُملأ بوضع record ويُقرأ في وضع mock.
// كل ملف = رد واحد: { request: {method, path, query, lang}, status, body, recorded_at }
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fixtureBelongsToStore } from '../store-resources.mjs';
import { FIXTURES_DIR, readJson, writeJson } from '../config.mjs';

/** معاملات لا تؤثر على المحتوى (ضجيج/كاش) فتُستبعد من مفتاح المطابقة. */
const NOISE_PARAMS = new Set(['_', 't', 'ts', 'cache', 'v']);

export function normalizeQuery(searchParams) {
  const pairs = [];
  for (const [k, v] of searchParams) if (!NOISE_PARAMS.has(k)) pairs.push([k, v]);
  pairs.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  return new URLSearchParams(pairs).toString();
}

export const fixtureKey = ({ method, path: p, query, lang, scope }) =>
  `${method.toUpperCase()} ${p}?${query || ''} #${lang || ''} @${scope || ''}`;

const fileFor = (req) => {
  const slug = req.path.replace(/^\/+/, '').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 80) || 'root';
  const hash = crypto.createHash('sha1').update(fixtureKey(req)).digest('hex').slice(0, 10);
  return path.join(FIXTURES_DIR, `${req.method.toLowerCase()}__${slug}__${hash}.json`);
};

let index = null; // key -> fixture

function load() {
  index = new Map();
  if (!fs.existsSync(FIXTURES_DIR)) return;
  for (const name of fs.readdirSync(FIXTURES_DIR)) {
    if (!name.endsWith('.json')) continue;
    const fx = readJson(path.join(FIXTURES_DIR, name));
    if (fx?.request) index.set(fixtureKey(fx.request), fx);
  }
}

export function allFixtures() {
  if (!index) load();
  return [...index.values()];
}

export function saveFixture(req, status, body) {
  if (!index) load();
  const fx = { request: req, status, body, recorded_at: new Date().toISOString() };
  writeJson(fileFor(req), fx);
  index.set(fixtureKey(req), fx);
  return fx;
}

/**
 * أفضل fixture للطلب: تطابق تام ← نفس النطاق (نفس المسار واللغة بأي query) ← نفس النطاق بأي لغة.
 * التطابق الجزئي يُعلَّم بـ `approximate` ليظهر في تشخيص الاستوديو.
 *
 * fixtures قديمة سُجّلت بلا حقل scope (نسخ سابقة لم تكن تعرف النطاق) لا تطابق أي طلب حالي
 * (نطاق الطلب نصّ دائمًا) — فكان وضع mock ينهار بالكامل بعد الترقية: ‎404 mock-miss‎ لكل رد
 * ومنها store/settings ←500. allowLegacy (وضع mock وحده) يفعّلها كآخر ملاذ معلَّم `legacy`:
 * تُربط بمالك قديم مثبت في resource-migration.json، وتبقى تقريبية في العملة/الشكل، ولا تُستخدم أبدًا لبدائل قراءات Live عند انقطاع
 * سلة (تُترك strict هناك — راجع اختبار «legacy fixtures cannot satisfy live fallback»).
 */
/** المعاملات التي تغيّر «نوع» الرد لا مجرد محتواه (تُطابق حرفيًا حتى في المطابقة التقريبية). */
const KIND_PARAMS = ['hooks', 'show_in'];
function kindOf(query) {
  const q = new URLSearchParams(query || '');
  return KIND_PARAMS.map((k) => `${k}=${q.get(k) ?? ''}`).join('&');
}

export function findFixture(req, { allowLegacy = false, strictCatalog = false } = {}) {
  if (!index) load();
  const exact = index.get(fixtureKey(req));
  if (exact) return { fixture: exact, approximate: false };
  if (strictCatalog) allowLegacy = false;
  const kind = kindOf(req.query);
  const want = req.scope || '';
  let storeId;
  try { const parts = JSON.parse(want); if (Array.isArray(parts)) storeId = parts[0]; } catch {}
  const scoped = { sameLang: null, anyLang: null };
  const legacy = { sameLang: null, anyLang: null };
  for (const fx of index.values()) {
    const r = fx.request;
    if (r.method !== req.method || r.path !== req.path) continue;
    // A different keyword/tag/page is a different resource, not an approximate catalogue hit.
    // In particular never turn an unknown custom URL into another merchant redirect, or
    // a tag listing into the complete latest-products list.
    const resourceQuery = req.path === '/custom-urls' || (req.path === '/products'
      && [req.query, r.query].some(query => new URLSearchParams(query || '').get('source') === 'tags'));
    if (resourceQuery) {
      const semantic = query => { const q = new URLSearchParams(query || ''); q.delete('lang'); return normalizeQuery(q); };
      if (r.lang !== req.lang || semantic(r.query) !== semantic(req.query)) continue;
      if (!r.scope) {
        let parts; try { parts = JSON.parse(want); } catch { continue; }
        if (!Array.isArray(parts) || parts.length !== 7 || !parts.slice(1, 6).every(v => v === '') || parts[6] !== 'engine') continue;
      }
    }

    // معاملات «نوع» الرد يجب أن تتطابق: component/list?hooks=… (أقسام صفحة) ليست قائمة الرئيسية،
    // و?show_in=pages ليست ?hooks=… — وإلا ظهرت عناصر الرئيسية داخل صفحة المنتج في وضع mock.
    if (kindOf(r.query) !== kind) continue;
    if (strictCatalog) {
      const query = (value) => { const q = new URLSearchParams(value || ''); q.delete('lang'); return normalizeQuery(q); };
      if (r.lang !== req.lang || query(r.query) !== query(req.query)) continue;
    }
    const bucket = (r.scope || '') === want ? scoped : !r.scope && allowLegacy && storeId && fixtureBelongsToStore(fx, storeId, { allowLegacy: true }) ? legacy : null;
    if (!bucket) continue;
    if (r.lang === req.lang && !bucket.sameLang) bucket.sameLang = fx;
    if (!bucket.anyLang) bucket.anyLang = fx;
  }
  // النطاق المطابق أولًا دائمًا: fixture مُحدَّد بنطاقه يتفوّق على قديم بلا نطاق.
  const fixture = scoped.sameLang || scoped.anyLang || legacy.sameLang || legacy.anyLang;
  if (!fixture) return null;
  const isLegacy = fixture === legacy.sameLang || fixture === legacy.anyLang;
  return { fixture, approximate: true, ...(isLegacy ? { legacy: true } : {}) };
}

/**
 * نواقص جانبية معروفة (P1-3): شارات العروض/التقييم/الكاش باك وشحنات الطلب التي
 * يطلبها المتصفح ولا يلتقطها زحف SSR. في mock فقط: إن لم يوجد fixture لهذا المعرّف
 * بالضبط نعيد — بالترتيب:
 *   1) fixture لنمط المسار نفسه (معرّف آخر — شكل حقيقي مسجّل من live، بيانات شارة تقريبية)،
 *   2) شكل فارغ صالح (لمسارات بلا أي fixture، كالشحنات ديناميكية).
 * live لا يمرّ هنا أصلًا — الصرامة تبقى كما هي (لا يُستدعى إلا من فرع mock).
 */
const SIDE_PATHS = [
  { re: /^\/offers\/product\/\d+$/, empty: () => ({ status: 200, success: true, data: [] }) },
  { re: /^\/products\/\d+\/cashback-offer$/, empty: () => ({ status: 200, success: true, data: [] }) },
  {
    re: /^\/rating\/summary\/\d+$/,
    empty: () => ({ status: 200, success: true, data: { count: 0, rating: 0, reviews: [], recommendation: 0, factors: [] } }),
  },
  // المكوّن يقرأ data كمصفوفة (فارغة ⇒ لا شحنات) — راجع OrderSinglePage/ThankYouPage.
  { re: /^\/orders\/\d+\/shipments$/, empty: () => ({ status: 200, success: true, data: [] }) },
];
const normalizeSidePath = (p) => p.replace(/\d+/g, '*');

export function findSideFixture(req) {
  if (req.method !== 'GET') return null;
  const side = SIDE_PATHS.find((s) => s.re.test(req.path));
  if (!side) return null;
  if (!index) load();
  const want = normalizeSidePath(req.path);
  let storeId;
  try { const parts = JSON.parse(req.scope); if (Array.isArray(parts)) storeId = parts[0]; } catch {}
  // تطابق النمط: نفس اللغة أولًا، ثم أي لغة — وأردود 4xx المسجّلة لا تُورَّث.
  let fallback = null;
  for (const fx of index.values()) {
    const r = fx.request;
    if (req.scope && (!storeId || !fixtureBelongsToStore(fx, storeId, { allowLegacy: true }))) continue;
    if (r.method !== req.method || normalizeSidePath(r.path) !== want || fx.status >= 400) continue;
    if (r.lang === req.lang) return { fixture: fx, approximate: true, kind: 'pattern' };
    if (!fallback) fallback = fx;
  }
  if (fallback) return { fixture: fallback, approximate: true, kind: 'pattern' };
  return {
    fixture: { request: { ...req }, status: 200, body: side.empty() },
    approximate: true,
    kind: 'empty',
  };
}

export function reloadFixtures() {
  index = null;
  load();
}
