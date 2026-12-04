import { localeCode } from '../client/locales.js';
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
import { DATA_DIR, THEME_ROOT, loadStudioConfig, writeJson } from './config.mjs';

export const STATE_FILE = path.join(DATA_DIR, 'theme-state.json');
export const SETTINGS_FILE = path.join(DATA_DIR, 'theme-settings.json');
export const LAYOUT_FILE = path.join(DATA_DIR, 'home-layout.json');
export const PAGES_FILE = path.join(DATA_DIR, 'page-layouts.json');
export const STORE_FILE = path.join(DATA_DIR, 'store-overrides.json');
const TWILIGHT_JSON = path.join(THEME_ROOT, 'twilight.json');

export const STORE_HEADER = 'x-studio-store';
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
 *  storeId → x-studio-store (captured store context)
 *  draftId → x-studio-draft (مسودة المحرر) · simId → x-studio-sim (هوية زائر المحاكاة)
 *  syncToken → x-studio-sync (جلسة مزامنة حية: تسجيل الردود من المتجر الحقيقي)
 */
export const CONTEXT_HEADERS = { storeId: STORE_HEADER, draftId: DRAFT_HEADER, simId: 'x-studio-sim', syncToken: 'x-studio-sync' };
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
let strictSchemaLoader = false;
let schemaCache = { mtimeMs: -1, schema: null, raw: null };

export function setSchemaLoader(fn, { strict = false } = {}) {
  schemaLoader = fn;
  strictSchemaLoader = strict;
  schemaCache = { mtimeMs: -1, schema: null, raw: null };
}

export async function refreshSchema() {
  let mtimeMs;
  try {
    mtimeMs = fs.statSync(TWILIGHT_JSON).mtimeMs;
  } catch {
    if (strictSchemaLoader) throw Object.assign(new Error('Missing twilight.json; rebuild Studio production'), { statusCode: 503 });
    return schemaCache.schema; // الملف غائب (نادر) — نحتفظ بآخر مخطط صالح بدل رمي استثناء
  }
  if (schemaCache.schema && schemaCache.mtimeMs === mtimeMs) return schemaCache.schema;
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(TWILIGHT_JSON, 'utf8'));
  } catch (err) {
    // ملف مكسور أثناء التحرير: نُبقي آخر مخطط صالح وننبّه، فلا ينهار المحرر ولا الاستوديو.
    if (strictSchemaLoader) throw Object.assign(err, { statusCode: 503 });
    console.warn('[theme-state] تعذّر تحليل twilight.json:', err?.message || err);
    if (schemaCache.schema) return schemaCache.schema;
  }
  let schema = null;
  if (schemaLoader) {
    try {
      schema = await schemaLoader();
    } catch (err) {
      if (strictSchemaLoader) throw err;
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

// Each project already has its own DATA_DIR; all user overrides are store-specific.
// Schema/source defaults remain shared project code, never copied between stores implicitly.
export const MIGRATION_FILE = path.join(DATA_DIR, 'state-migration.json');
const BOOT_STORE_ID = loadStudioConfig().storeId;
const snapshots = new Map();
const MAX_SAVED_STORES = 32;
let migration = null;

export function stateStoreId(value) {
  const id = String(value ?? requestContext.getStore()?.storeId ?? loadStudioConfig().storeId);
  if (!/^\d{1,20}$/.test(id)) throw httpError(400, 'Invalid editor store ID');
  return id;
}
export function stateFileForStore(storeId) {
  return path.join(DATA_DIR, 'stores', stateStoreId(storeId), 'theme-state.json');
}
function readStrict(file, fallback = {}) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
}
function legacySnapshot() {
  if (fs.existsSync(STATE_FILE)) {
    const old = readStrict(STATE_FILE);
    if (old.version !== 1 || !isPlain(old.state) || !Number.isSafeInteger(old.revision) || old.revision < 0)
      throw new Error('Invalid legacy theme state; original file retained');
    return { state: normalizeState(old.state), revision: old.revision };
  }
  if (![SETTINGS_FILE, LAYOUT_FILE, PAGES_FILE, STORE_FILE].some((file) => fs.existsSync(file))) return null;
  const s = readStrict(SETTINGS_FILE), l = readStrict(LAYOUT_FILE), p = readStrict(PAGES_FILE), st = readStrict(STORE_FILE);
  const revision = Number(s.revision) || 0;
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('Invalid legacy state revision');
  return { revision, state: normalizeState({ settings: s.settings, color: s.color,
    font: s.font, customization: s.customization, home: { enabled: l.enabled, layout: l.layout },
    hooks: p.hooks, menus: st.menus, store: st.store }) };
}
function migrationPlan() {
  if (migration) return migration;
  if (fs.existsSync(MIGRATION_FILE)) {
    const plan = readStrict(MIGRATION_FILE);
    if (plan.version !== 1 || (plan.snapshot
      ? typeof plan.owner_store_id !== 'string' || !/^\d{1,20}$/.test(plan.owner_store_id)
        || !isPlain(plan.snapshot.state) || !Number.isSafeInteger(plan.snapshot.revision) || plan.snapshot.revision < 0
      : plan.owner_store_id !== null))
      throw new Error('Invalid state migration record; refusing legacy fallback');
    return (migration = plan);
  }
  const snapshot = BOOT_STORE_ID ? legacySnapshot() : null;
  return (migration = { version: 1, owner_store_id: snapshot ? BOOT_STORE_ID : null,
    created_at: new Date().toISOString(), snapshot });
}
/** Explicit startup/save initialization. Pure reads do not mutate files (including test imports).
 * Claim + recovery snapshot is atomic and written BEFORE the store file: interruption cannot
 * cause the legacy data to be assigned to another store on the next boot. Originals stay untouched.
 */
export function initializeStoreState() {
  if (!loadStudioConfig().storeId) return { owner_store_id: null };
  const plan = migrationPlan();
  if (!fs.existsSync(MIGRATION_FILE)) writeJson(MIGRATION_FILE, plan);
  if (plan.snapshot && !fs.existsSync(stateFileForStore(plan.owner_store_id))) {
    writeJson(stateFileForStore(plan.owner_store_id), { version: 2, store_id: plan.owner_store_id,
      revision: plan.snapshot.revision, updated_at: plan.created_at, state: plan.snapshot.state });
  }
  return { owner_store_id: plan.owner_store_id };
}
function cacheSnapshot(id, snapshot) {
  snapshots.delete(id); snapshots.set(id, snapshot);
  while (snapshots.size > MAX_SAVED_STORES) snapshots.delete(snapshots.keys().next().value);
  return snapshot;
}
function loadSnapshot(storeId) {
  const id = stateStoreId(storeId);
  if (snapshots.has(id)) { const value = snapshots.get(id); cacheSnapshot(id, value); return value; }
  const file = stateFileForStore(id);
  if (fs.existsSync(file)) {
    const snapshot = readStrict(file);
    if (snapshot.version !== 2 || snapshot.store_id !== id || !isPlain(snapshot.state)
      || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0)
      throw new Error('Invalid scoped theme state; refusing silent reset');
    return cacheSnapshot(id, { revision: snapshot.revision, state: normalizeState(snapshot.state) });
  }
  const plan = migrationPlan();
  const legacy = plan.owner_store_id === id ? plan.snapshot : null;
  return cacheSnapshot(id, { revision: legacy?.revision || 0, state: normalizeState(legacy?.state || EMPTY_STATE) });
}
export function loadSaved(storeId) { return loadSnapshot(storeId).state; }

export function saveState(partial, { draftId, storeId, expectedRevision } = {}) {
  const id = stateStoreId(storeId);
  validateState(partial);
  initializeStoreState();
  const prev = loadSnapshot(id);
  // Synchronous compare + atomic replacement: no await between check and commit.
  if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0))
    throw Object.assign(httpError(400, 'Invalid expectedRevision'), { code: 'STUDIO_SAVE_REVISION_REQUIRED' });
  if (expectedRevision !== undefined && expectedRevision !== prev.revision)
    throw Object.assign(httpError(409, 'تعارض حفظ: توجد نسخة محفوظة أحدث؛ قارن النسخ أو ألغ المسودة لتحميل الأحدث'), { code: 'STUDIO_SAVE_CONFLICT' });
  const next = normalizeState({ ...prev.state, ...partial, home: { ...prev.state.home, ...(partial.home || {}) } });
  const at = new Date().toISOString(), revision = prev.revision + 1;
  writeJson(stateFileForStore(id), { version: 2, store_id: id, revision, updated_at: at, state: next });
  cacheSnapshot(id, { revision, state: next }); // Commit memory only AFTER atomic disk replacement.
  if (draftId) drafts.delete(draftKey(id, draftId));
  themeEvents.emit('change', { scope: 'saved', store_id: id, revision, draftId: draftId || null, at });
  return { ok: true, store_id: id, revision, savedAt: at, saved: next };
}
export function resetState({ settings = true, layout = true, store = false, storeId } = {}) {
  const id = stateStoreId(storeId), cur = loadSaved(id);
  return saveState({
    ...(settings ? { settings: {}, color: {}, font: null, customization: {} } : {}),
    ...(layout ? { home: { enabled: false, layout: null }, hooks: {} } : { home: cur.home }),
    ...(store ? { menus: { header: {}, footer: {} }, store: {} } : {}),
  }, { storeId: id });
}
export function savedMeta(storeId) {
  const id = stateStoreId(storeId);
  return { store_id: id, revision: loadSnapshot(id).revision };
}

// In-memory drafts are keyed by store AND session. The same ID in another store cannot
// read/update/discard an existing draft. TTL and global memory/session limits remain in force.
const drafts = new Map();
const draftKey = (storeId, draftId) => `${storeId}:${draftId}`;
function pruneDrafts() {
  const now = Date.now();
  for (const [key, draft] of drafts) if (now - draft.at > DRAFT_TTL_MS) drafts.delete(key);
}
setInterval(pruneDrafts, 5 * 60 * 1000).unref?.();

export function updateDraft({ draftId, revision, baseRevision, state, storeId }) {
  const id = stateStoreId(storeId), key = draftKey(id, draftId);
  if (!DRAFT_ID_RE.test(draftId || '') || !Number.isSafeInteger(revision) || revision < 0)
    throw httpError(400, 'Invalid draft session/revision');
  if (baseRevision !== undefined && baseRevision !== null && (!Number.isSafeInteger(baseRevision) || baseRevision < 0))
    throw httpError(400, 'Invalid draft baseRevision');
  validateState(state); pruneDrafts();
  const existing = drafts.get(key);
  if (existing && revision <= existing.revision) return { ok: true, stale: true, store_id: id, revision: existing.revision };
  if (!existing && drafts.size >= MAX_DRAFTS) throw httpError(429, 'Too many preview sessions; retry later');
  const base = loadSaved(id);
  const next = normalizeState({ ...base, ...state, home: { ...base.home, ...(state.home || {}) } });
  drafts.set(key, { state: next, revision, baseRevision: baseRevision !== undefined ? baseRevision : existing?.baseRevision ?? savedMeta(id).revision, at: Date.now() });
  themeEvents.emit('change', { scope: 'draft', store_id: id, draftId, revision, at: new Date().toISOString() });
  return { ok: true, store_id: id, revision };
}
export function discardDraft(draftId, storeId) {
  const id = stateStoreId(storeId), had = drafts.delete(draftKey(id, draftId));
  if (had) themeEvents.emit('change', { scope: 'draft', store_id: id, draftId, revision: -1, at: new Date().toISOString() });
  return { ok: true, store_id: id, discarded: had };
}
export function draftInfo(draftId, storeId) {
  const id = stateStoreId(storeId), d = draftId && drafts.get(draftKey(id, draftId));
  return d && Date.now() - d.at <= DRAFT_TTL_MS ? { revision: d.revision, baseRevision: d.baseRevision, at: d.at, store_id: id } : null;
}
export function effectiveState(draftId, storeId) {
  const id = stateStoreId(storeId), d = draftId && drafts.get(draftKey(id, draftId));
  if (d && Date.now() - d.at <= DRAFT_TTL_MS) { d.at = Date.now(); return d.state; }
  return loadSaved(id);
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
        if (!localeCode(lang) || localeCode(lang) !== lang) fail(`menus.${type}.${lang}`);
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
    for (const lang of Object.keys(m[type])) if (localeCode(lang) === lang && Array.isArray(m[type][lang])) out[type][lang] = normMenuItems(m[type][lang]);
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
