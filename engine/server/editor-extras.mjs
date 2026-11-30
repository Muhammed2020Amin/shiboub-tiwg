// نقاط المحرر الإضافية — نظير ما يقدمه dev/server/server.mjs في shiboub-twig لمحرره:
//   GET  /api-editor/pages         قائمة الصفحات المجمّعة (+ hooks الأقسام ونطاقها لكل نوع صفحة)
//   GET  /api-editor/store-menus   القوائم الأصلية للمتجر (قبل طبقة المحرر) — نقطة بداية «تخصيص القائمة»
//   GET  /api-editor/store-info    هوية المتجر الأصلية (الاسم/الشعار/الوصف/التواصل)
//   GET  /api-editor/gallery       معرض الصور: المرفوعات + صور المتجر المحفوظة (fixtures)
//   GET  /api-editor/icons         أسماء أيقونات سلة (sicon-*) من خط المحرر المحلي
//   GET  /api-editor/compat        فحص توافق: المحرك الرسمي + تسجيل المكوّنات + الإعدادات + الحالة
import { storeLanguages } from '../client/locales.js';
import { storefrontIdentity } from './store-api/storefront-links.mjs';
import { loadStudioConfig } from './config.mjs';
import { discoverPreviewCatalog } from './preview-catalog.mjs';
import { themeRoutes } from './routes-list.mjs';
import { ENGINE_HEADERS } from './store-api/upstream.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { DEV_ROOT, THEME_ROOT, INTERNAL_API_BASE } from './config.mjs';
import { allFixtures } from './store-api/fixtures.mjs';
import { fixtureBelongsToStore, legacyUploadsForStore, uploadsForStore, UPLOADS_DIR } from './store-resources.mjs';
import { stateStoreId } from './theme-state.mjs';
import { getTwilightRaw, loadSaved } from './theme-state.mjs';

const EDITOR_DIR = path.join(DEV_ROOT, 'editor');
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg|avif)$/i;

// ───────────────────────── الصفحات ─────────────────────────
// قوالب أنواع الصفحات فقط. العينات الفعلية تُكتشف من المتجر المحدد، ولا توجد معرّفات عرض هنا.
const PRODUCT_HOOKS = [
  ['product.single.before_product_info', 'قبل معلومات المنتج'],
  ['product:single.description.end', 'نهاية وصف المنتج'],
  ['product.single.before_customer_reviews', 'قبل تقييمات العملاء'],
  ['product.single.before_product_recommendations', 'قبل المنتجات المقترحة'],
  ['product.single.after_product_recommendations', 'بعد المنتجات المقترحة'],
];
const CATEGORY_HOOKS = [
  ['product.index.before_products_group_with_filter', 'قبل شبكة المنتجات'],
  ['product.index.after_products_group_with_filter', 'بعد شبكة المنتجات'],
  ['product.index.after_testimonials', 'بعد آراء العملاء'],
];
const PAGE_HOOKS = [['information_page.information_page', 'أسفل محتوى الصفحة']];
const hooks = (list) => list.map(([name, label]) => ({ name, label }));

export const PAGE_GROUPS = [
  {
    title: 'التسوق',
    pages: [
      { key: 'home', label: 'الرئيسية', path: '/' },
      {
        key: 'product', label: 'صفحة منتج', path: null,
        scope: 'product_id', entity: 'products', idPattern: '/p(\\d+)(?:[/?#]|$)', hooks: hooks(PRODUCT_HOOKS),
        zones: ['معرض الصور', 'معلومات المنتج والسعر', 'الخيارات والكمية والإضافة للسلة', 'الوصف والتفاصيل', 'التقييمات', 'المنتجات المقترحة'],
        settingsGroup: 'المنتج',
      },
      {
        key: 'category', label: 'قسم (تصنيف)', path: null,
        scope: 'category_id', entity: 'categories', idPattern: '/c(\\d+)(?:[/?#]|$)', hooks: hooks(CATEGORY_HOOKS),
        zones: ['عنوان القسم ومسار التنقل', 'الفلاتر والترتيب', 'شبكة المنتجات', 'آراء العملاء'],
      },
      // المحرك (seo-redirects.ts) نقل /offers و/latest-products و/most-sales-products إلى /products?source=…
      // بتحويل 301، و/products بلا source يحوَّل إلى source=latest — نذهب مباشرة للمسار النهائي.
      { key: 'products', label: 'كل المنتجات', path: '/products' },
      { key: 'offers', label: 'التخفيضات', path: '/products?source=offers' },
      { key: 'latest', label: 'وصل حديثًا', path: '/products?source=latest' },
      { key: 'most-sales', label: 'الأكثر مبيعًا', path: '/products?source=sales' },
      { key: 'search', label: 'نتائج البحث', path: '/search' },
      { key: 'brands', label: 'الماركات', path: '/brands' },
      { key: 'brand', label: 'صفحة ماركة', path: null, entity: 'brands', idPattern: '/brands/(\\d+)(?:[/?#]|$)' },
      { key: 'cart', label: 'سلة المشتريات', path: '/cart' },
    ],
  },
  {
    title: 'المحتوى',
    pages: [
      { key: 'blog', label: 'المدونة', path: '/blog' },
      { key: 'article', label: 'مقال', path: null, entity: 'blog_articles', idPattern: '/a-(\\d+)(?:[/?#]|$)' },
      { key: 'author', label: 'كاتب', path: null, idPattern: '/blog/author/(\\d+)(?:[/?#]|$)' },
      {
        key: 'page', label: 'صفحة ثابتة', path: null,
        scope: 'page_id', entity: 'pages', idPattern: '/page-(\\d+)(?:[/?#]|$)', hooks: hooks(PAGE_HOOKS),
        zones: ['عنوان الصفحة', 'محتوى الصفحة'],
      },
      { key: 'testimonials', label: 'آراء العملاء', path: '/testimonials' },
      { key: 'reviews', label: 'التقييمات', path: '/reviews' },
      { key: 'loyalty', label: 'برنامج الولاء', path: '/loyalty' },
    ],
  },
  {
    title: 'ما بعد الشراء وحسابي',
    pages: [
      { key: 'orders', label: 'طلباتي', path: '/account/orders' },
      { key: 'wishlist', label: 'المفضلة', path: '/account/wishlist' },
      { key: 'profile', label: 'الملف الشخصي', path: '/account/profile' },
      { key: 'notifications', label: 'الإشعارات', path: '/account/notifications' },
      { key: 'wallet', label: 'المحفظة', path: '/account/wallet' },
      { key: 'thankyou', label: 'شكرًا لك', path: null },
    ],
  },
  {
    title: 'أخرى',
    pages: [{ key: 'not-found', label: 'صفحة غير موجودة (404)', path: '/this-page-does-not-exist' }],
  },
];

/** Local route samples and explicit empty states, scoped to the selected store/mode/language. */
export async function storePages(lang, options) {
  const catalog = await discoverPreviewCatalog(lang, options);
  const groups = PAGE_GROUPS.map((group) => ({ ...group, pages: group.pages.map((page) => {
    const path = catalog.paths[page.key] ?? page.path;
    return { ...page, path, disabled: !path, ...(catalog.samples[page.key] ? { sample: catalog.samples[page.key] } : {}),
      ...(!path ? { reason: catalog.reasons[page.key] || 'لا توجد عينة متاحة' } : {}) };
  }) }));
  return { store_id: catalog.store_id, mode: catalog.mode, lang, groups, routes: themeRoutes(lang, catalog),
    skipped: Object.entries(catalog.reasons).map(([type, reason]) => ({ type, reason })) };
}

// ───────────────────────── بيانات المتجر الأصلية ─────────────────────────
async function rawApi(apiPath, lang, storeId = loadStudioConfig().storeId) {
  const r = await fetch(`${INTERNAL_API_BASE}${apiPath}`, { headers: { ...ENGINE_HEADERS, 'x-studio-store': storeId, 'x-studio-raw': '1', 'accept-language': lang, lang } });
  const json = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, json, storeId };
}

/** عناصر سلة ← شكل المحرر المختصر {id,title,url,target?,image?,children}. */
function fromSallaMenu(items) {
  return (Array.isArray(items) ? items : []).map((it) => ({
    id: String(it.id ?? ''),
    title: String(it.title ?? ''),
    url: String(it.url ?? ''),
    ...(it.target === '_blank' ? { target: '_blank' } : {}),
    ...(typeof it.image === 'string' && it.image ? { image: it.image } : {}),
    children: fromSallaMenu(it.children),
  }));
}

export async function storeMenus(lang) {
  const [header, footer] = await Promise.all([rawApi(`/menus/header?lang=${lang}`, lang), rawApi(`/menus/footer?lang=${lang}`, lang)]);
  return { store_id: header.storeId, lang, header: fromSallaMenu(header.json?.data), footer: fromSallaMenu(footer.json?.data) };
}

export async function storeInfo(lang) {
  const { json, ok, storeId } = await rawApi(
    '/store/settings?include%5B%5D=store&include%5B%5D=theme&include%5B%5D=settings&include%5B%5D=languages&include%5B%5D=currencies',
    lang,
  );
  const s = json?.data?.store || {};
  if (!ok || String(s.id) !== storeId) throw Object.assign(new Error('تعذر التحقق من هوية المتجر لبيانات المحرر'), { statusCode: 503 });
  const languages = storeLanguages(json?.data?.languages);
  return {
    store_id: storeId,
    identity: storefrontIdentity(s, storeId),
    id: s.id,
    name: s.name || '',
    description: s.description || '',
    logo: s.logo || '',
    icon: s.icon || '',
    social: s.social && typeof s.social === 'object' ? s.social : {},
    contacts: s.contacts && typeof s.contacts === 'object' ? s.contacts : {},
    apps: s.apps && typeof s.apps === 'object' ? s.apps : {},
    url: s.url,
    languages: languages.map((row) => row.code),
    language_details: languages,
    languages_available: languages.length > 0,
  };
}

// ───────────────────────── المعرض ─────────────────────────
export function gallery(storeId) {
  const id = stateStoreId(storeId), items = [];
  const addUpload = (file, url) => {
    if (!IMAGE_EXT.test(file)) return;
    try {
      const st = fs.statSync(file);
      if (st.isFile()) items.push({ url, name: path.basename(file), group: 'مرفوعات المحرر', size: st.size, at: st.mtimeMs });
    } catch (err) { if (err.code !== 'ENOENT') throw err; }
  };
  const directory = uploadsForStore(id);
  if (fs.existsSync(directory)) for (const name of fs.readdirSync(directory))
    addUpload(path.join(directory, name), `/__studio/uploads/${id}/${encodeURIComponent(name)}`);
  for (const name of legacyUploadsForStore(id)) addUpload(path.join(UPLOADS_DIR, name), `/__studio/uploads/${encodeURIComponent(name)}`);
  items.sort((a, b) => b.at - a.at);
  const seen = new Set(items.map((item) => item.url));
  const walk = (node, group) => {
    if (items.length >= 600) return;
    if (typeof node === 'string') {
      if (/^https?:\/\/[^\s"]+\.(png|jpe?g|webp|gif|svg|avif)(\?[^\s"]*)?$/i.test(node) && !seen.has(node) && !/\/(flags|payment|icons?)\//i.test(node)) {
        let name = node.split('/').pop().split('?')[0];
        try { name = decodeURIComponent(name); } catch {}
        seen.add(node); items.push({ url: node, name, group });
      }
    } else if (Array.isArray(node)) node.forEach((value) => walk(value, group));
    else if (node && typeof node === 'object') Object.values(node).forEach((value) => walk(value, group));
  };
  // No global TTL cache: fixture index already lives in memory; a sync is visible immediately.
  for (const fx of allFixtures()) {
    if (fx.request?.method !== 'GET' || fx.status >= 400 || !fixtureBelongsToStore(fx, id, { allowLegacy: true })) continue;
    const route = fx.request.path || '';
    if (!/^\/(store\/settings|products|categories|brands|component\/list|menus|blog|pages)(?:\/|$)/.test(route)) continue;
    const group = /products/.test(route) ? 'صور المنتجات' : /component\/list/.test(route) ? 'صور أقسام الرئيسية' : /brands/.test(route) ? 'الماركات' : /categories/.test(route) ? 'التصنيفات' : /blog/.test(route) ? 'المدونة' : 'المتجر';
    walk(fx.body, group);
  }
  return items;
}

// ───────────────────────── الأيقونات ─────────────────────────
let iconCache = null;
export function icons() {
  if (iconCache) return iconCache;
  try {
    const css = fs.readFileSync(path.join(EDITOR_DIR, 'fonts', 'sallaicons.css'), 'utf8');
    iconCache = [...new Set((css.match(/\.sicon-[a-z0-9_-]+(?=:before)/g) || []).map((x) => x.slice(1)))].sort();
  } catch {
    iconCache = [];
  }
  return iconCache;
}

// ───────────────────────── فحص التوافق ─────────────────────────
function walkFiles(dir, exts, out = [], depth = 0) {
  if (depth > 8 || !fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, exts, out, depth + 1);
    else if (exts.test(e.name)) out.push(p);
  }
  return out;
}

/** مفاتيح registerHomeComponents في app/router.tsx + DefaultHomeComponents في المحرك. */
function registeredHomePaths() {
  const engineDefaults = ['fixed-banner', 'photos-slider', 'testimonial', 'store-features', 'youtube', 'square-photos', 'fixed-products', 'products-slider', 'parallax-background', 'featured-products', 'bundle-component'];
  const out = new Set(engineDefaults);
  let src = '';
  try {
    src = fs.readFileSync(path.join(THEME_ROOT, 'app', 'router.tsx'), 'utf8');
  } catch {}
  const m = /registerHomeComponents\(\{([\s\S]*?)\}\);/.exec(src);
  if (m) {
    for (const line of m[1].split('\n')) {
      const k = /^\s*(?:'([^']+)'|([a-zA-Z][\w-]*))\s*:/.exec(line.replace(/\/\/.*$/, ''));
      if (k) out.add((k[1] || k[2]).split(':')[0]);
    }
  }
  return { set: out, routerFound: !!m };
}

function runManifestCheck() {
  const bin = path.join(THEME_ROOT, 'node_modules', '@salla.sa', 'twilight-theme-engine', 'bin', 'twilight-check-manifest.mjs');
  return new Promise((resolve) => {
    if (!fs.existsSync(bin)) return resolve({ ok: false, missing: true, output: 'twilight-check-manifest غير مثبت (pnpm install)' });
    execFile(process.execPath, [bin], { cwd: THEME_ROOT, timeout: 20_000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const output = `${stdout || ''}${stderr || ''}`.trim();
      const sum = /(\d+)\s+error\(s\),\s+(\d+)\s+warning\(s\)/.exec(output);
      resolve({ ok: !err && (!sum || Number(sum[1]) === 0), errors: sum ? Number(sum[1]) : err ? 1 : 0, warnings: sum ? Number(sum[2]) : 0, output });
    });
  });
}

export async function compat() {
  const raw = getTwilightRaw();
  const saved = loadSaved();
  const checks = [];
  const add = (title, issues, docs, { warnOnly = false } = {}) => checks.push({ title, ok: issues.length === 0, warnOnly, issues: issues.slice(0, 12), docs });

  // 1) فحص المحرك الرسمي
  const manifest = await runManifestCheck();
  add(
    `twilight.json يجتاز فحص المحرك الرسمي (twilight-check-manifest): ${manifest.errors ?? '?'} خطأ · ${manifest.warnings ?? 0} تحذير`,
    manifest.ok ? [] : manifest.output.split('\n').filter((l) => /✗|✖|error|warn|⚠/i.test(l)).slice(0, 10).concat(manifest.missing ? [manifest.output] : []),
    'pnpm check:manifest — @salla.sa/twilight-theme-engine/bin',
  );

  // 2) بيانات twilight.json الأساسية
  const meta = [];
  if (!raw.name?.ar || !raw.name?.en) meta.push('name يجب أن يحوي ar و en');
  for (const k of ['author_email', 'repository', 'support_url']) if (!raw[k]) meta.push(`الحقل ${k} مفقود`);
  if (!raw.description?.ar && !raw.description?.en) meta.push('description فارغ');
  add('بيانات الثيم الأساسية في twilight.json مكتملة', meta, 'docs/02-salla-cli/11-theme-components/03-publish.md');

  // 3) حقول المكوّنات
  const fieldIssues = [];
  const paths = new Set();
  for (const c of raw.components || []) {
    if (!/^home\./.test(c.path || '')) fieldIssues.push(`${c.path || '(بلا path)'}: path يجب أن يبدأ بـ home.`);
    if (paths.has(c.path)) fieldIssues.push(`${c.path}: مكرر`);
    paths.add(c.path);
    if (!c.key) fieldIssues.push(`${c.path}: key (UUID) مفقود — محرر سلة يربط القيم به`);
    const ids = new Set();
    for (const f of c.fields || []) {
      if (!f.id) fieldIssues.push(`${c.path}: حقل بلا id`);
      else if (ids.has(f.id)) fieldIssues.push(`${c.path}: معرّف حقل مكرر ${f.id}`);
      ids.add(f.id);
      if (!f.type) fieldIssues.push(`${c.path}.${f.id}: type مفقود`);
    }
  }
  add(`حقول المكوّنات المخصصة سليمة (${(raw.components || []).length} مكوّنًا)`, fieldIssues, 'docs/03-playground/02-concepts/06-twilight-json-to-settings.md');

  // 4) كل مكوّن مخصص له مكوّن React مسجّل
  const reg = registeredHomePaths();
  const unregistered = (raw.components || []).map((c) => String(c.path).replace(/^home\./, '')).filter((p) => !reg.set.has(p));
  add(
    'كل مكوّن في twilight.json مسجّل في registerHomeComponents (app/router.tsx)',
    reg.routerFound ? unregistered.map((p) => `home.${p} بلا مكوّن مسجّل — سيظهر «Unknown component» في المتجر`) : ['تعذر قراءة registerHomeComponents من app/router.tsx'],
    'docs/03-playground/04-reference/03-commerce/10-register-home-components.md',
  );

  // 5) الإعدادات مستهلكة في الكود (الثيم أو المحرك)
  const settingIds = (raw.settings || []).filter((s) => s.id && s.type !== 'static').map((s) => s.id);
  const sources = [
    ...walkFiles(path.join(THEME_ROOT, 'app'), /\.(tsx?|jsx?|s?css)$/),
    ...walkFiles(path.join(THEME_ROOT, 'node_modules', '@salla.sa', 'twilight-theme-engine', 'dist'), /\.(m?js)$/),
  ];
  const remaining = new Set(settingIds);
  for (const f of sources) {
    if (!remaining.size) break;
    let txt = '';
    try {
      txt = fs.readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    for (const id of [...remaining]) if (txt.includes(id)) remaining.delete(id);
  }
  add(
    `كل إعداد في twilight.json تقرؤه الواجهة (${settingIds.length} إعدادًا)`,
    [...remaining].map((id) => `${id}: معرّف في twilight.json ولا يقرؤه كود الثيم أو المحرك — مفتاح بلا أثر في المحرر`),
    'docs/03-playground/04-reference/00-core/17-settings-error.md',
    { warnOnly: true },
  );

  // 6) الحالة المحفوظة تشير لمكوّنات موجودة
  const stateIssues = [];
  const knownPaths = new Set([...reg.set, ...(raw.components || []).map((c) => String(c.path).replace(/^home\./, ''))]);
  const checkBlocks = (blocks, where) => {
    for (const b of blocks || []) if (!knownPaths.has(String(b.path).split(':')[0])) stateIssues.push(`${where}: «${b.path}» غير مسجّل`);
  };
  if (Array.isArray(saved.home.layout)) checkBlocks(saved.home.layout, 'الرئيسية');
  for (const [hook, v] of Object.entries(saved.hooks || {})) {
    checkBlocks(v.all, hook);
    for (const [k, list] of Object.entries(v.entities || {})) checkBlocks(list, `${hook} (${k})`);
  }
  add('تخطيطات المحرر المحفوظة تشير إلى مكوّنات موجودة فقط', stateIssues, 'docs/03-playground/04-reference/03-commerce/12-page-blocks.md');

  // 7) لا أصول محلية في القيم المحفوظة
  const json = JSON.stringify(saved);
  const local = [...new Set(json.match(/\/__studio\/uploads\/[a-z0-9]+\.[a-z]+|https?:\/\/(?:localhost|127\.0\.0\.1)[^"]*/gi) || [])];
  add(
    'لا روابط أصول محلية في الإعدادات المحفوظة',
    local.map((u) => `${u} — صورة رُفعت محليًا؛ ارفعها لمعرض سلة واستبدل الرابط قبل نقل الإعدادات`),
    'المرفوعات تُخدم من dev/data/uploads فقط',
    { warnOnly: true },
  );

  // 8) تعديلات البيانات المحلية (القوائم/الهوية) لن تُنشر مع الثيم
  const storeEdits = [];
  for (const t of ['header', 'footer']) for (const l of Object.keys(saved.menus?.[t] || {})) if (Array.isArray(saved.menus?.[t]?.[l])) storeEdits.push(`قائمة ${t === 'header' ? 'الهيدر' : 'الفوتر'} (${l}) معدّلة محليًا — تُدار في لوحة سلة ← القوائم`);
  if (Object.keys(saved.store || {}).length) storeEdits.push(`هوية المتجر معدّلة محليًا (${Object.keys(saved.store).join('، ')}) — تُدار في لوحة سلة ← إعدادات المتجر`);
  add('تعديلات بيانات المتجر محلية فقط (لا تُرفع مع الثيم)', storeEdits, 'الاستوديو لا يكتب إلى سلة أبدًا', { warnOnly: true });

  const hard = checks.filter((c) => !c.ok && !c.warnOnly).length;
  return { ok: hard === 0, warnings: checks.filter((c) => !c.ok && c.warnOnly).length, checks, at: new Date().toISOString() };
}
