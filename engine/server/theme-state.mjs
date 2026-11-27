// حالة الثيم في الاستوديو — نظير theme-schema + settings-data + home-layout + drafts في shiboub-twig.
//
// المصدر الوحيد للحقيقة على الخادم (نموذج Twig): القيم المحفوظة + مسودة جلسة المحرر تُطبَّق كطبقة
// (overlay) على ردود Store API نفسها (store/settings و component/list)، فيرى SSR والمتصفح
// والمحرك نفس البيانات تمامًا كما لو كانت قادمة من سلة. معاينة المحرك الرسمي (twilight.preview.json)
// مُعطّلة في vite-host.mjs حتى لا يوجد مصدران.
//
// شكل الحالة (متوافق مع DevPreviewState الرسمي {enabled, settings, layout} + ما يقرؤه المحرك من theme):
//   {
//     settings:      { <setting id>: value }            ← theme.settings (فوق قيم المتجر)
//     color:         { primary?, text?, is_dark?, reverse_primary?, reverse_text? } ← theme.color
//     font:          { name, url, family_name? } | null ← theme.font
//     customization: { css?, js? }                       ← theme.customization (custom code)
//     home:          { enabled, layout: [{ id, path, visible?, fields }] | null }  ← component/list
//     hooks:         { <hook>: { all?: blocks|null, entities?: { 'product_id:123': blocks } } }
//                    ← component/list?hooks=<hook>&product_id=… (أقسام صفحات المنتج/التصنيف/الصفحات)
//     menus:         { header: { ar?: items, en?: items }, footer: {…} }  ← menus/header|footer
//     store:         { name?, description?, logo?, icon?, social?, contacts? }  ← store/settings data.store
//   }
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { DATA_DIR, THEME_ROOT, readJson, writeJson } from './config.mjs';

export const STATE_FILE = path.join(DATA_DIR, 'theme-state.json');
export const SETTINGS_FILE = path.join(DATA_DIR, 'theme-settings.json');
export const LAYOUT_FILE = path.join(DATA_DIR, 'home-layout.json');
export const PAGES_FILE = path.join(DATA_DIR, 'page-layouts.json');
export const STORE_FILE = path.join(DATA_DIR, 'store-overrides.json');
const TWILIGHT_JSON = path.join(THEME_ROOT, 'twilight.json');

export const DRAFT_HEADER = 'x-studio-draft';
const DRAFT_ID_RE = /^[a-zA-Z0-9_-]{16,80}$/;
const DRAFT_TTL_MS = 60 * 60 * 1000;
const MAX_DRAFTS = 32;
const MAX_STATE_BYTES = 2 * 1024 * 1024;

/** أحداث التغيير: 'change' { scope: 'saved'|'draft'|'schema', draftId?, revision, at } */
export const themeEvents = new EventEmitter();
themeEvents.setMaxListeners(100);

// ───────────────────────── سياق الطلب (ربط SSR بالمسودة) ─────────────────────────
// SSR يستدعي الـ API عبر HTTP داخلي (ky → fetch)؛ AsyncLocalStorage يحمل draftId من طلب الصفحة
// إلى كل fetch داخل نفس سلسلة async، ومُغلّف fetch يضيفه كترويسة.
export const requestContext = new AsyncLocalStorage();

let fetchPatched = false;
/**
 * ترويسات سياق الطلب التي تُمرَّر من طلب الصفحة إلى كل fetch داخلي للـ Store API:
 *  draftId → x-studio-draft (مسودة المحرر) · simId → x-studio-sim (هوية زائر المحاكاة)
 *  syncToken → x-studio-sync (جلسة مزامنة حية: تسجيل الردود من المتجر الحقيقي)
 */
export const CONTEXT_HEADERS = { draftId: DRAFT_HEADER, simId: 'x-studio-sim', syncToken: 'x-studio-sync' };
export function installDraftFetch(internalOrigin) {
  if (fetchPatched) return;
  fetchPatched = true;
  const nativeFetch = globalThis.fetch;
  const origin = new URL(internalOrigin).origin;
  globalThis.fetch = function studioContextFetch(input, init) {
    const ctx = requestContext.getStore();
    const extra = ctx ? Object.entries(CONTEXT_HEADERS).filter(([k]) => ctx[k]).map(([k, h]) => [h, String(ctx[k])]) : [];
    if (!extra.length) return nativeFetch(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    let destination;
    try { destination = new URL(url); } catch { return nativeFetch(input, init); }
    // URL.origin, not a string prefix: rejects userinfo and lookalike hosts/ports.
    if (destination.origin !== origin || destination.username || destination.password) return nativeFetch(input, init);
    if (input instanceof Request) {
      const req = new Request(input, init);
      for (const [h, v] of extra) req.headers.set(h, v);
      return nativeFetch(req);
    }
    const headers = new Headers(init?.headers);
    for (const [h, v] of extra) headers.set(h, v);
    return nativeFetch(input, { ...init, headers });
  };
}

/** draftId من طلب صفحة: ?_draft= أو ترويسة x-studio-draft. */
export function draftIdFromRequest(req, url) {
  const raw = url?.searchParams?.get('_draft') || req.headers[DRAFT_HEADER];
  const id = Array.isArray(raw) ? raw[0] : raw;
  return id && DRAFT_ID_RE.test(id) ? id : null;
}

// ───────────────────────── المخطط (twilight.json) ─────────────────────────
// المخطط يُبنى بدالة المحرك الرسمية buildTwilightSchema نفسها (عبر load لإضافة twilight:schema)
// لضمان التطابق في تصنيف الحقول والقيم الافتراضية. vite-host يسجّل المُحمِّل.
let schemaLoader = null;
let schemaCache = { mtimeMs: -1, schema: null, raw: null };

export function setSchemaLoader(fn) {
  schemaLoader = fn;
  schemaCache = { mtimeMs: -1, schema: null, raw: null };
}

export async function refreshSchema() {
  let mtimeMs;
  try {
    mtimeMs = fs.statSync(TWILIGHT_JSON).mtimeMs;
  } catch {
    return schemaCache.schema; // الملف غائب (نادر) — نحتفظ بآخر مخطط صالح بدل رمي استثناء
  }
  if (schemaCache.schema && schemaCache.mtimeMs === mtimeMs) return schemaCache.schema;
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(TWILIGHT_JSON, 'utf8'));
  } catch (err) {
    // ملف مكسور أثناء التحرير: نُبقي آخر مخطط صالح وننبّه، فلا ينهار المحرر ولا الاستوديو.
    console.warn('[theme-state] تعذّر تحليل twilight.json:', err?.message || err);
    if (schemaCache.schema) return schemaCache.schema;
  }
  let schema = null;
  if (schemaLoader) {
    try {
      schema = await schemaLoader();
    } catch (err) {
      console.warn('[theme-state] تعذر بناء المخطط الرسمي:', err?.message || err);
    }
  }
  schemaCache = { mtimeMs, schema: schema || fallbackSchema(raw), raw };
  return schemaCache.schema;
}

/** نسخة متزامنة لطبقات الـ API (تُحدَّث عند الإقلاع وعند تغيّر twilight.json). */
export function getSchemaSync() {
  return schemaCache.schema || fallbackSchema(readTwilight());
}
export function getTwilightRaw() {
  return schemaCache.raw || readTwilight();
}
function readTwilight() {
  try {
    return JSON.parse(fs.readFileSync(TWILIGHT_JSON, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * احتياطي إن لم يتوفر المحمّل الرسمي (قبل جاهزية Vite، أو إن تعذّر بناء المخطط).
 * يقارب مخرجات buildTwilightSchema: نفس استخراج القيمة (items ← القيمة المختارة، والمنطقي بلا قيمة ← false)
 * ونفس تسطيح المسارات (home.*)، فيبقى سلوك الطبقات والمحرر ثابتًا في تلك النافذة القصيرة.
 */
const barePath = (p) => String(p || '').replace(/^home\./, '');
const firstValue = (v) => (Array.isArray(v) && v[0] && typeof v[0] === 'object' ? (v[0].value ?? v[0].key) : v);
const defaultOf = (f) => {
  const v = firstValue(f.value ?? f.default ?? f.selected ?? (f.type === 'boolean' ? false : undefined));
  return v;
};
function fallbackSchema(raw) {
  const settings = [];
  const settingsDefaults = {};
  for (const s of raw.settings || []) {
    if (!s?.id || s.type === 'static') continue;
    const v = defaultOf(s);
    if (v !== undefined) settingsDefaults[s.id] = v;
    settings.push({
      id: s.id,
      label: typeof s.label === 'string' ? s.label : (s.label?.ar || s.label?.en || s.id),
      kind: s.type === 'boolean' ? 'toggle' : s.type === 'items' ? 'select' : 'text',
      default: v,
      ...(s.conditions ? { conditions: s.conditions } : {}),
    });
  }
  const components = [];
  const componentDefaults = {};
  const blockDefaults = {};
  for (const c of raw.components || []) {
    const path = barePath(c.path);
    if (!path) continue;
    const fields = {};
    for (const f of c.fields || []) {
      if (!f?.id || f.type === 'static') continue;
      const v = defaultOf(f);
      if (v !== undefined) fields[f.id] = v;
    }
    components.push({ path, key: c.key || null, title: c.title?.ar || c.title?.en || c.title || path, fields: [] });
    componentDefaults[path] = fields;
    blockDefaults[path] = fields;
  }
  return { settings, components, settingsDefaults, componentDefaults, blockDefaults };
}

// ───────────────────────── الحالة المحفوظة ─────────────────────────
const EMPTY_STATE = Object.freeze({
  settings: {},
  color: {},
  font: null,
  customization: {},
  home: { enabled: false, layout: null },
  hooks: {},
  menus: { header: {}, footer: {} },
  store: {},
});

let savedRevision = 0;
let savedCache = null;

export function loadSaved() {
  if (savedCache) return savedCache;
  if (fs.existsSync(STATE_FILE)) {
    // Corruption is an error, not permission to silently revert to an older legacy state.
    const snapshot = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (snapshot.version !== 1 || !snapshot.state || !Number.isSafeInteger(snapshot.revision)) throw new Error('Invalid saved theme state');
    savedCache = normalizeState(snapshot.state);
    savedRevision = snapshot.revision;
    return savedCache;
  }
  const s = readJson(SETTINGS_FILE, {});
  const l = readJson(LAYOUT_FILE, {});
  const pl = readJson(PAGES_FILE, {});
  const so = readJson(STORE_FILE, {});
  savedCache = normalizeState({
    settings: s.settings,
    color: s.color,
    font: s.font,
    customization: s.customization,
    home: { enabled: l.enabled, layout: l.layout },
    hooks: pl.hooks,
    menus: so.menus,
    store: so.store,
  });
  savedRevision = Number(s.revision) || 0;
  return savedCache;
}

/** حفظ دائم (زر «حفظ» في المحرر). partial: أي جزء من الحالة؛ يُدمج فوق المحفوظ. */
export function saveState(partial, { draftId } = {}) {
  validateState(partial);
  const prev = loadSaved(); // نداء واحد (كان يُقرأ مرتين في نفس الكتابة)
  const next = normalizeState({ ...prev, ...partial, home: { ...prev.home, ...(partial.home || {}) } });
  const at = new Date().toISOString();
  const revision = savedRevision + 1;
  writeJson(STATE_FILE, { version: 1, revision, updated_at: at, state: next });
  savedRevision = revision;
  savedCache = next;
  // المسودة التي حُفظت تصبح مطابقة للمحفوظ: نُسقطها حتى لا تحجب تعديلات لاحقة من جلسات أخرى.
  if (draftId) drafts.delete(draftId);
  themeEvents.emit('change', { scope: 'saved', revision: savedRevision, draftId: draftId || null, at });
  return { ok: true, revision: savedRevision, savedAt: at, saved: next };
}

export function resetState({ settings = true, layout = true, store = false } = {}) {
  const cur = loadSaved();
  return saveState({
    ...(settings ? { settings: {}, color: {}, font: null, customization: {} } : {}),
    ...(layout ? { home: { enabled: false, layout: null }, hooks: {} } : { home: cur.home }),
    ...(store ? { menus: { header: {}, footer: {} }, store: {} } : {}),
  });
}

export function savedMeta() {
  loadSaved();
  return { revision: savedRevision };
}

// ───────────────────────── المسودات (جلسات المحرر) ─────────────────────────
// كل محرر مفتوح = جلسة draftId معزولة (كما في Twig): التعديلات الحية لا تُكتب على القرص
// ولا تراها تبويبات أخرى؛ revision يمنع وصول تحديث أقدم بعد أحدث.
const drafts = new Map();

function pruneDrafts() {
  const now = Date.now();
  for (const [id, d] of drafts) if (now - d.at > DRAFT_TTL_MS) drafts.delete(id);
}
// تنظيف دوري: المسودات المنتهية تبقى محجوزة في الذاكرة إن لم يصل تحديث بعدها (كان الحذف عند التحديث فقط).
setInterval(pruneDrafts, 5 * 60 * 1000).unref?.();

export function updateDraft({ draftId, revision, state }) {
  if (!DRAFT_ID_RE.test(draftId || '') || !Number.isSafeInteger(revision) || revision < 0) {
    throw httpError(400, 'Invalid draft session/revision');
  }
  validateState(state);
  pruneDrafts();
  const existing = drafts.get(draftId);
  if (existing && revision <= existing.revision) return { ok: true, stale: true, revision: existing.revision };
  if (!existing && drafts.size >= MAX_DRAFTS) throw httpError(429, 'Too many preview sessions; retry later');
  const base = loadSaved();
  const next = normalizeState({ ...base, ...state, home: { ...base.home, ...(state.home || {}) } });
  drafts.set(draftId, { state: next, revision, at: Date.now() });
  themeEvents.emit('change', { scope: 'draft', draftId, revision, at: new Date().toISOString() });
  return { ok: true, revision };
}

export function discardDraft(draftId) {
  const had = drafts.delete(draftId);
  if (had) themeEvents.emit('change', { scope: 'draft', draftId, revision: -1, at: new Date().toISOString() });
  return { ok: true, discarded: had };
}

export function draftInfo(draftId) {
  const d = draftId && drafts.get(draftId);
  return d ? { revision: d.revision, at: d.at } : null;
}

/** الحالة الفعالة لطلب: مسودته إن وُجدت وإلا المحفوظ. */
export function effectiveState(draftId) {
  if (draftId) {
    const d = drafts.get(draftId);
    if (d && Date.now() - d.at <= DRAFT_TTL_MS) {
      d.at = Date.now();
      return d.state;
    }
  }
  return loadSaved();
}

// ───────────────────────── التحقق والتطبيع ─────────────────────────
function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

const isPlain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

const HOOK_RE = /^[a-z][a-z0-9_.:-]{1,80}$/i;
const SCOPE_KEY_RE = /^(product_id|category_id|page_id):[a-zA-Z0-9_-]{1,40}$/;
const MENU_TYPES = ['header', 'footer'];
const LANGS = ['ar', 'en'];
function validateBlocks(layout, where, fail) {
  if (!Array.isArray(layout) || layout.length > 200) fail(where);
  for (const b of layout) {
    if (!isPlain(b) || typeof b.id !== 'string' || !b.id || typeof b.path !== 'string' || !b.path) fail(where + ' block');
    if (b.fields != null && !isPlain(b.fields)) fail(where + ' block.fields');
  }
}
function validateMenuItems(items, where, fail, depth) {
  if (!Array.isArray(items) || items.length > 200 || depth > 3) fail(where);
  for (const it of items) {
    if (!isPlain(it) || typeof (it.title ?? '') !== 'string' || typeof (it.url ?? '') !== 'string') fail(where + ' item');
    if (it.children != null) validateMenuItems(it.children, where + '.children', fail, depth + 1);
  }
}

export function validateState(body) {
  const fail = (why) => {
    throw httpError(400, `Invalid editor state${why ? `: ${why}` : ''}`);
  };
  if (!isPlain(body)) fail('not an object');
  let nodes = 0;
  const walk = (value, depth = 0) => {
    if (++nodes > 150000 || depth > 40) fail('too deep/large');
    if (!value || typeof value !== 'object') return;
    for (const [k, child] of Object.entries(value)) {
      if (k === '__proto__' || k === 'prototype' || k === 'constructor') fail('forbidden key');
      walk(child, depth + 1);
    }
  };
  walk(body);
  if (Buffer.byteLength(JSON.stringify(body)) > MAX_STATE_BYTES) throw httpError(413, 'Editor state exceeds 2 MB');
  for (const k of ['settings', 'color', 'customization']) if (body[k] != null && !isPlain(body[k])) fail(k);
  if (body.font != null && !isPlain(body.font)) fail('font');
  if (body.color) {
    for (const k of ['primary', 'text', 'reverse_primary', 'reverse_text']) {
      if (body.color[k] != null && body.color[k] !== '' && !HEX.test(String(body.color[k]))) fail(`color.${k}`);
    }
  }
  if (body.font?.url != null && !/^(https?:\/\/|\/)/.test(String(body.font.url))) fail('font.url');
  if (body.home != null) {
    if (!isPlain(body.home)) fail('home');
    const { layout } = body.home;
    if (layout != null) {
      if (!Array.isArray(layout) || layout.length > 200) fail('home.layout');
      for (const b of layout) {
        if (!isPlain(b) || typeof b.id !== 'string' || !b.id || typeof b.path !== 'string' || !b.path) fail('home.layout block');
        if (b.fields != null && !isPlain(b.fields)) fail('home.layout block.fields');
      }
    }
  }
  if (body.hooks != null) {
    if (!isPlain(body.hooks) || Object.keys(body.hooks).length > 40) fail('hooks');
    for (const [hook, v] of Object.entries(body.hooks)) {
      if (!HOOK_RE.test(hook) || !isPlain(v)) fail('hooks.' + hook);
      if (v.all != null) validateBlocks(v.all, `hooks.${hook}.all`, fail);
      if (v.entities != null) {
        if (!isPlain(v.entities) || Object.keys(v.entities).length > 200) fail(`hooks.${hook}.entities`);
        for (const [k, blocks] of Object.entries(v.entities)) {
          if (!SCOPE_KEY_RE.test(k)) fail(`hooks.${hook}.entities key`);
          validateBlocks(blocks, `hooks.${hook}.entities.${k}`, fail);
        }
      }
    }
  }
  if (body.menus != null) {
    if (!isPlain(body.menus)) fail('menus');
    for (const type of Object.keys(body.menus)) {
      if (!MENU_TYPES.includes(type) || !isPlain(body.menus[type])) fail('menus.' + type);
      for (const [lang, items] of Object.entries(body.menus[type])) {
        if (!LANGS.includes(lang)) fail(`menus.${type}.${lang}`);
        if (items != null) validateMenuItems(items, `menus.${type}.${lang}`, fail, 0);
      }
    }
  }
  if (body.store != null) {
    if (!isPlain(body.store)) fail('store');
    for (const k of ['name', 'description', 'logo', 'icon']) {
      if (body.store[k] != null && (typeof body.store[k] !== 'string' || body.store[k].length > 5000)) fail('store.' + k);
    }
    for (const k of ['social', 'contacts']) {
      const v = body.store[k];
      if (v == null) continue;
      if (!isPlain(v) || Object.values(v).some((x) => typeof x !== 'string' || x.length > 500)) fail('store.' + k);
    }
  }
}

const normBlocks = (layout) =>
  layout.map((b) => ({
    id: String(b.id),
    path: String(b.path).replace(/^home\./, ''),
    ...(b.visible === false ? { visible: false } : {}),
    fields: isPlain(b.fields) ? b.fields : {},
  }));
function normHooks(h) {
  const out = {};
  if (!isPlain(h)) return out;
  for (const [hook, v] of Object.entries(h)) {
    if (!isPlain(v)) continue;
    const entry = {};
    if (Array.isArray(v.all)) entry.all = normBlocks(v.all);
    if (isPlain(v.entities)) {
      const ents = {};
      for (const [k, blocks] of Object.entries(v.entities)) if (Array.isArray(blocks)) ents[k] = normBlocks(blocks);
      if (Object.keys(ents).length) entry.entities = ents;
    }
    if (Object.keys(entry).length) out[hook] = entry;
  }
  return out;
}
function normMenuItems(items) {
  return items.map((it, i) => ({
    id: it.id != null ? String(it.id) : `mi-${i}`,
    title: String(it.title ?? ''),
    url: String(it.url ?? ''),
    ...(it.target === '_blank' ? { target: '_blank' } : {}),
    ...(typeof it.image === 'string' && it.image ? { image: it.image } : {}),
    children: Array.isArray(it.children) ? normMenuItems(it.children) : [],
  }));
}
function normMenus(m) {
  const out = { header: {}, footer: {} };
  if (!isPlain(m)) return out;
  for (const type of MENU_TYPES) {
    if (!isPlain(m[type])) continue;
    for (const lang of LANGS) if (Array.isArray(m[type][lang])) out[type][lang] = normMenuItems(m[type][lang]);
  }
  return out;
}
function normStore(st) {
  const out = {};
  if (!isPlain(st)) return out;
  for (const k of ['name', 'description', 'logo', 'icon']) if (typeof st[k] === 'string') out[k] = st[k];
  for (const k of ['social', 'contacts']) {
    if (!isPlain(st[k])) continue;
    const o = {};
    for (const [kk, v] of Object.entries(st[k])) if (typeof v === 'string') o[kk] = v.trim();
    out[k] = o;
  }
  return out;
}

function normalizeState(s) {
  const home = isPlain(s.home) ? s.home : {};
  return {
    settings: isPlain(s.settings) ? s.settings : {},
    color: isPlain(s.color) ? pickColor(s.color) : {},
    font: isPlain(s.font) && s.font.name ? { ...s.font } : null,
    customization: isPlain(s.customization) ? pickCustomization(s.customization) : {},
    home: {
      enabled: home.enabled === true,
      layout: Array.isArray(home.layout) ? normBlocks(home.layout) : null,
    },
    hooks: normHooks(s.hooks),
    menus: normMenus(s.menus),
    store: normStore(s.store),
  };
}

function pickColor(c) {
  const out = {};
  for (const k of ['primary', 'text', 'reverse_primary', 'reverse_text']) if (c[k]) out[k] = String(c[k]).toLowerCase();
  if (typeof c.is_dark === 'boolean') out.is_dark = c.is_dark;
  return out;
}
function pickCustomization(c) {
  const out = {};
  if (typeof c.css === 'string' && c.css.trim()) out.css = c.css;
  if (typeof c.js === 'string' && c.js.trim()) out.js = c.js;
  return out;
}

export { EMPTY_STATE };
