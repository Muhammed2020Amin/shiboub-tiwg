import { collectCatalogPages, catalogRows } from '/__studio/client/catalog-pages.js';
import { localeDirection, routeLocale } from '/__studio/client/locales.js';
// أدوات تحكم الحقول — نفس عناصر ومظهر محرر shiboub-twig (img-card، color-wrap، ed-switch، repeater،
// catalog-field، ml-wrap…) لكن مدفوعة بمخطط المحرك الرسمي (/api-editor/schema: kind) لا بصيغ Twig.
//
// renderFields(fields, obj, onPatch, ctx):
//   obj      الكائن الحالي (إعدادات الثيم / حقول العنصر / صف مجموعة)
//   onPatch  (patch, {rerender}) — patch يحوي مفتاحًا أو أكثر (حقل الرابط يكتب id و id__type معًا)
//   ctx      { compPath, parent, overridden(id), revert(id), multilang(id) }
import { $, $$, h, esc, ED, api, toast, isPlain, stripHtml, conditionsMet, debounce, tr, storeGet, clone, undo, labelRow } from './core.js';
import { makeSortable, moveItem } from './sortable.js';
import { sidebar, sidebarPage, setCatalogCloser } from './sidebar.js';

export const lbl = (f) => stripHtml(tr(f?.label, 'ar')) || f?.id || '';
const hintOf = (f) => stripHtml(tr(f?.description ?? f?.hint, 'ar'));
const looksColor = (v) => /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(v || '').trim());
const fullHex = (v) => (String(v).length === 4 ? '#' + [...String(v).slice(1)].map((c) => c + c).join('') : String(v));
const kbFmt = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' م.ب' : Math.max(1, Math.round(n / 1024)) + ' ك.ب');

export function addHint(row, hint) {
  if (!hint) return row;
  row.appendChild(h('small', { class: 'field-hint' }, hint));
  return row;
}

/** صف إعداد بنمط Twig: عنوان (+ * مطلوب + استرجاع قيمة المتجر) ثم أداة التحكم ثم التلميح. */
function shell(f, control, ctx = {}, { cls = '', wide = true, hint } = {}) {
  const row = h('div', { class: `setting-row ${cls}`.trim(), 'data-field': f.id });
  const label = h('div', { class: 'setting-row__label' }, lbl(f));
  if (f.required) label.append(h('b', { class: 'req' }, ' *'));
  if (ctx.overridden?.(f.id)) {
    row.classList.add('setting-row--ovr');
    label.append(h('button', { type: 'button', class: 'ovr-reset', title: 'استرجاع قيمة المتجر', 'aria-label': 'استرجاع قيمة المتجر', onclick: () => ctx.revert(f.id) }, h('i', { class: 'sicon-rotate' })));
  }
  row.append(label);
  if (control) {
    if (wide) { row.classList.add('flex-wrap'); row.append(h('div', { class: 'w-full' }, control)); }
    else row.append(control);
  }
  return labelRow(addHint(row, hint ?? hintOf(f)));
}

// ───────────────────────── صيغ twilight.json الخام ─────────────────────────
// المخطط الرسمي يوحّد بعض الصيغ (icon/color/url/integer تصل text/number)، فنقرؤها من componentsRaw.
let rawFormats = null;
function rawFormat(compPath, parent, id) {
  if (!rawFormats) {
    rawFormats = new Map();
    const short = (x) => String(x || '').split('.').pop();
    const walk = (fields, prefix) => {
      for (const f of fields || []) {
        const key = prefix + '/' + short(f.id);
        rawFormats.set(key, { format: f.format, multilanguage: !!f.multilanguage, type: f.type, value: f.value });
        if (Array.isArray(f.fields)) walk(f.fields, key);
      }
    };
    for (const c of ED.componentsRaw || []) walk(c.fields, String(c.path || '').replace(/^home\./, ''));
    for (const s of ED.settingsRaw || []) rawFormats.set('@settings/' + s.id, { format: s.format, multilanguage: !!s.multilanguage, type: s.type });
  }
  const base = compPath ? String(compPath).replace(/^home\./, '') : '@settings';
  return rawFormats.get(`${base}${parent ? '/' + parent : ''}/${id}`) || null;
}
export const resetRawFormats = () => { rawFormats = null; };
/** نصوص static (format: description) لمكوّن — تُعرض كتلميح أعلى محرر العنصر كما في محرر سلة. */
export function componentNotes(compPath) {
  const c = (ED.componentsRaw || []).find((x) => String(x.path).replace(/^home\./, '') === String(compPath).replace(/^home\./, ''));
  return (c?.fields || []).filter((f) => f.type === 'static' && f.format === 'description').map((f) => stripHtml(tr(f.value, 'ar'))).filter(Boolean);
}

export function renderFields(fields, obj, onPatch, ctx = {}) {
  const valueOf = (id) => obj?.[id];
  const out = [];
  for (const f of fields || []) {
    if (!conditionsMet(f, valueOf)) continue;
    const el = renderField(f, obj || {}, onPatch, ctx);
    if (el) out.push(el);
  }
  return out;
}

export function renderField(f, obj, onPatch, ctx = {}) {
  const v = obj[f.id];
  const set = (val, o) => onPatch({ [f.id]: val }, o);
  const raw = rawFormat(ctx.compPath, ctx.parent, f.id);
  let kind = f.kind;
  if (raw?.format === 'icon') kind = 'icon';
  else if (raw?.format === 'color' || (kind === 'text' && /color/i.test(f.id) && (looksColor(v) || looksColor(f.default)))) kind = 'color';
  else if (raw?.format === 'url' && kind === 'text') kind = 'url';
  const multilang = ctx.multilang?.(f.id) ?? !!raw?.multilanguage;

  switch (kind) {
    case 'toggle':
      return toggleRow(f, v === true || v === 'true' || v === 1 || v === '1', (val) => set(val, { rerender: true }), ctx);
    case 'select': {
      const opts = (f.options || []).map((o) => ({ value: String(o.value ?? o.id), label: stripHtml(tr(o.label ?? o.name ?? o.value, 'ar')) }));
      const cur = v != null && v !== '' ? String(isPlain(v) ? v.value ?? v.id : Array.isArray(v) ? (isPlain(v[0]) ? v[0].value : v[0]) : v) : String(f.default ?? opts[0]?.value ?? '');
      const sel = h('select', { class: 't-select', onchange: (e) => set(e.target.value, { rerender: true }) },
        opts.map((o) => h('option', { value: o.value, selected: o.value === cur }, o.label)));
      return shell(f, sel, ctx);
    }
    case 'text':
    case 'textarea':
    case 'url':
      if (multilang) return multilangRow(f, v, set, ctx, kind === 'textarea');
      return shell(f, textInput(v, set, { multiline: kind === 'textarea', placeholder: f.placeholder, dir: kind === 'url' ? 'ltr' : undefined }), ctx,
        { hint: hintOf(f) || (kind === 'url' ? 'رابط كامل (https://…) أو مسار داخل المتجر' : '') });
    case 'number':
      return numberRow(f, v, set, ctx);
    case 'color':
      return colorRow(f, v, set, ctx);
    case 'icon':
      return iconRow(f, v, set, ctx);
    case 'image':
      return imageRow(f, typeof v === 'string' ? v : v?.url || '', set, ctx);
    case 'image-object':
      return imageObjectRow(f, v, set, ctx);
    case 'link':
      return linkRow(f, obj, onPatch, ctx);
    case 'entities':
      return catalogField(f, v, (val) => set(val, { rerender: true }), ctx);
    case 'product-source':
      return productSourceRow(f, v, (val, o) => set(val, o), ctx);
    case 'collection':
      return collectionEditor(f, Array.isArray(v) ? v : [], (rows, o) => set(rows, o), ctx);
    case 'readonly':
    default:
      return shell(f, h('p', { class: 'epanel__hint readonly-note' }, `يُدار من لوحة سلة (${f.note || f.kind}) — القيمة الحالية محفوظة كما هي.`), ctx);
  }
}

function textInput(value, onValue, { multiline = false, placeholder, dir } = {}) {
  const attrs = { class: multiline ? 't-textarea' : 't-input', placeholder, dir, oninput: (e) => onValue(e.target.value) };
  const el = multiline ? h('textarea', attrs) : h('input', { type: 'text', ...attrs });
  el.value = isPlain(value) ? tr(value) : value ?? '';
  return el;
}

function toggleRow(f, checked, onChange, ctx) {
  const cb = h('input', { type: 'checkbox', role: 'switch', onchange: () => onChange(cb.checked) });
  cb.checked = !!checked;
  return shell(f, h('label', { class: 'ed-switch', 'aria-label': lbl(f) }, cb, h('span')), ctx, { cls: 'field-toggle-row', wide: false });
}

function numberRow(f, v, set, ctx) {
  const inp = h('input', { type: 'number', class: 't-input field-number', dir: 'ltr', min: f.min, max: f.max, step: f.step,
    oninput: () => set(inp.value === '' ? null : Number(inp.value)) });
  inp.value = v ?? '';
  return shell(f, inp, ctx, { hint: hintOf(f) || (f.min != null && f.max != null ? `من ${f.min} إلى ${f.max}` : '') });
}

export function colorControl(value, onChange, { placeholder = '#000000' } = {}) {
  const hex = h('input', { class: 't-input color-hex', type: 'text', dir: 'ltr', placeholder });
  hex.value = looksColor(value) ? String(value).trim() : '';
  const pick = h('input', { type: 'color', class: 'color-pick', 'aria-label': 'منتقي اللون' });
  pick.value = looksColor(value) ? fullHex(String(value).trim()) : '#000000';
  hex.oninput = debounce(() => {
    const v = hex.value.trim();
    if (looksColor(v)) { pick.value = fullHex(v); onChange(v); }
    else if (!v) onChange('');
  }, 300);
  pick.oninput = () => { hex.value = pick.value; onChange(pick.value); };
  const wrap = h('div', { class: 'color-wrap' }, hex, pick);
  wrap.setValue = (v) => { hex.value = v || ''; if (looksColor(v)) pick.value = fullHex(v); };
  return wrap;
}
function colorRow(f, v, set, ctx) {
  return shell(f, colorControl(v, set), ctx, { cls: 'field-color-row', wide: false });
}

function iconRow(f, v, set, ctx) {
  const inp = h('input', { class: 't-input', type: 'text', dir: 'ltr', placeholder: 'sicon-…' });
  inp.value = v || '';
  const prev = h('i', { class: 'icon-preview' });
  const sync = () => { const x = inp.value.trim(); prev.className = /^sicon-[\w-]+$/.test(x) ? 'icon-preview ' + x : 'icon-preview'; };
  inp.oninput = () => { set(inp.value.trim()); sync(); };
  const browse = h('button', { type: 'button', class: 'btn btn--sm', title: 'اختيار من شبكة أيقونات سلة', onclick: () => openIconGrid((name) => { inp.value = name; set(name); sync(); }) }, 'استعراض');
  sync();
  return shell(f, h('div', { class: 'icon-wrap' }, inp, browse, prev), ctx, { cls: 'field-icon-row', wide: false, hint: hintOf(f) || 'اسم أيقونة من خط أيقونات سلة — تظهر المعاينة مباشرة' });
}

function multilangRow(f, value, set, ctx, multiline) {
  const codes = new Map((ED.languages.length ? ED.languages : [{ code: ED.lang, name: ED.lang }]).map((row) => [row.code, row]));
  // Keep translations saved for a language that the store has since disabled.
  if (isPlain(value)) for (const code of Object.keys(value)) if (routeLocale(code) && !codes.has(code)) codes.set(code, { code, name: `${code.toUpperCase()} — محفوظة` });
  const langs = [...codes.values()].map((row) => ({ ...row, dir: row.dir || localeDirection(row.code) }));
  const state = {};
  const seed = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  langs.forEach((l) => { state[l.code] = isPlain(value) ? value[l.code] ?? '' : l.code === ED.lang ? seed : ''; });
  const commitMl = () => {
    const filled = langs.filter((l) => String(state[l.code] || '').trim() !== '');
    // لغتان → {ar,en} كما يحفظه محرر سلة (طبقة الاستوديو تعيده نصًا بلغة الطلب)؛ لغة واحدة → نص.
    set(isPlain(value) || filled.length > 1 ? { ...(isPlain(value) ? value : {}), ...state } : (filled[0] ? state[filled[0].code] : ''));
  };
  const wrap = h('div', { class: 'ml-wrap', style: { width: '100%' } },
    langs.map((l) => {
      const inp = multiline ? h('textarea', { class: 't-textarea', dir: l.dir }) : h('input', { class: 't-input', dir: l.dir });
      inp.value = state[l.code];
      if (f.placeholder) inp.placeholder = stripHtml(tr(f.placeholder, l.code));
      inp.oninput = () => { state[l.code] = inp.value; commitMl(); };
      return h('div', { class: 'ml-row' }, h('span', { class: 'ml-tag' }, l.name), inp);
    }));
  const row = shell(f, null, ctx, { cls: 'field-ml-row', hint: '' });
  row.querySelector('.setting-row__label').append(' ', h('small', { class: 'ml-badge' }, 'متعدد اللغات'));
  row.append(wrap);
  return addHint(row, hintOf(f) || 'الحقول تتبع لغات المتجر؛ الترجمات المحفوظة لا تُحذف عند تغيير اللغات المتاحة.');
}

// ───────────────────────── الصور: رفع + معرض ─────────────────────────
export async function uploadImage(file) {
  if (file.size > 5 * 1024 * 1024) throw new Error('الحجم يتجاوز 5 م.ب — اختر صورة أصغر');
  const storeId = ED.storeId;
  const r = await api(`/api-editor/upload?name=${encodeURIComponent(file.name)}`, { method: 'POST', raw: file });
  if (ED.storeId !== storeId || r.store_id !== storeId) throw new Error('تغيّر المتجر أثناء الرفع؛ أعد اختيار الصورة');
  ED.gallery = null; // تظهر في المعرض فورًا
  return r;
}
export function imageCard(value, onChange) {
  let cur = value || '';
  const card = h('div', { class: 'img-card' });
  const paint = () => {
    card.replaceChildren();
    card.append(h('div', { class: 'img-card__prev', html: cur ? `<img src="${esc(cur)}" alt="معاينة">` : '<div class="img-card__empty"><i class="sicon-image" aria-hidden="true"></i><span>لا صورة</span></div>' }));
    const fi = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/svg+xml,image/gif,image/avif', hidden: true });
    const up = h('button', { type: 'button', class: 'btn btn--sm', html: '<i class="sicon-file-upload" aria-hidden="true"></i> رفع صورة' });
    up.onclick = () => fi.click();
    fi.onchange = async () => {
      const f = fi.files?.[0];
      if (!f) return;
      up.disabled = true; up.textContent = 'جارٍ الرفع…';
      try {
        const r = await uploadImage(f);
        cur = r.url; onChange(cur); paint();
        toast(`تم رفع ${f.name} (${kbFmt(r.bytes || f.size)}) ✓`, 'success');
      } catch (e) { toast('فشل الرفع: ' + e.message, 'error'); up.disabled = false; up.innerHTML = '<i class="sicon-file-upload" aria-hidden="true"></i> رفع صورة'; }
    };
    const gal = h('button', { type: 'button', class: 'btn btn--sm', html: '<i class="sicon-image" aria-hidden="true"></i> من المعرض',
      onclick: () => openGallery((url) => { cur = url; onChange(url); paint(); toast('تم اختيار الصورة من المعرض ✓', 'success'); }) });
    const del = h('button', { type: 'button', class: 'btn btn--sm btn--danger-ghost', title: 'إزالة الصورة', 'aria-label': 'إزالة الصورة', html: '<i class="sicon-trash" aria-hidden="true"></i>',
      onclick: () => { cur = ''; onChange(''); paint(); } });
    const info = h('div', { class: 'img-card__info', title: cur }, cur ? decodeURIComponent(String(cur).split('/').pop().split('?')[0]) : 'بدون صورة');
    card.append(h('div', { class: 'img-card__side' }, info, h('div', { class: 'img-card__btns' }, up, gal, del), fi));
  };
  paint();
  return card;
}
function imageRow(f, v, set, ctx) {
  return shell(f, imageCard(v, (url) => set(url)), ctx, { cls: 'field-image-row', wide: false });
}
/** صورة بشكل {url, alt} (fixed-banner/parallax-background في المحرك). */
function imageObjectRow(f, v, set, ctx) {
  const cur = isPlain(v) ? { ...v } : typeof v === 'string' && v ? { url: v } : {};
  const alt = h('input', { class: 't-input', placeholder: 'النص البديل (alt) — لقارئات الشاشة ومحركات البحث' });
  alt.value = cur.alt || '';
  alt.oninput = () => { cur.alt = alt.value; set({ ...cur }); };
  const row = shell(f, imageCard(cur.url || '', (url) => { cur.url = url; set(url ? { ...cur } : null); }), ctx, { cls: 'field-image-row', wide: false });
  row.append(alt);
  return row;
}

export function openGallery(onPick) {
  const storeId = ED.storeId;
  const ov = $('#gallery-overlay');
  const grid = $('#gal-grid');
  const search = $('#gal-search');
  const paintItems = (items) => {
    grid.replaceChildren();
    if (!items.length) { grid.innerHTML = '<p class="epanel__hint">لا نتائج مطابقة</p>'; return; }
    for (const it of items.slice(0, 300)) {
      const b = h('button', { type: 'button', class: 'gal-item', html: `<img src="${esc(it.url)}" loading="lazy" alt="${esc(it.name)}"><span class="gal-name" title="${esc(it.name)} — ${esc(it.group || '')}">${esc(it.name)}</span>` });
      b.onclick = () => { if (ED.storeId !== storeId) return; onPick(it.url); ov.classList.add('hidden'); };
      b.querySelector('img').addEventListener('error', () => b.remove(), { once: true });
      grid.appendChild(b);
    }
  };
  search.value = '';
  search.oninput = () => {
    const q = search.value.trim().toLowerCase();
    paintItems((ED.gallery || []).filter((i) => !q || i.name.toLowerCase().includes(q) || String(i.group || '').toLowerCase().includes(q)));
  };
  ov.classList.remove('hidden');
  $('#gallery-close').onclick = () => ov.classList.add('hidden');
  ov.onclick = (e) => { if (e.target === ov) ov.classList.add('hidden'); };
  setTimeout(() => search.focus(), 30);
  if (!ED.gallery) {
    grid.innerHTML = '<p class="epanel__hint">جارٍ تحميل المعرض…</p>';
    api('/api-editor/gallery').then((r) => { if (ED.storeId !== storeId || r.store_id !== storeId) return; ED.gallery = r.items || []; paintItems(ED.gallery); })
      .catch(() => { if (ED.storeId === storeId) grid.innerHTML = '<p class="epanel__hint">تعذر تحميل المعرض</p>'; });
  } else paintItems(ED.gallery);
}

export async function openIconGrid(onPick) {
  const ov = $('#icon-overlay');
  const grid = $('#icon-grid');
  const search = $('#icon-search');
  ov.classList.remove('hidden');
  $('#icon-close').onclick = () => ov.classList.add('hidden');
  ov.onclick = (e) => { if (e.target === ov) ov.classList.add('hidden'); };
  if (!ED.iconList) {
    grid.innerHTML = '<p class="epanel__hint">جارٍ تحميل خط الأيقونات…</p>';
    try { ED.iconList = (await api('/api-editor/icons')).icons || []; } catch { ED.iconList = []; }
  }
  const paintItems = (q) => {
    const list = ED.iconList.filter((n) => !q || n.includes(q));
    grid.replaceChildren();
    for (const n of list.slice(0, 400)) {
      const b = h('button', { type: 'button', class: 'icon-item', title: n, 'aria-label': n }, h('i', { class: n }));
      b.onclick = () => { onPick(n); ov.classList.add('hidden'); toast(`الأيقونة ${n} ✓`, 'success'); };
      grid.appendChild(b);
    }
    if (!list.length) grid.innerHTML = '<p class="epanel__hint">لا أيقونة مطابقة</p>';
  };
  search.value = '';
  search.oninput = () => paintItems(search.value.trim().toLowerCase());
  setTimeout(() => search.focus(), 30);
  paintItems('');
}

// ───────────────────────── الكتالوج (منتجات/تصنيفات/ماركات/مقالات/صفحات) ─────────────────────────
export const ENTITY_LABELS = { products: 'المنتجات', categories: 'التصنيفات', brands: 'الماركات', blog_articles: 'المقالات', blog_categories: 'تصنيفات المدونة', pages: 'الصفحات التعريفية' };
const ENTITY_ENDPOINTS = { products: 'products?per_page=30', categories: 'categories', brands: 'brands', blog_articles: 'blog/articles?per_page=30', blog_categories: 'blog/categories' };
const entityCache = new Map();
export const entityId = (value) => {
  const raw = value && typeof value === 'object' ? value.id ?? value.value ?? value.key : value;
  return raw == null || typeof raw === 'object' ? '' : String(raw).trim();
};
const selectionIds = (value) => [...new Set((Array.isArray(value) ? value : value == null || value === '' ? [] : [value]).map(entityId).filter(Boolean))];
const storedId = (value) => (/^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : value);

export const entityRows = catalogRows;
/** الصفحات التعريفية لا نقطة لها في Store API — تُستخرج من روابط القوائم (‎/page-ID‎). */
async function pagesFromMenus(storeId, lang) {
  const menus = ED.storeMenus[lang] || (await api(`/api-editor/store-menus?lang=${lang}`));
  if (ED.storeId !== storeId || ED.lang !== lang || (menus.store_id && menus.store_id !== storeId)) throw new Error('تغيّر سياق المتجر أو اللغة أثناء تحميل الكتالوج');
  const out = new Map();
  const walk = (items) => (items || []).forEach((it) => {
    const m = /\/page-(\d+)/.exec(it.url || '');
    if (m) out.set(m[1], { id: Number(m[1]), name: it.title, url: it.url });
    walk(it.children);
  });
  walk(menus.header); walk(menus.footer);
  return [...out.values()];
}
let entityGeneration = 0;
export function loadEntities(kind, { onProgress = () => {} } = {}) {
  const storeId = ED.storeId, lang = ED.lang, generation = entityGeneration;
  const key = `${storeId}#${kind}#${lang}`;
  if (!entityCache.has(key)) {
    const assertCurrent = () => {
      if (ED.storeId !== storeId || ED.lang !== lang || entityGeneration !== generation) throw new Error('تغيّر سياق المتجر أو اللغة أثناء تحميل الكتالوج');
    };
    const p = (async () => {
      if (kind === 'pages') { const rows = await pagesFromMenus(storeId, lang); assertCurrent(); return rows; }
      const route = ENTITY_ENDPOINTS[kind];
      if (!route) throw new Error('نوع كتالوج غير مدعوم: ' + kind);
      return collectCatalogPages({ route, kind, lang, assertCurrent, onProgress,
        read: (route) => storeGet(route, { storeId, lang, catalog: true }) });
    })();
    entityCache.set(key, p);
    p.catch(() => { if (entityCache.get(key) === p) entityCache.delete(key); });
  }
  return entityCache.get(key);
}
export const clearEntityCache = () => { entityGeneration++; entityCache.clear(); };

const PP = { ids: new Set(), onDone: null, list: [], q: '', kind: 'products', multiple: true, max: Infinity, min: 0, token: 0, loading: false, error: '', returnPage: 'component', returnFocus: null };
function pickerValidation() {
  if (PP.loading) return 'جارٍ تحميل الكتالوج…';
  if (PP.error) return PP.error;
  if (PP.ids.size < PP.min) return `اختر ${PP.min} على الأقل`;
  if (PP.ids.size > PP.max) return `الحد الأقصى للاختيار: ${PP.max}`;
  return '';
}
function paintPickerStatus(message = '') {
  $('#pp-count').textContent = `${PP.ids.size} محدد` + (Number.isFinite(PP.max) ? ` / ${PP.max}` : '');
  const error = message || pickerValidation();
  $('#pp-error').textContent = error;
  $('#pp-error').classList.toggle('hidden', !error);
  $('#pp-apply').disabled = !!pickerValidation();
}
function ppRenderGrid() {
  const grid = $('#pp-grid');
  const q = PP.q.trim().toLocaleLowerCase();
  const rows = PP.list.filter((row) => !q || String(row.name || '').toLocaleLowerCase().includes(q) || entityId(row).includes(q));
  grid.replaceChildren();
  if (!rows.length) grid.appendChild(h('p', { class: 'epanel__hint' }, 'لا عناصر مطابقة.'));
  let offset = 0;
  const append = () => {
    $('#pp-more')?.remove();
    for (const row of rows.slice(offset, offset + 100)) {
      const id = entityId(row);
      const card = h('button', { type: 'button', class: 'pp-card' + (PP.ids.has(id) ? ' is-picked' : ''), 'data-id': id, 'aria-pressed': String(PP.ids.has(id)) });
      const image = row.thumbnail || row.image?.url || row.logo || row.image || row.avatar || '';
      if (typeof image === 'string' && image) {
        const img = h('img', { src: image, alt: '', loading: 'lazy' });
        img.addEventListener('error', () => img.remove(), { once: true });
        card.appendChild(img);
      }
      const price = row.price?.amount ?? (typeof row.price === 'number' ? row.price : null);
      card.append(h('strong', {}, row.name || id), h('span', { class: 'pp-meta' }, id + (price != null ? ' · ' + price : '')));
      card.onclick = () => {
        if (PP.ids.has(id)) PP.ids.delete(id);
        else {
          if (PP.multiple && PP.ids.size >= PP.max) { paintPickerStatus('الحد الأقصى للاختيار: ' + PP.max); return; }
          if (!PP.multiple) PP.ids.clear();
          PP.ids.add(id);
        }
        $$('#pp-grid .pp-card').forEach((el) => { el.classList.toggle('is-picked', PP.ids.has(el.dataset.id)); el.setAttribute('aria-pressed', String(PP.ids.has(el.dataset.id))); });
        paintPickerStatus();
      };
      grid.appendChild(card);
    }
    offset += 100;
    if (offset < rows.length) grid.appendChild(h('button', { id: 'pp-more', type: 'button', class: 'btn btn--sm', onclick: append }, `عرض المزيد (${rows.length - offset})`));
  };
  append();
  paintPickerStatus();
}
export async function openPicker(ids, onDone, options = {}) {
  const token = ++PP.token;
  PP.ids = new Set(selectionIds(ids)); PP.onDone = onDone; PP.q = ''; PP.list = [];
  PP.kind = options.kind || 'products'; PP.multiple = options.multiple !== false;
  PP.max = PP.multiple ? options.max ?? Infinity : 1; PP.min = options.min ?? 0;
  PP.returnPage = sidebar.view === 'catalog' ? PP.returnPage : sidebar.view; PP.returnFocus = document.activeElement;
  PP.loading = true; PP.error = '';
  $('#pp-search').value = '';
  $('#pp-title').innerHTML = `<i class="sicon-tag" aria-hidden="true"></i> اختيار ${esc(ENTITY_LABELS[PP.kind] || PP.kind)}`;
  $('#pp-grid').replaceChildren();
  sidebarPage('catalog', '#pp-search');
  paintPickerStatus();
  try {
    const rows = await loadEntities(PP.kind, { onProgress: ({ pages, count }) => {
      if (token === PP.token && sidebar.view === 'catalog') $('#pp-error').textContent = `جارٍ تحميل الكتالوج… ${pages} صفحة · ${count} عنصر`;
    } });
    if (token !== PP.token || sidebar.view !== 'catalog') return;
    PP.list = rows; PP.loading = false; ppRenderGrid();
  } catch (error) {
    if (token !== PP.token || sidebar.view !== 'catalog') return;
    PP.loading = false; PP.error = 'تعذر تحميل الكتالوج: ' + error.message; paintPickerStatus();
    $('#pp-grid').replaceChildren(h('button', { type: 'button', class: 'btn', onclick: () => openPicker([...PP.ids], onDone, options) }, 'إعادة المحاولة'));
  }
}
export function closePicker() {
  ++PP.token; PP.onDone = null;
  sidebarPage(PP.returnPage && PP.returnPage !== 'catalog' ? PP.returnPage : 'root');
  if (PP.returnFocus?.isConnected) PP.returnFocus.focus({ preventScroll: true });
}
export function wirePicker() {
  setCatalogCloser(closePicker);
  $('#pp-close').onclick = closePicker;
  $('#pp-cancel').onclick = closePicker;
  $('#pp-clear').onclick = () => { PP.ids.clear(); ppRenderGrid(); };
  $('#pp-search').oninput = (e) => { PP.q = e.target.value; ppRenderGrid(); };
  $('#pp-apply').onclick = () => {
    if (pickerValidation()) return;
    const done = PP.onDone;
    const ids = [...PP.ids];
    closePicker();
    done?.(ids);
  };
}

/** حقل كيانات (entities) — قائمة مختارة قابلة للترتيب + زر «اختيار من الكتالوج». القيمة تحفظ المعرّفات كما يقرؤها المحرك. */
function catalogField(f, value, onChange, ctx) {
  const kind = String(f.source || 'products');
  const multiple = f.multiple ?? Array.isArray(value);
  let ids = selectionIds(value);
  let rows = [];
  const keepObjects = Array.isArray(value) && value.some(isPlain); // بيانات سلة قد تأتي كائنات {id,name,…}
  const list = h('ol', { class: 'catalog-selection', 'aria-label': 'العناصر المختارة' });
  const pick = h('button', { type: 'button', class: 'btn btn--sm catalog-pick' });
  const hint = h('p', { class: 'epanel__hint' }, 'جارٍ تحميل الأسماء…');
  const output = () => {
    const toVal = (id) => {
      if (!keepObjects) return storedId(id);
      const row = rows.find((r) => entityId(r) === id) || (Array.isArray(value) ? value.find((x) => entityId(x) === id) : null);
      return row ? { id: storedId(id), name: row.name || row.title } : storedId(id);
    };
    onChange(multiple ? ids.map(toVal) : ids.length ? toVal(ids[0]) : null);
  };
  const paint = () => {
    list.replaceChildren();
    ids.forEach((id, index) => {
      const row = rows.find((r) => entityId(r) === id) || (Array.isArray(value) ? value.find((x) => isPlain(x) && entityId(x) === id) : null);
      const item = h('li', { class: 'catalog-selected' + (!row ? ' is-unavailable' : ''), 'data-id': id }, h('span', {}, row?.name || row?.title || 'معرّف محفوظ: ' + id));
      const action = (text, label, delta) => {
        const b = h('button', { type: 'button', class: 'btn btn--sm', 'aria-label': label, title: label }, text);
        b.disabled = delta !== 0 ? index + delta < 0 || index + delta >= ids.length : false;
        b.onclick = () => { ids = ids.slice(); if (!delta) ids.splice(index, 1); else [ids[index], ids[index + delta]] = [ids[index + delta], ids[index]]; output(); paint(); };
        item.appendChild(b);
      };
      if (multiple) { action('↑', 'تقديم العنصر', -1); action('↓', 'تأخير العنصر', 1); }
      action('×', 'إزالة العنصر المحدد', 0);
      list.appendChild(item);
    });
    if (!ids.length) list.appendChild(h('li', { class: 'catalog-empty epanel__hint' }, 'لا شيء محدد'));
    pick.textContent = `اختيار من الكتالوج (${ids.length})`;
  };
  pick.onclick = () => openPicker(ids, (next) => { ids = next.map(String); output(); paint(); }, { kind, multiple, max: f.max, min: f.min || 0 });
  const wrap = h('div', {}, list, h('div', { class: 'array-bar' }, pick), hint);
  paint();
  loadEntities(kind).then((r) => {
    if (!wrap.isConnected && !document.body.contains(wrap)) { rows = r; return; }
    rows = r; paint();
    hint.textContent = `${ENTITY_LABELS[kind] || kind} — ${f.max ? `الحد الأقصى: ${f.max} · ` : ''}يمكن ترتيب الاختيارات بالأسهم`;
  }).catch((e) => { hint.textContent = 'تعذر تحميل الكتالوج (' + e.message + ') — المعرّفات المحفوظة باقية'; });
  return shell(f, wrap, ctx, { cls: 'catalog-field' });
}

// ───────────────────────── الروابط (variable-list) ─────────────────────────
// القيمة: obj[id] = المعرّف/الرابط · obj[id + '__type'] = نوع المصدر (products/categories/…/custom) — كما يخزّنها محرر سلة.
const NO_VALUE_LINKS = new Set(['offers_link', 'brands_link', 'blog_link']);
const LINK_ENTITY = { products: 'products', categories: 'categories', brands: 'brands', pages: 'pages', blog_articles: 'blog_articles', blog_categories: 'blog_categories' };
function linkRow(f, obj, onPatch, ctx) {
  const typeKey = `${f.id}__type`;
  const type = obj[typeKey] || (obj[f.id] && /^(https?:)?\//.test(String(obj[f.id])) ? 'custom' : '');
  const sources = f.linkSources?.length ? f.linkSources : [{ value: 'custom', label: 'رابط مخصص' }];
  const sel = h('select', { class: 't-select', onchange: (e) => {
    const t = e.target.value;
    onPatch({ [typeKey]: t || undefined, [f.id]: NO_VALUE_LINKS.has(t) || !t ? undefined : '' }, { rerender: true });
  } }, h('option', { value: '' }, 'بدون رابط'), sources.map((o) => h('option', { value: o.value, selected: o.value === type }, stripHtml(tr(o.label, 'ar')))));
  const wrap = h('div', { class: 'link-field' }, sel);
  const val = obj[f.id];
  if (LINK_ENTITY[type]) {
    const current = entityId(val);
    const btn = h('button', { type: 'button', class: 'btn btn--sm catalog-pick' }, current ? `معرّف: ${current}` : `اختيار ${ENTITY_LABELS[LINK_ENTITY[type]] || ''}`);
    loadEntities(LINK_ENTITY[type]).then((rows) => { const r = rows.find((x) => entityId(x) === current); if (r) btn.textContent = r.name; }).catch(() => {});
    btn.onclick = () => openPicker(current ? [current] : [], (ids) => onPatch({ [f.id]: ids[0] ? storedId(ids[0]) : '' }, { rerender: true }), { kind: LINK_ENTITY[type], multiple: false });
    wrap.append(btn);
  } else if (type && !NO_VALUE_LINKS.has(type)) {
    const inp = h('input', { class: 't-input', type: 'text', dir: 'ltr', placeholder: type === 'custom' ? 'https://… أو /مسار' : 'المعرّف أو الوسم', oninput: (e) => onPatch({ [f.id]: e.target.value }) });
    inp.value = isPlain(val) ? val.url ?? val.id ?? '' : val ?? '';
    wrap.append(inp);
  } else if (type) wrap.append(h('span', { class: 'epanel__hint' }, 'رابط ثابت — لا يحتاج قيمة'));
  return shell(f, wrap, ctx);
}

// ───────────────────────── مصدر المنتجات (مكوّنات المحرك المدمجة) ─────────────────────────
const PRODUCT_SOURCES = [
  ['latest', 'الأحدث'], ['offers', 'التخفيضات'], ['top-rated', 'الأعلى تقييمًا'], ['selected', 'منتجات مختارة'],
  ['categories', 'من تصنيفات'], ['brands', 'من ماركات'], ['tags', 'بوسوم'],
];
function productSourceRow(f, v, set, ctx) {
  const cur = isPlain(v) ? { ...v } : { source: 'latest' };
  const sel = h('select', { class: 't-select', onchange: (e) => set({ source: e.target.value, ...(e.target.value === cur.source ? { source_value: cur.source_value } : {}) }, { rerender: true }) },
    PRODUCT_SOURCES.map(([value, label]) => h('option', { value, selected: value === (cur.source || 'latest') }, label)));
  const row = shell(f, sel, ctx);
  const kind = { selected: 'products', categories: 'categories', brands: 'brands' }[cur.source];
  if (kind) {
    row.append(catalogField({ id: 'source_value', label: 'العناصر المختارة', source: kind, multiple: true }, cur.source_value || [], (ids) => set({ ...cur, source_value: ids }), {}));
  } else if (cur.source === 'tags') {
    const inp = h('input', { class: 't-input', dir: 'ltr', placeholder: 'معرّفات الوسوم مفصولة بفواصل' });
    inp.value = (cur.source_value || []).join(',');
    inp.oninput = () => set({ ...cur, source_value: inp.value.split(',').map((x) => x.trim()).filter(Boolean).map(storedId) });
    row.append(inp);
  }
  return row;
}

// ───────────────────────── المجموعات (repeater) ─────────────────────────
const collapsedMemo = new Map(); // مفتاح الحقل → فهارس مطوية (تبقى عبر إعادة الرسم)
export function rowDefaults(f) {
  const out = {};
  for (const sub of f.fields || []) if (sub.kind !== 'readonly') out[sub.id] = clone(sub.default ?? (sub.kind === 'collection' ? [] : sub.kind === 'toggle' ? false : ''));
  return out;
}
let repUid = 0;
/** نص قابل للعرض من قيمة حقل (نص/ترجمات/رابط) — للعنوان والوصف المختصر. */
function previewText(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'string' || typeof v === 'number') return stripHtml(String(v)).trim();
  if (isPlain(v)) {
    if ('ar' in v || 'en' in v) return stripHtml(tr(v) || '').trim();
    if (typeof v.url === 'string') return v.url;
    if (typeof v.value === 'string' || typeof v.value === 'number') return String(v.value);
  }
  return '';
}
const TITLE_KEYS = ['title', 'name', 'question', 'text', 'label', 'btnname', 'heading'];
const SUB_KEYS = ['subtitle', 'description', 'desc', 'answer', 'content', 'url', 'link', 'href', 'value'];

function collectionEditor(f, items, setRows, ctx) {
  // blockSlot (الهدف + الموضع) ثابت أثناء فتح المحرر، بخلاف blockId الذي يتجدد عند تحويل عناصر المتجر لتخطيط محلي
  const memoKey = `${ctx.blockSlot || ctx.blockId || ''}:${ctx.compPath || ''}:${ctx.parent ? ctx.parent + '>' : ''}${f.id}`;
  if (!collapsedMemo.has(memoKey)) collapsedMemo.set(memoKey, new Set(items.map((_, i) => i).filter((i) => i > 0)));
  const collapsed = collapsedMemo.get(memoKey);
  let live = items;
  const max = f.max ?? Infinity;
  const min = f.min ?? 0;
  const label = lbl(f) === f.id && f.itemLabel ? f.itemLabel : lbl(f);
  const itemName = f.itemLabel || label;
  const titleOf = (item, i) => {
    for (const k of TITLE_KEYS) { const t = previewText(item?.[k]); if (t) return t.slice(0, 60); }
    return `${itemName} #${i + 1}`;
  };
  const subOf = (item) => {
    for (const k of SUB_KEYS) { const t = previewText(item?.[k]); if (t) return t.slice(0, 80); }
    return '';
  };
  /** إعادة ترتيب حالة الطي مع البيانات: order[j] = الفهرس القديم للعنصر في الموضع j. */
  const remapCollapsed = (order, openIdx = null) => {
    const was = new Set(collapsed);
    collapsed.clear();
    order.forEach((old, j) => { if (j !== openIdx && (old == null || was.has(old))) collapsed.add(j); });
  };
  const full = items.length >= max;

  const wrap = h('div', { class: 'setting-group repeater', 'data-field': f.id });
  const addBtn = h('button', { type: 'button', class: 'repeater__add', disabled: full, title: full ? `الحد الأقصى ${max}` : `إضافة ${itemName}` },
    h('i', { class: 'sicon-add', 'aria-hidden': 'true' }), 'إضافة');
  addBtn.onclick = () => {
    if (live.length >= max) { toast('وصلت للحد الأقصى للعناصر', 'error'); return; }
    // العنصر الجديد مفتوح والبقية مطوية — التركيز على ما يُحرَّر الآن
    collapsed.clear();
    live.forEach((_, j) => collapsed.add(j));
    setRows([...live, rowDefaults(f)], { rerender: true, step: true });
    toast(`أُضيف ${itemName} #${live.length + 1} ✓`, 'success');
  };
  wrap.append(h('div', { class: 'setting-group__title repeater__head' },
    h('span', { class: 'repeater__label' }, h('i', { class: 'sicon-list', 'aria-hidden': 'true' }), label,
      h('small', { class: 'rep-count', title: 'عدد العناصر' }, `${items.length}${Number.isFinite(max) ? ' / ' + max : ''}`)),
    addBtn));

  const rep = h('div', { class: 'repeater__list', role: 'list', 'aria-label': label });
  items.forEach((item, i) => {
    const isCol = collapsed.has(i);
    const uid = `rep-${++repUid}`;
    const title = titleOf(item, i);
    const sub = subOf(item);
    const box = h('div', { class: 'repeater__item' + (isCol ? ' is-collapsed' : ' is-open'), role: 'listitem' });
    const toggle = () => { isCol ? collapsed.delete(i) : collapsed.add(i); setRows(live, { rerender: true, silent: true }); };
    const img = typeof item?.image === 'string' ? item.image : item?.image?.url || (typeof item?.avatar === 'string' ? item.avatar : '');

    const dup = h('button', { type: 'button', class: 'mi-act rep-act', title: full ? `الحد الأقصى ${max}` : 'تكرار', 'aria-label': `تكرار «${title}»`, disabled: full, onclick: (e) => {
      e.stopPropagation();
      const next = live.slice();
      next.splice(i + 1, 0, clone(live[i]));
      remapCollapsed([...live.slice(0, i + 1).map((_, j) => j), null, ...live.slice(i + 1).map((_, j) => i + 1 + j)], i + 1);
      collapsed.add(i);
      setRows(next, { rerender: true, step: true });
      toast(`كُرّر «${title}» ✓`, 'success');
    } }, h('i', { class: 'sicon-stack', 'aria-hidden': 'true' }));
    const del = h('button', { type: 'button', class: 'mi-act mi-act--danger rep-act', title: items.length <= min ? `الحد الأدنى ${min}` : 'حذف', 'aria-label': `حذف «${title}»`, disabled: items.length <= min, onclick: (e) => {
      e.stopPropagation();
      const next = live.filter((_, j) => j !== i);
      remapCollapsed(live.map((_, j) => j).filter((j) => j !== i));
      setRows(next, { rerender: true, step: true });
      toast(`حُذف «${title}»`, '', { action: { label: 'تراجع', run: undo } });
    } }, h('i', { class: 'sicon-trash', 'aria-hidden': 'true' }));

    const head = h('div', { class: 'repeater__item-head' },
      h('button', { type: 'button', class: 'sort-handle', 'aria-label': `إعادة ترتيب «${title}» — الموضع ${i + 1} من ${items.length}`, title: 'اسحب للترتيب' },
        h('i', { class: 'sicon-menu-vertical', 'aria-hidden': 'true' })),
      img ? h('span', { class: 'rep-thumb', style: { backgroundImage: `url("${String(img).replace(/"/g, '%22')}")` }, 'aria-hidden': 'true' })
        : h('span', { class: 'rep-index', 'aria-hidden': 'true' }, String(i + 1)),
      h('span', { class: 'repeater__item-text' },
        h('span', { class: 'repeater__item-title' }, title),
        sub ? h('span', { class: 'repeater__item-sub', dir: 'auto' }, sub) : null),
      h('span', { class: 'rep-actions' }, dup, del),
      h('button', { type: 'button', class: 'rep-chev', title: isCol ? 'توسيع' : 'طي', 'aria-label': `${isCol ? 'توسيع' : 'طي'} «${title}»`, 'aria-expanded': String(!isCol), 'aria-controls': uid, onclick: (e) => { e.stopPropagation(); toggle(); } },
        h('i', { class: 'sicon-keyboard_arrow_down', 'aria-hidden': 'true' })));
    // النقر على أي مكان فارغ في الرأس يطوي/يوسّع (اختصار للفأرة؛ لوحة المفاتيح عبر زر السهم)
    head.addEventListener('click', (e) => { if (!e.target.closest('button')) toggle(); });

    const body = h('div', { class: 'repeater__item-body', id: uid, hidden: isCol });
    if (!isCol) {
      // live: نسخة الصفوف الأحدث — تعديل حقلين متتاليين في الصف نفسه دون إعادة رسم لا يفقد الأول.
      body.append(...renderFields(f.fields || [], live[i], (patch, o) => {
        live = live.map((r, j) => {
          if (j !== i) return r;
          const row = { ...r };
          for (const [k, val] of Object.entries(patch)) { if (val === undefined) delete row[k]; else row[k] = val; }
          return row;
        });
        setRows(live, o);
      }, { ...ctx, parent: f.id }));
    }
    box.append(head, body);
    rep.appendChild(box);
  });
  if (!items.length) {
    rep.appendChild(h('div', { class: 'repeater__empty' },
      h('i', { class: 'sicon-list-add', 'aria-hidden': 'true' }),
      h('p', {}, `لا توجد عناصر بعد`),
      h('button', { type: 'button', class: 'btn btn--sm', onclick: () => addBtn.click() }, `+ إضافة ${itemName}`)));
  }
  if (items.length > 1) {
    makeSortable(rep, {
      group: `rep:${memoKey}`,
      item: '.repeater__item',
      handle: '.sort-handle',
      label: (k) => titleOf(live[k], k),
      onMove: (from, to) => {
        remapCollapsed(moveItem(live.map((_, j) => j), from, to));
        setRows(moveItem(live, from, to), { rerender: true, step: true });
      },
    });
  }
  wrap.append(rep);
  return wrap;
}
