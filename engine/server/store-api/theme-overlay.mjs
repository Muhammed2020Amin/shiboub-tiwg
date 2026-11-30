// طبقة إعدادات الثيم على ردود Store API (نظير applyDraft/withSnapshot في render.mjs لـ Twig):
//   store/settings  → theme.settings / theme.color / theme.font / theme.customization
//   component/list  (بلا استعلام = قائمة الرئيسية) → تخطيط المحرر عند تفعيله
// الحالة: المسودة المرسلة في ترويسة x-studio-draft (المحرر/SSR) وإلا المحفوظ.
import crypto from 'node:crypto';
import { DRAFT_HEADER, effectiveState, getSchemaSync } from '../theme-state.mjs';

function draftOf(ctx) {
  const raw = ctx.req?.headers?.[DRAFT_HEADER];
  return (Array.isArray(raw) ? raw[0] : raw) || null;
}

// ───────────── store/settings ─────────────
export function themeSettingsOverlay(ctx, status, body) {
  if (status >= 400 || !/^\/store\/settings\/?$/.test(ctx.apiPath) || !body?.data?.theme) return body;
  if (ctx.req?.headers?.['x-studio-raw']) return body; // قيم المتجر الأصلية (للمحرر)
  const st = effectiveState(draftOf(ctx), ctx.storeId);
  const schema = getSchemaSync();
  const theme = { ...body.data.theme };
  const upstream = theme.settings && typeof theme.settings === 'object' ? theme.settings : {};

  // قيم twilight.json الافتراضية تملأ ما لا يعرفه المتجر فقط (كأن الثيم مُثبّت للتو)،
  // ثم قيم المتجر، ثم المحفوظ/المسودة من المحرر.
  const defaults = {};
  for (const [k, v] of Object.entries(schema.settingsDefaults || {})) if (!(k in upstream)) defaults[k] = v;
  theme.settings = { ...defaults, ...upstream, ...st.settings };

  if (st.color && Object.keys(st.color).length) theme.color = deriveColor(theme.color || {}, st.color);
  if (st.font) theme.font = { ...(theme.font || {}), ...st.font };
  if (st.customization && Object.keys(st.customization).length) {
    theme.customization = { ...(theme.customization || {}), ...st.customization };
  }
  // هوية المتجر من المحرر (لوحة «تفاصيل المتجر والهوية») — محلية فقط، لا تُرسل لسلة.
  let store = body.data.store;
  if (store && st.store && Object.keys(st.store).length) {
    store = { ...store };
    for (const k of ['name', 'description', 'logo', 'icon']) if (typeof st.store[k] === 'string' && st.store[k] !== '') store[k] = st.store[k];
    if (st.store.social) store.social = Object.fromEntries(Object.entries(st.store.social).filter(([, v]) => v));
    if (st.store.contacts) store.contacts = { ...(store.contacts || {}), ...st.store.contacts };
  }
  return { ...body, data: { ...body.data, theme, ...(store ? { store } : {}) } };
}

// ───────────── component/list (الرئيسية) ─────────────
const HOME_LIST_RE = /^\/component\/list\/?$/;

/**
 * الحقول الناقصة تُملأ من blockDefaults/componentDefaults — نفس ما يفعله المحرك عند إنشاء عنصر
 * (blockFor: fields = {key?, ...defaults}). عنصر بلا حقول (مستورد، أو أُنشئ خارج المحرر) كان يصل
 * المكوّن بـ data.slides/features/banners == undefined فيسقط التصيير بـ "reading 'length'".
 * المفاتيح الحاضرة في العنصر تبقى كما هي (حتى المصفوفة الفارغة — حذف كل الشرائح مقصود).
 */
function defaultsFor(schema, path) {
  const full = `home.${String(path).replace(/^home\./, '')}`;
  return schema.blockDefaults?.[full] ?? schema.componentDefaults?.[full] ?? {};
}

function isHomeList(ctx) {
  if (!HOME_LIST_RE.test(ctx.apiPath)) return false;
  for (const k of ctx.url.searchParams.keys()) if (k !== 'lang') return false;
  return true;
}

export function homeLayoutOverlay(ctx, status, body) {
  if (status >= 400 || !isHomeList(ctx) || ctx.req?.headers?.['x-studio-raw']) return body;
  const st = effectiveState(draftOf(ctx), ctx.storeId);
  if (!st.home.enabled || !Array.isArray(st.home.layout)) return body;
  const schema = getSchemaSync();
  const keyByPath = new Map();
  for (const c of schema.components || []) if (c.key) keyByPath.set(String(c.path).replace(/^home\./, ''), c.key);

  const data = st.home.layout
    .filter((b) => b.visible !== false)
    .map((b) => ({
      ...(keyByPath.has(b.path) ? { key: keyByPath.get(b.path) } : {}),
      ...localizeFields({ ...defaultsFor(schema, b.path), ...(b.fields || {}) }, ctx.lang),
      path: b.path,
      // HomePage يستخدم data.__dev_id مفتاحًا لـ React: إعادة الترتيب لا تعيد تركيب بقية العناصر،
      // وتغيّر شكل قائمة (إضافة/حذف/ترتيب شرائح) يعيد تركيب العنصر — كما في listsReshaped الرسمي،
      // لأن مكونات الويب (السلايدر) تأخذ عناصرها مرة واحدة عند البدء.
      __dev_id: `${b.id}~${shapeSignature(b.fields)}`,
    }));
  return { ...body, data };
}

// ───────────── component/list?hooks=… (أقسام صفحات المنتج/التصنيف/الصفحات) ─────────────
// PageBlocks في المحرك يطلب component/list?hooks=<hook>&product_id|category_id|page_id=<id>.
// التخطيط: تخصيص العنصر (entities['product_id:123']) إن وُجد، وإلا الأساسي لكل صفحات النوع (all).
export const SCOPE_PARAMS = ['product_id', 'category_id', 'page_id'];

export function hookBlocksOverlay(ctx, status, body) {
  if (status >= 400 || !HOME_LIST_RE.test(ctx.apiPath) || ctx.req?.headers?.['x-studio-raw']) return body;
  const hook = ctx.url.searchParams.get('hooks');
  if (!hook) return body;
  const st = effectiveState(draftOf(ctx), ctx.storeId);
  const entry = st.hooks?.[hook];
  if (!entry) return body;
  const param = SCOPE_PARAMS.find((k) => ctx.url.searchParams.has(k));
  const scoped = param ? entry.entities?.[`${param}:${ctx.url.searchParams.get(param)}`] : null;
  const layout = Array.isArray(scoped) ? scoped : Array.isArray(entry.all) ? entry.all : null;
  if (!layout) return body;
  return { ...body, data: blocksToList(layout, ctx.lang) };
}

// الحقول متعددة اللغات يحفظها المحرر {ar, en} (كمحرر سلة)، وسلة تعيدها للثيم نصًا بلغة الطلب.
const LANG_KEYS = new Set(['ar', 'en']);
const isLangMap = (v) => v != null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0 && Object.keys(v).every((k) => LANG_KEYS.has(k)) && Object.values(v).every((x) => typeof x === 'string');
function localizeValue(v, lang) {
  if (isLangMap(v)) return v[lang] || v.ar || v.en || '';
  if (Array.isArray(v)) return v.map((x) => localizeValue(x, lang));
  if (v != null && typeof v === 'object') return localizeFields(v, lang);
  return v;
}
function localizeFields(fields, lang) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = localizeValue(v, lang);
  return out;
}

function blocksToList(layout, lang) {
  const schema = getSchemaSync();
  const keyByPath = new Map();
  for (const c of schema.components || []) if (c.key) keyByPath.set(String(c.path).replace(/^home\./, ''), c.key);
  return layout
    .filter((b) => b.visible !== false)
    .map((b) => ({
      ...(keyByPath.has(b.path) ? { key: keyByPath.get(b.path) } : {}),
      ...localizeFields({ ...defaultsFor(schema, b.path), ...(b.fields || {}) }, lang),
      path: b.path,
      __dev_id: `${b.id}~${shapeSignature(b.fields)}`,
    }));
}

// ───────────── menus/header · menus/footer ─────────────
const MENU_RE = /^\/menus\/(header|footer)\/?$/;
export function menusOverlay(ctx, status, body) {
  if (status >= 400 || ctx.req?.headers?.['x-studio-raw']) return body;
  const m = MENU_RE.exec(ctx.apiPath);
  if (!m) return body;
  const lang = (ctx.url.searchParams.get('lang') || ctx.lang || 'ar').startsWith('en') ? 'en' : 'ar';
  const items = effectiveState(draftOf(ctx), ctx.storeId).menus?.[m[1]]?.[lang];
  if (!Array.isArray(items)) return body;
  return { ...body, data: toSallaMenu(items) };
}

/** عناصر المحرر {id,title,url,target?,image?,children} ← شكل رد سلة الكامل. */
export function toSallaMenu(items, seq = { n: 900000 }) {
  // معرّفات العناصر الجديدة (mi-…) فريدة عبر كل المستويات — مفاتيح React في MainLinks/القائمة
  return items.map((it, i) => {
    const id = /^\d+$/.test(String(it.id)) ? Number(it.id) : seq.n++;
    const children = toSallaMenu(it.children || [], seq);
    const target = it.target === '_blank' ? '_blank' : '_self';
    return {
      id,
      order: i + 1,
      title: it.title,
      // روابط javascript:/data: من المحرر لا تصل إلى href في المعاينة
      url: /^\s*(javascript|data|vbscript):/i.test(it.url || '') ? '#' : it.url || '#',
      products: '',
      is_by_form_builder: true,
      attrs: ` id="${id}"`,
      link_attrs: ` target="${target}"`,
      target,
      image: it.image || null,
      has_children: children.length > 0,
      children,
    };
  });
}

/** توقيع «شكل» القوائم فقط: الطول + ترتيب العناصر النسبي — تعديل قيمة داخل عنصر لا يغيّره عادةً. */
export function shapeSignature(fields) {
  const parts = [];
  for (const [k, v] of Object.entries(fields || {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (!Array.isArray(v)) continue;
    const items = v.map((x) => JSON.stringify(x));
    const sorted = [...items].sort();
    // ترتيب كل عنصر عبر خريطة (O(n log n)) بدل indexOf المتكرر (O(n²)) — النتيجة مطابقة:
    // indexOf يُرجع أول ظهور في المصفوفة المرتبة، ونفس المعنى عند تكرار القيم.
    const rank = new Map();
    for (let i = 0; i < sorted.length; i++) if (!rank.has(sorted[i])) rank.set(sorted[i], i);
    parts.push(`${k}:${v.length}:${items.map((x) => rank.get(x)).join('.')}`);
  }
  if (!parts.length) return '0';
  return crypto.createHash('md5').update(parts.join('|')).digest('hex').slice(0, 6);
}

// ───────────── الألوان ─────────────
// المحرك يحوّل theme.color إلى متغيرات CSS (apply-theme.ts): primary و reverse_text و reverse_primary.
// سلة تحسبها من اللون الأساسي؛ نقرّبها (متجر التجربة: #ed1c24 → #6e0000 / #ffe8f0 ؛ هنا #6d0d11 / #fde8e9).
export function deriveColor(upstream, edit) {
  const out = { ...upstream, ...edit };
  if (edit.primary && /^#[0-9a-f]{3,6}$/i.test(edit.primary)) {
    const rgb = hexToRgb(edit.primary);
    const dark = luminance(rgb) < 0.4;
    if (!edit.reverse_text) out.reverse_text = rgbToHex(dark ? mix(rgb, [255, 255, 255], 0.9) : mix(rgb, [0, 0, 0], 0.75));
    if (!edit.reverse_primary) out.reverse_primary = rgbToHex(dark ? mix(rgb, [0, 0, 0], 0.54) : mix(rgb, [255, 255, 255], 0.5));
    if (typeof edit.is_dark !== 'boolean') out.is_dark = dark;
  }
  return out;
}

function hexToRgb(hex) {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
function rgbToHex(rgb) {
  return `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
}
function mix(a, b, t) {
  return a.map((v, i) => v + (b[i] - v) * t);
}
function luminance(rgb) {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
