import { withLocale } from '/__studio/client/locales.js';
import { localizeStorefrontLink } from '/__studio/client/storefront-url.js';
// النواة المشتركة لمحرر الاستوديو (React) — الحالة، المسودة، التراجع/الإعادة، الحفظ، والتخاطب مع الإطار.
//
// نموذج الحالة (يطابق theme-state.mjs على الخادم):
//   ED.state = { settings, color{primary,text,reverse_*,is_dark}, font{name,url,family_name},
//                customization{css,js}, home{enabled, layout|null}, hooks{}, menus{header,footer}, store{} }
// كل تعديل يمرّ عبر commit(): لقطة تراجع → تعديل نسخة العمل → دفع المسودة POST /api-editor/preview-state
// (الإطار يتحدّث في مكانه عبر حدث theme-change: لا إعادة تحميل) → إعادة رسم اللوحات المعنية.

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];
export const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const clone = (v) => (v === undefined ? undefined : structuredClone(v));
export const isPlain = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
export const stripHtml = (s) => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
export const debounce = (fn, ms = 250) => {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
};
export const scalar = (v) => {
  const first = Array.isArray(v) ? v[0] : v;
  return first && typeof first === 'object' ? (first.value ?? first.key ?? first.id) : first;
};
/** شروط twilight.json (`conditions: [{id, operation, value}]`) — كما يقيّمها محرر سلة. */
export function conditionsMet(field, valueOf) {
  return (field.conditions ?? []).every(({ id, operation, value }) => {
    const equal = String(scalar(valueOf(id))) === String(scalar(value));
    if (operation === '=' || operation === '==') return equal;
    if (operation === '!=') return !equal;
    return true;
  });
}
export function randomId(prefix, bytes = 12) {
  const v = crypto.getRandomValues(new Uint8Array(bytes));
  return prefix + Array.from(v, (b) => b.toString(16).padStart(2, '0')).join('');
}
/** نص من قيمة قد تكون {ar,en} — بلغة المعاينة أولًا. */
export const tr = (v, lang = ED.lang) => (isPlain(v) ? v[lang] ?? v.ar ?? v.en ?? Object.values(v)[0] ?? '' : v ?? '');

/** منشئ عناصر صغير: h('div', {class, onclick, style:{…}}, ...children) */
// ───────── تسمية أدوات التحكم برمجيًا (WCAG 1.3.1 / 4.1.2) ─────────
// صفوف الإعداد تعرض عنوانًا مرئيًا (.setting-row__label) بجوار الأداة. نحوّل نصّه إلى <label for> أصلي للأداة
// الأولى غير المسمّاة (اسم متاح + النقر على العنوان يركّز الأداة)، وبقية الأدوات في الصف تُربط به بـ aria-labelledby،
// والتلميح وصفًا (aria-describedby). لا يمسّ أداة لها اسم مسبقًا (label/aria-label/aria-labelledby).
let rowUid = 0;
const CONTROLS = 'input:not([type=hidden]):not([type=file]), select, textarea';
export function labelRow(row) {
  const label = row?.querySelector(':scope > .setting-row__label');
  if (!label) return row;
  const ctrls = [...row.querySelectorAll(CONTROLS)].filter((c) => c.closest('.setting-row') === row
    && !c.hasAttribute('aria-label') && !c.hasAttribute('aria-labelledby') && !c.labels?.length);
  if (!ctrls.length) return row;
  const idOf = (el, p) => (el.id ||= `${p}-${++rowUid}`);
  // النص المباشر للعنوان فقط (دون * المطلوب وزر الاسترجاع والتلميح الصغير)
  const words = [];
  while (label.firstChild?.nodeType === Node.TEXT_NODE) words.push(label.firstChild), label.firstChild.remove();
  let lid;
  if (words.some((t) => t.textContent.trim())) {
    const text = h('label', { class: 'setting-row__text', for: idOf(ctrls[0], 'ctl') }, ...words);
    label.prepend(text);
    lid = idOf(text, 'lbl');
    ctrls.shift(); // الأولى مسمّاة الآن بـ <label for>
  } else {
    label.prepend(...words);
    lid = idOf(label, 'lbl');
  }
  const hint = label.querySelector(':scope > small') || row.querySelector(':scope > .field-hint');
  const hid = hint ? idOf(hint, 'hint') : null;
  for (const c of row.querySelectorAll(CONTROLS)) {
    if (c.closest('.setting-row') !== row) continue;
    if (ctrls.includes(c)) c.setAttribute('aria-labelledby', lid);
    if (hid && (ctrls.includes(c) || c.labels?.[0]?.id === lid) && !c.hasAttribute('aria-describedby')) c.setAttribute('aria-describedby', hid);
  }
  return row;
}

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && isPlain(v)) Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el[k] = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  // أيقونات الخط زخرفية: محرف PUA في ::before يدخل في الاسم المتاح للزر (Chrome) ⇐ نخفيها عن قارئ الشاشة افتراضيًا
  if (tag === 'i' && !el.hasAttribute('aria-hidden')) el.setAttribute('aria-hidden', 'true');
  return el;
}

export async function api(path, { method = 'GET', body, raw, headers = {} } = {}) {
  if (ED.storeId && (/^\/api-editor\/(state|preview-state|discard|save|reset|export|import|upload|uploads|gallery|store-blocks)(?:[/?]|$)/.test(path) || /^\/api-studio\/sim(?:[/?]|$)/.test(path)))
    headers = { 'x-studio-store': ED.storeId, ...headers };
  const res = await fetch(path, {
    method,
    headers: raw ? headers : body !== undefined ? { 'content-type': 'application/json', ...headers } : headers,
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || json.message || `HTTP ${res.status}`), { status: res.status, code: json.code });
  return json;
}

/** رسالة عابرة. action = { label, run } يضيف زرًا (مثل «تراجع») ويمدّد مدة الظهور. */
export function toast(msg, type = '', { action } = {}) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast is-visible' + (type ? ' toast--' + type : '') + (action ? ' has-action' : '');
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast__action';
    b.textContent = action.label;
    b.onclick = () => { el.classList.remove('is-visible'); action.run(); };
    el.append(b);
  }
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('is-visible'), action ? 5200 : type === 'error' ? 4200 : 2600);
}

// ───────────────────────── الحالة العامة ─────────────────────────
export const DRAFT_KEY = 'studio:draft';
export const MSG = 'studio:editor';

export const ED = {
  schema: null,        // /api-editor/schema → schema
  theme: null,         // بيانات twilight.json العليا (name/features/…)
  settingsRaw: [],
  componentsRaw: [],
  storeTheme: { settings: {}, color: {}, font: null },
  languages: [],
  storeInfo: null,     // /api-editor/store-info (الأصل قبل طبقة الاستوديو)
  storeMenus: {},      // lang → {header, footer} (الأصل من سلة)
  storeBlocks: {},     // مفتاح النطاق → كتل المتجر (component/list) للرئيسية/المواضع
  pages: [],           // /api-editor/pages → مجموعات الصفحات
  saved: null,
  savedJson: '',
  savedRevision: null, // Revision on which this working copy is based; SSE never rebases dirty edits.
  conflict: null,
  state: null,
  lastSentJson: '',
  draftId: null,
  storeId: null, // Immutable state context until restoreStoreSession adopts a different store.
  revision: 0,
  sending: false,
  error: null,
  previewError: null, // Rendering failures are separate from rejected writes.
  lang: 'ar',
  path: '/ar',
  page: 'home',
  entityId: null,      // معرّف العنصر المعاين (منتج/تصنيف/صفحة) من مسار الإطار
  history: [],
  future: [],
  status: null,        // /api-studio/status
  hot: { count: 0, last: null, files: [] },
  previewDark: false,
};

/** مسجّل إعادة الرسم: كل وحدة تسجّل رسّامها؛ commit يستدعي ما يلزم. */
export const renderers = {};
export function rerender(...names) {
  const list = names.length && !names.includes('all') ? names : Object.keys(renderers);
  for (const n of list) {
    try { renderers[n]?.(); } catch (err) { console.error('[editor] render', n, err); }
  }
}

export const isDirty = () => JSON.stringify(ED.state) !== ED.savedJson;

// A per-tab, per-store draft identity; never reuse the legacy global key for every store.
export function storeDraftId(storeId) {
  const key = `${DRAFT_KEY}:${storeId}`;
  let id;
  try {
    id = sessionStorage.getItem(key);
    if (!id) {
      const legacy = sessionStorage.getItem(DRAFT_KEY);
      if (/^[a-zA-Z0-9_-]{16,80}$/.test(legacy || '')) id = legacy;
      sessionStorage.removeItem(DRAFT_KEY); // one-time migration to the first explicitly loaded store
    }
  } catch {}
  if (!/^[a-zA-Z0-9_-]{16,80}$/.test(id || '')) id = randomId('ed_');
  try { sessionStorage.setItem(key, id); } catch {}
  return id;
}
export function rememberStoreSession() {
  if (!ED.storeId || !ED.state || !ED.saved) return;
  try {
    const key = `studio:recovery:${ED.storeId}`;
    if (isDirty() || JSON.stringify(ED.state) !== ED.lastSentJson) sessionStorage.setItem(key, JSON.stringify({ store_id: ED.storeId, draftId: ED.draftId, state: ED.state, savedRevision: ED.savedRevision }));
    else sessionStorage.removeItem(key);
  } catch { /* Server drafts remain available if browser storage quota/privacy policy forbids recovery. */ }
}
function adoptStoreSession(storeId, draftId, response) {
  if (String(response.store_id) !== String(storeId)) throw new Error('Editor store identity mismatch');
  ED.storeId = String(storeId); ED.draftId = draftId;
  ED.saved = clone(response.saved); ED.savedJson = JSON.stringify(response.saved);
  ED.state = clone(response.effective); ED.lastSentJson = JSON.stringify(response.effective);
  ED.revision = response.draft?.revision || 0;
  ED.savedRevision = response.draft ? (Number.isSafeInteger(response.draft.baseRevision) ? response.draft.baseRevision : null) : response.revision;
  ED.conflict = null;
  try {
    const recovery = JSON.parse(sessionStorage.getItem(`studio:recovery:${storeId}`) || 'null');
    if (recovery?.store_id === ED.storeId && recovery.draftId === draftId && isPlain(recovery.state)) {
      ED.state = recovery.state;
      // Legacy recovery has no provable base. Never silently overwrite newer saved data.
      ED.savedRevision = Number.isSafeInteger(recovery.savedRevision) ? recovery.savedRevision : null;
    }
  } catch {}
  ED.history = []; ED.future = []; lastSnap = { key: null, at: 0 }; paintUndo();
  ED.error = null; ED.previewError = null; updateStatus(); rememberStoreSession();
  if (JSON.stringify(ED.state) !== ED.lastSentJson) schedulePush();
}
export async function restoreStoreSession(storeId) {
  clearTimeout(pushTimer);
  await mutationQueue; // Old requests settle before a new store can supply state to the editor.
  const draftId = storeDraftId(storeId);
  const response = await api(`/api-editor/state?draft=${encodeURIComponent(draftId)}`, { headers: { 'x-studio-store': String(storeId) } });
  adoptStoreSession(String(storeId), draftId, response);
  return response;
}

// Never let a delayed SSE read roll back a newer revision or rebase a dirty draft.
export function adoptExternalSaved(response) {
  if (response.store_id !== ED.storeId || !Number.isSafeInteger(response.revision)
    || (ED.savedRevision !== null && response.revision <= ED.savedRevision)) return false;
  if (isDirty() || saveTask) {
    ED.conflict = { revision: response.revision, saved: response.saved };
    return false;
  }
  ED.saved = clone(response.saved); ED.savedJson = JSON.stringify(response.saved);
  ED.savedRevision = response.revision; ED.conflict = null;
  ED.state = clone(response.saved); ED.lastSentJson = ED.savedJson;
  return true;
}

// ───────────────────────── التراجع/الإعادة ─────────────────────────
// لقطة لكل تعديل، مع دمج الكتابة المتتابعة في الحقل نفسه (مفتاح + أقل من 900ms) في خطوة واحدة.
let lastSnap = { key: null, at: 0 };
export function snapshot(key = null) {
  const now = Date.now();
  if (key && key === lastSnap.key && now - lastSnap.at < 900) { lastSnap.at = now; return; }
  ED.history.push(JSON.stringify(ED.state));
  if (ED.history.length > 80) ED.history.shift();
  ED.future = [];
  lastSnap = { key, at: now };
  paintUndo();
}
function paintUndo() {
  $('#btn-undo')?.toggleAttribute('disabled', !ED.history.length);
  $('#btn-redo')?.toggleAttribute('disabled', !ED.future.length);
}
export function undo() {
  if (!ED.history.length) return toast('لا يوجد ما يمكن التراجع عنه');
  ED.future.push(JSON.stringify(ED.state));
  ED.state = JSON.parse(ED.history.pop());
  lastSnap = { key: null, at: 0 };
  afterChange(['all']);
  paintUndo();
  toast('تم التراجع');
}
export function redo() {
  if (!ED.future.length) return toast('لا يوجد ما يمكن إعادته');
  ED.history.push(JSON.stringify(ED.state));
  ED.state = JSON.parse(ED.future.pop());
  lastSnap = { key: null, at: 0 };
  afterChange(['all']);
  paintUndo();
  toast('تمت الإعادة');
}

/**
 * تعديل الحالة. mutator يعدّل ED.state مباشرة.
 * @param {object} o  render: أسماء اللوحات لإعادة رسمها · key: مفتاح دمج لقطات الكتابة · history:false بلا لقطة
 */
export function commit(mutator, { render = [], key = null, history = true } = {}) {
  if (history) snapshot(key);
  mutator(ED.state);
  afterChange(render);
}
let editGeneration = 0;
function afterChange(render) {
  editGeneration++;
  rememberStoreSession();
  ED.error = null;
  updateStatus();
  schedulePush();
  if (render?.length) rerender(...render);
}

export function updateStatus(text) {
  const dirty = isDirty();
  const error = ED.error || ED.previewError;
  const saved = $('#status-saved');
  if (saved) {
    saved.textContent = error ? `خطأ: ${error}` : ED.sending ? 'تحديث المعاينة…' : dirty ? '— غير محفوظ' : 'محفوظ';
    saved.classList.toggle('text-ed-danger', !!error);
    saved.classList.toggle('text-ed-warn', !error && dirty);
  }
  const btn = $('#btn-save');
  if (btn) btn.classList.toggle('is-dirty', dirty);
  if (text) $('#status-message').textContent = text;
}

let pushTimer = null;
export function schedulePush(delay = 160) {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(push, delay);
}
// Serialize server mutations: an older preview must never land after save/discard.
let mutationQueue = Promise.resolve();
let pushTask = null;
let saveTask = null;
function enqueueMutation(action) {
  const task = mutationQueue.then(action);
  mutationQueue = task.catch(() => {});
  return task;
}
export function push() {
  if (pushTask) return pushTask;
  pushTask = enqueueMutation(async () => {
    ED.sending = true;
    updateStatus();
    try {
      // Drain edits arriving while a request (or its debounce timer) is in flight.
      // One serialized writer; stop on error instead of retrying indefinitely.
      while (JSON.stringify(ED.state) !== ED.lastSentJson) {
        const json = JSON.stringify(ED.state);
        const identity = previewIdentity();
        ED.revision += 1;
        const r = await api('/api-editor/preview-state', { method: 'POST', body: { draftId: ED.draftId, revision: ED.revision, baseRevision: ED.savedRevision, state: JSON.parse(json) } });
        if (r.stale) { ED.revision = r.revision; continue; }
        ED.lastSentJson = json;
        ED.error = null;
        rememberStoreSession();
        notifyPreview(identity);
      }
      ED.error = null;
    } catch (err) {
      ED.error = err.message;
      toast('تعذر تحديث المعاينة: ' + err.message, 'error');
    } finally {
      ED.sending = false;
      updateStatus();
    }
  }).finally(() => { pushTask = null; });
  return pushTask;
}
/** Wait for both an existing request and edits made while it was running. */
export async function flush() {
  clearTimeout(pushTimer);
  do {
    await push();
    if (ED.error) throw new Error(ED.error);
  } while (JSON.stringify(ED.state) !== ED.lastSentJson);
  clearTimeout(pushTimer);
}

export function save() {
  if (saveTask) return saveTask;
  clearTimeout(pushTimer);
  saveTask = enqueueMutation(async () => {
    if (!isDirty()) { toast('لا تعديلات غير محفوظة'); return; }
    const sentJson = JSON.stringify(ED.state);
    const identity = previewIdentity();
    const btn = $('#btn-save');
    btn?.classList.add('is-busy');
    updateStatus('جارٍ الحفظ…');
    try {
      const r = await api('/api-editor/save', { method: 'POST', body: { state: JSON.parse(sentJson), draftId: ED.draftId, expectedRevision: ED.savedRevision } });
      ED.saved = clone(r.saved ?? JSON.parse(sentJson));
      // Do not erase or mark as saved edits typed after the request started.
      if (JSON.stringify(ED.state) === sentJson) ED.state = clone(ED.saved);
      ED.savedJson = JSON.stringify(ED.saved);
      ED.savedRevision = r.revision;
      ED.conflict = null;
      ED.lastSentJson = ED.savedJson;
      ED.error = null;
      rememberStoreSession();
      notifyPreview(identity);
      toast('تم حفظ التعديلات ✓ — engine/data', 'success');
      updateStatus(isDirty() ? 'حُفظت النسخة المرسلة؛ توجد تعديلات أحدث' : 'تم الحفظ');
      if (isDirty()) schedulePush();
      rerender('stats');
    } catch (err) {
      ED.error = err.message;
      rememberStoreSession();
      toast('فشل الحفظ: ' + err.message, 'error', err.code === 'STUDIO_SAVE_CONFLICT' || err.code === 'STUDIO_SAVE_REVISION_REQUIRED'
        ? { action: { label: 'مقارنة النسخ', run: () => void import('./save-conflict.js').then((m) => m.reviewSaveConflict()) } } : {});
      updateStatus();
    } finally {
      btn?.classList.remove('is-busy');
    }
  }).finally(() => { saveTask = null; });
  return saveTask;
}

export function discard() {
  clearTimeout(pushTimer);
  const generation = editGeneration;
  return enqueueMutation(async () => {
    const identity = previewIdentity();
    try {
      const r = await api('/api-editor/discard', { method: 'POST', body: { draftId: ED.draftId } });
      const saved = r.saved ?? ED.saved;
      ED.lastSentJson = JSON.stringify(saved); // The server draft was deleted.
      if (generation === editGeneration) {
        ED.saved = clone(saved); ED.savedJson = JSON.stringify(saved);
        ED.savedRevision = r.revision ?? ED.savedRevision; ED.conflict = null;
        ED.state = clone(saved);
        ED.history = []; ED.future = []; paintUndo();
      } else {
        // Keep the entire working copy and its undo history: never guess a merge.
        toast('وصلت تعديلات أحدث أثناء الإلغاء؛ بقيت نسخة العمل وسيُعاد تحديث المعاينة', 'warn');
      }
      ED.error = null;
      notifyPreview(identity);
      afterChange(['all']);
    } catch (err) {
      ED.error = err.message;
      updateStatus();
      toast('تعذر إلغاء التعديلات: ' + err.message, 'error');
    }
  });
}

// ───────────────────────── الإطار ─────────────────────────
export const frame = () => $('#preview-frame');
export function withDraft(path) {
  const u = new URL(path, location.origin);
  u.searchParams.set('_draft', ED.draftId);
  if (ED.storeId) u.searchParams.set('_store', ED.storeId);
  return u.pathname + u.search + u.hash;
}
export function loadFrame(path) {
  ED.previewError = null;
  ED.path = path;
  $('#frame-loading').hidden = false;
  frame().src = withDraft(path);
}
const previewIdentity = () => ({ store_id: ED.storeId, draftId: ED.draftId });
// Only an acknowledged write may request a repaint. Never retag a late response
// for a newly selected store or draft. The iframe fetches state; no state is broadcast.
function notifyPreview(identity) {
  if (identity.store_id !== ED.storeId || identity.draftId !== ED.draftId) return;
  postToFrame({ kind: 'refresh', ...identity });
}
export function postToFrame(message) {
  frame()?.contentWindow?.postMessage({ type: MSG, message }, location.origin);
}
/** مسار محلي من رابط سلة/المتجر: يحذف الأصل وبادئة dev-xxxx ويطبّق لغة المعاينة. */
export function localPath(url) {
  if (!url) return null;
  const value = localizeStorefrontLink(String(url), ED.storeInfo?.identity);
  return withLocale(value, ED.lang, location.origin);
}

/** طلب مباشر لواجهة المتجر المحلية (كما يطلبها المحرك: شكل React). */
export async function storeGet(apiPath, { rawLayer = false, storeId = ED.storeId, lang = ED.lang, catalog = false, signal } = {}) {
  // ترويسات المحرك نفسها (شكل React المسطّح) — فيشارك المحرر كاش الـ Store API مع المعاينة.
  const headers = { lang, 'accept-language': lang, ...(storeId ? { 'x-studio-store': storeId } : {}), 's-theme-type': 'react', 's-source': 'twilight', 's-app-os': 'browser', accept: 'application/json' };
  if (rawLayer) headers['x-studio-raw'] = '1';
  if (catalog) headers['x-studio-catalog'] = '1';
  if (storeId !== ED.storeId || lang !== ED.lang) throw new Error('تغيّر سياق المتجر أو اللغة أثناء تحميل الكتالوج');
  const r = await fetch(`/store/v1/${apiPath.replace(/^\//, '')}`, { headers, signal: signal || (catalog ? AbortSignal.timeout(30000) : undefined) });
  if (storeId !== ED.storeId || lang !== ED.lang) throw new Error('تغيّر سياق المتجر أو اللغة أثناء تحميل الكتالوج');
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

paintUndo();
