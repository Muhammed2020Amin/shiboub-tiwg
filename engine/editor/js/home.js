import { localeInPath } from '/__studio/client/locales.js';
// لوحة «عناصر الصفحة» — الرئيسية (component/list) وأقسام الصفحات الأخرى (component/list?hooks=…)
// بنفس واجهة محرر shiboub-twig: قائمة عناصر قابلة للسحب، إظهار/إخفاء، تكرار، حذف، مكتبة أقسام بشبكة
// عمودين، محرر عنصر في صفحة فرعية، وهيكل صفحة (ترويسة/أقسام/تذييل) مع اختصارات المجموعات.
//
// فرق جوهري عن Twig: محرك React يعرض ما يرسله المتجر في component/list مباشرة. لذلك:
//   • home.layout === null  → نعرض كتل المتجر نفسها (store-blocks) بكل الإجراءات؛ أول تعديل/إخفاء/ترتيب
//     يحوّلها بصمت إلى تخطيط محلي (enabled=true) — وزر «الرجوع لعناصر المتجر» يعيد layout=null.
//   • الصفحات الأخرى: hooks[hook] = { all: [...], entities: { 'product_id:123': [...] } } — الأساس من
//     component/list?hooks=X&product_id=Y الخام (عادةً فارغ: لا أقسام مضافة في المتجر).
import { $, h, esc, ED, toast, commit, clone, isPlain, randomId, tr, stripHtml, api, postToFrame, rerender, renderers, loadFrame, flush, save } from './core.js';
import { entityPreviewPath, catalogPreviewId } from '/__studio/client/page-paths.js';
import { confirmDialog } from './dialogs.js';
import { renderFields, componentNotes, loadEntities } from './fields.js';
import { sidebar, sidebarPage, onSidebarRoot } from './sidebar.js';
import { makeSortable } from './sortable.js';

export const bare = (p) => String(p || '').replace(/^home\./, '');

// ───────────────────────── المكوّنات المدمجة في المحرك ─────────────────────────
// DefaultHomeComponents في @salla.sa/twilight-theme-engine — حقولها من خصائص المكوّنات نفسها
// (FixedBanner/PhotosSlider/…)، ويُتاح منها في المكتبة ما تعلنه features في twilight.json (component-*).
const ITEMS_IMG = (extra = []) => [{ id: 'image', kind: 'image', label: 'الصورة' }, { id: 'url', kind: 'url', label: 'الرابط' }, ...extra];
export const BUILTINS = {
  'fixed-banner': {
    title: 'بنر ثابت', icon: 'sicon-image', feature: 'component-fixed-banner',
    fields: [{ id: 'image', kind: 'image-object', label: 'صورة البنر' }, { id: 'url', kind: 'url', label: 'رابط البنر' }, { id: 'title', kind: 'text', label: 'العنوان (يُستخدم نصًا بديلًا للصورة)' }],
    defaults: { image: { url: '', alt: '' }, url: '', title: '' },
  },
  'photos-slider': {
    title: 'صور متحركة', icon: 'sicon-image-carousel', feature: 'component-photos-slider',
    fields: [{ id: 'items', kind: 'collection', label: 'الصور', itemLabel: 'صورة', max: 12, fields: ITEMS_IMG() }],
    defaults: { items: [] },
  },
  'square-photos': {
    title: 'صور مربعة', icon: 'sicon-grid', feature: 'component-square-photos',
    fields: [{ id: 'title', kind: 'text', label: 'العنوان' }, { id: 'items', kind: 'collection', label: 'الصور', itemLabel: 'صورة', max: 12, fields: ITEMS_IMG([{ id: 'text', kind: 'text', label: 'النص' }]) }],
    defaults: { title: '', items: [] },
  },
  'fixed-products': {
    title: 'منتجات ثابتة', icon: 'sicon-list', feature: 'component-fixed-products',
    fields: [
      { id: 'title', kind: 'text', label: 'العنوان' },
      { id: 'products', kind: 'product-source', label: 'مصدر المنتجات' },
      { id: 'limit', kind: 'number', label: 'عدد المنتجات', min: 1, max: 30 },
      { id: 'isVertical', kind: 'toggle', label: 'عرض عمودي (شبكة)' },
      { id: 'display_all_url', kind: 'url', label: 'رابط «عرض الكل»' },
    ],
    defaults: { title: 'منتجات مختارة', products: { source: 'latest' }, limit: 8, display_all_url: '' },
  },
  'products-slider': {
    title: 'منتجات متحركة', icon: 'sicon-list-play', feature: 'component-products-slider',
    fields: [
      { id: 'title', kind: 'text', label: 'العنوان' },
      { id: 'products', kind: 'product-source', label: 'مصدر المنتجات' },
      { id: 'limit', kind: 'number', label: 'عدد المنتجات', min: 1, max: 30 },
      { id: 'display_all_url', kind: 'url', label: 'رابط «عرض الكل»' },
      { id: 'show_controls', kind: 'toggle', label: 'إظهار أزرار التنقل' },
      { id: 'autoplay', kind: 'toggle', label: 'تشغيل تلقائي' },
      { id: 'loop', kind: 'toggle', label: 'تكرار لا نهائي' },
    ],
    defaults: { title: 'منتجات متحركة', products: { source: 'latest' }, limit: 8, display_all_url: '' },
  },
  'store-features': {
    title: 'مميزات المتجر', icon: 'sicon-award-ribbon', feature: 'component-store-features',
    fields: [{ id: 'features', kind: 'collection', label: 'المميزات', itemLabel: 'ميزة', max: 8, fields: [{ id: 'icon', kind: 'icon', label: 'الأيقونة' }, { id: 'title', kind: 'text', label: 'العنوان' }, { id: 'description', kind: 'text', label: 'الوصف' }] }],
    defaults: { features: [{ icon: 'sicon-shipping-fast', title: 'شحن سريع', description: 'استلم طلبك في وقت قياسي' }] },
  },
  youtube: {
    title: 'فيديو يوتيوب', icon: 'sicon-youtube', feature: 'component-youtube',
    fields: [{ id: 'youtube_id', kind: 'text', label: 'معرّف الفيديو', description: 'الجزء بعد ‎v=‎ في رابط يوتيوب — مثال: dQw4w9WgXcQ', placeholder: 'dQw4w9WgXcQ' }],
    defaults: { youtube_id: '' },
  },
  'parallax-background': {
    title: 'صورة بتأثير المنظور', icon: 'sicon-image', feature: 'component-parallax-background',
    fields: [
      { id: 'image', kind: 'image-object', label: 'صورة الخلفية' },
      { id: 'title', kind: 'text', label: 'العنوان' },
      { id: 'link_text', kind: 'text', label: 'نص الزر' },
      { id: 'url', kind: 'url', label: 'رابط الزر' },
      { id: 'is_opacity', kind: 'toggle', label: 'طبقة تعتيم فوق الصورة' },
    ],
    defaults: { image: { url: '' }, title: '', link_text: '', url: '', is_opacity: false },
  },
  testimonial: {
    title: 'آراء العملاء', icon: 'sicon-chat-bubbles', feature: 'component-testimonials',
    fields: [
      { id: 'type', kind: 'select', label: 'نوع التقييمات', options: [{ value: 'all', label: 'الكل' }, { value: 'store', label: 'تقييمات المتجر' }, { value: 'products', label: 'تقييمات المنتجات' }] },
      { id: 'sort', kind: 'select', label: 'الترتيب', options: [{ value: 'latest', label: 'الأحدث' }, { value: 'top_rating', label: 'الأعلى تقييمًا' }, { value: 'random', label: 'عشوائي' }] },
      { id: 'limit', kind: 'number', label: 'العدد', min: 1, max: 30 },
      { id: 'hide_customer_info', kind: 'toggle', label: 'إخفاء بيانات العميل' },
      { id: 'display_all_url', kind: 'url', label: 'رابط «عرض الكل»' },
    ],
    defaults: { type: 'store', sort: 'latest', limit: 10, hide_customer_info: false },
  },
  'featured-products:style1': { title: 'منتجات مميزة (1)', icon: 'sicon-star2', fields: [] },
  'featured-products:style2': { title: 'منتجات مميزة (2)', icon: 'sicon-star2', fields: [] },
  'featured-products:style3': { title: 'منتجات مميزة (3)', icon: 'sicon-star2', fields: [] },
  'bundle-component': { title: 'باقة منتجات', icon: 'sicon-gift', fields: [] },
};

export function componentFor(path) {
  return (ED.schema?.components || []).find((c) => bare(c.path) === bare(path)) || null;
}
export function blockMeta(path) {
  const c = componentFor(path);
  if (c) {
    const defaults = clone(ED.schema.blockDefaults?.[c.path] ?? ED.schema.componentDefaults?.[c.path] ?? {});
    return { kind: 'custom', path: bare(c.path), title: stripHtml(tr(c.titles, 'ar')) || stripHtml(tr(c.title, 'ar')) || bare(path), icon: c.icon || 'sicon-puzzle', image: c.image || null, fields: c.fields || [], defaults };
  }
  const b = BUILTINS[bare(path)];
  if (b) return { kind: 'builtin', path: bare(path), title: b.title, icon: b.icon, image: null, fields: b.fields, defaults: clone(b.defaults || {}), feature: b.feature };
  return { kind: 'unknown', path: bare(path), title: bare(path), icon: 'sicon-puzzle', image: null, fields: [], defaults: {} };
}
const blockTitle = (b) => {
  const meta = blockMeta(b.path);
  const t = b.fields?.title;
  const own = typeof t === 'string' ? stripHtml(t) : isPlain(t) ? stripHtml(tr(t)) : '';
  return own && meta.kind !== 'unknown' ? `${meta.title} — ${own.slice(0, 40)}` : meta.title;
};

// ───────────────────────── الصفحات ─────────────────────────
export const allPages = () => ED.pages.flatMap((g) => g.pages);
export const pageMeta = (key = ED.page) => allPages().find((p) => p.key === key) || null;
export const pageLabel = (key = ED.page) => pageMeta(key)?.label || key;
/** نوع الصفحة ومعرّف عنصرها من مسار الإطار (بعد /ar|/en). */
export function detectPage(path) {
  const u = new URL(path, location.origin);
  const locale = localeInPath(u.pathname);
  const p = decodeURI(u.pathname).replace(locale ? new RegExp(`^/${locale}(?=/|$)`) : /^$/, '') || '/';
  for (const pg of allPages()) {
    if (pg.idPattern) {
      const m = new RegExp(pg.idPattern).exec(p + (u.search || ''));
      if (m) return { key: pg.key, id: m[1] };
    }
  }
  // قائمة المنتجات: الصفحة نفسها بمصادر مختلفة (?source=offers|latest|sales)
  if (/^\/products\/?$/.test(p)) {
    const bySource = { offers: 'offers', latest: 'latest', sales: 'most-sales' };
    return { key: bySource[u.searchParams.get('source')] || 'products', id: null };
  }
  const rules = [
    [/^\/?$/, 'home'], [/^\/blog\/author\//, 'author'], [/^\/blog\/.*\/a-\d+/, 'article'], [/^\/blog(\/|$)/, 'blog'],
    [/^\/brands\/\d+/, 'brand'], [/^\/brands\/?$/, 'brands'], [/^\/account\/orders/, 'orders'], [/^\/thankyou\//, 'thankyou'],
    [/^\/search/, 'search'],
  ];
  for (const [re, key] of rules) if (re.test(p)) return { key, id: null };
  const exact = allPages().find((pg) => pg.path && decodeURI(pg.path.split('?')[0]) === p);
  return exact ? { key: exact.key, id: null } : { key: 'other', id: null };
}
export function pageUrl(key, id) {
  const pm = pageMeta(key);
  if (!pm) return `/${ED.lang}`;
  if (pm.disabled || !pm.path) return null;
  const path = id ? entityPreviewPath(key, id) : pm.path;
  if (!path) return null;
  return `/${ED.lang}${path === '/' ? '' : path}`;
}

// ───────────────────────── الأهداف (رئيسية / موضع صفحة) ─────────────────────────
ED.layoutScope = 'type';
ED.hookSel = {}; // صفحة → hook المختار
export function currentHook() {
  const pm = pageMeta();
  if (!pm?.hooks?.length) return null;
  const sel = ED.hookSel[pm.key];
  return pm.hooks.some((x) => x.name === sel) ? sel : pm.hooks[0].name;
}
export function target() {
  if (ED.page === 'home') return { kind: 'home' };
  const pm = pageMeta();
  const hook = currentHook();
  if (!pm || !hook) return null;
  const entityKey = ED.entityId && pm.scope ? `${pm.scope}:${ED.entityId}` : null;
  return { kind: 'hook', hook, scopeParam: pm.scope, entityId: ED.entityId, entityKey, scope: ED.layoutScope === 'entity' && entityKey ? 'entity' : 'type' };
}
let blocksGeneration = 0;
const storeKey = (t) => `${blocksGeneration}#${ED.storeId}#${ED.lang}#${t.kind === 'home' ? 'home' : `${t.hook}#${t.entityKey || '-'}`}`;
function getList(s, t) {
  if (t.kind === 'home') return Array.isArray(s.home?.layout) ? s.home.layout : null;
  const e = s.hooks?.[t.hook];
  if (t.scope === 'entity') return Array.isArray(e?.entities?.[t.entityKey]) ? e.entities[t.entityKey] : null;
  return Array.isArray(e?.all) ? e.all : null;
}
function setList(s, t, list) {
  if (t.kind === 'home') { s.home = { enabled: true, layout: list }; return; }
  s.hooks ||= {};
  const e = (s.hooks[t.hook] ||= {});
  if (t.scope === 'entity') (e.entities ||= {})[t.entityKey] = list;
  else e.all = list;
}
const fromStore = (blocks) => (blocks || []).map((b, i) => {
  const { path, key, position, __dev_id, ...fields } = b;
  return { id: `store-${i}`, path: bare(path), fields };
});
/** الكتل الفعّالة للهدف ومصدرها: local | inherit (أساس النوع لعنصر بلا تخصيص) | store | loading */
export function effective(t) {
  const own = getList(ED.state, t);
  if (own) return { blocks: own, source: 'local' };
  if (t.kind === 'hook' && t.scope === 'entity') {
    const all = getList(ED.state, { ...t, scope: 'type' });
    if (all) return { blocks: all, source: 'inherit' };
  }
  const sb = ED.storeBlocks[storeKey(t)];
  if (!sb) { loadStoreBlocks(t); return { blocks: [], source: 'loading' }; }
  return { blocks: sb, source: 'store' };
}
const loading = new Set();
async function loadStoreBlocks(t) {
  const key = storeKey(t), storeId = ED.storeId, lang = ED.lang, generation = blocksGeneration;
  const current = () => ED.storeId === storeId && ED.lang === lang && blocksGeneration === generation;
  if (loading.has(key)) return;
  loading.add(key);
  try {
    const q = new URLSearchParams({ lang });
    if (t.kind === 'hook') { q.set('hooks', t.hook); if (t.entityId && t.scopeParam) q.set(t.scopeParam, t.entityId); }
    const r = await api(`/api-editor/store-blocks?${q}`);
    if (!current() || r.store_id !== storeId) return;
    ED.storeBlocks[key] = fromStore(r.blocks);
  } catch (err) {
    if (!current()) return;
    ED.storeBlocks[key] = [];
    toast('تعذر تحميل عناصر المتجر: ' + err.message, 'error');
  } finally {
    loading.delete(key);
    if (current()) rerender('home');
  }
}
export const invalidateStoreBlocks = () => { blocksGeneration++; loading.clear(); ED.storeBlocks = {}; entitySelectKey = ''; };

/** تعديل قائمة الهدف — يحوّل كتل المتجر/الأساس إلى تخطيط محلي عند أول تعديل (بصمت). */
function mutateList(t, fn, { key = null, render = ['home'] } = {}) {
  const eff = effective(t);
  if (eff.source === 'loading') { toast('لحظة — جارٍ تحميل عناصر المتجر…'); return false; }
  const materialized = eff.source !== 'local';
  commit((s) => {
    let list = getList(s, t);
    if (!list) list = clone(eff.blocks).map((b) => ({ ...b, id: randomId('b_', 6) }));
    fn(list);
    setList(s, t, list);
  }, { key, render });
  if (materialized && t.kind === 'home') $('#status-message').textContent = 'تحوّلت عناصر المتجر إلى تخطيط محلي للمعاينة (dev/data/home-layout.json)';
  return true;
}

// ───────────────────────── قائمة العناصر ─────────────────────────
function visibleIndex(blocks, idx) {
  let n = 0;
  for (let i = 0; i < idx; i++) if (blocks[i].visible !== false) n++;
  return blocks[idx]?.visible === false ? null : n;
}
export function renderLayoutList(list, t) {
  list.replaceChildren();
  const { blocks, source } = effective(t);
  if (source === 'loading') { list.append(h('p', { class: 'epanel__hint' }, 'جارٍ تحميل عناصر المتجر…')); return; }
  const scopeTag = `${storeKey(t)}:${t.scope || ''}`;
  const count = blocks.length;
  blocks.forEach((entry, idx) => {
    const visible = entry.visible !== false;
    const meta = blockMeta(entry.path);
    const vis = entry.fields?.channel_visibility;
    const devNote = vis && (vis.desktop === false || vis.mobile === false) ? (vis.desktop === false ? ' · مخفي على سطح المكتب' : ' · مخفي على الجوال') : '';
    const item = h('div', { class: 'element-item' + (visible ? '' : ' is-hidden-el'), 'data-idx': idx, 'data-entry-id': entry.id });
    // المقبض زر حقيقي: سحب بالفأرة/اللمس/القلم أو لوحة المفاتيح (مسافة/Enter ثم الأسهم) — js/sortable.js
    item.innerHTML = `
      <button type="button" class="el-drag-handle" title="اسحب للترتيب" aria-label="إعادة ترتيب «${esc(blockTitle(entry))}» — الموضع ${idx + 1} من ${count}"><i class="sicon-menu-vertical" aria-hidden="true"></i></button>
      <span class="element-item__icon"><i class="${esc(meta.icon)}" aria-hidden="true"></i></span>
      <div class="element-item__body">
        <div class="element-item__title">${esc(blockTitle(entry))}</div>
        <div class="element-item__path">${esc(entry.path)}${meta.kind === 'custom' ? '' : meta.kind === 'builtin' ? ' · مدمج' : ' · غير معروف'}${esc(devNote)}</div>
      </div>
      <div class="element-item__actions">
        <button class="el-act el-act--edit" title="تعديل الحقول"><i class="sicon-edit" aria-hidden="true"></i></button>
        <button class="el-act el-act--eye ${visible ? 'is-active' : ''}" title="${visible ? 'إخفاء' : 'إظهار'}"><i class="sicon-eye${visible ? '' : '-off'}" aria-hidden="true"></i></button>
        <button class="el-act el-act--copy" title="تكرار"><i class="sicon-stack" aria-hidden="true"></i></button>
        <button class="el-act el-act--danger" title="حذف"><i class="sicon-trash" aria-hidden="true"></i></button>
      </div>`;
    item.querySelectorAll('button[title]:not([aria-label])').forEach((b) => b.setAttribute('aria-label', b.title));
    item.querySelector('.el-act--edit').onclick = () => openComponentEditor(t, idx);
    item.querySelector('.el-act--eye').onclick = () => {
      if (mutateList(t, (l) => { if (l[idx].visible === false) delete l[idx].visible; else l[idx].visible = false; })) toast(visible ? 'تم إخفاء العنصر' : 'تم إظهار العنصر');
    };
    item.querySelector('.el-act--copy').onclick = () => {
      if (mutateList(t, (l) => l.splice(idx + 1, 0, { ...clone(l[idx]), id: randomId('b_', 6) }))) toast('تم تكرار العنصر ✓');
    };
    item.querySelector('.el-act--danger').onclick = async () => {
      if (!(await confirmDialog(`سيُحذف «${blockTitle(entry)}» من الصفحة (يمكن التراجع).`, { title: 'حذف العنصر؟', confirmLabel: 'حذف', danger: true }))) return;
      if (mutateList(t, (l) => l.splice(idx, 1))) toast('تم حذف العنصر');
    };
    const body = item.querySelector('.element-item__body');
    // الاسم المتاح = «تحرير:» (مخفي بصريًا) + النص المرئي نفسه ⇐ يطابق ما يقوله مستخدم التحكم الصوتي (WCAG 2.5.3)
    body.tabIndex = 0; body.setAttribute('role', 'button'); body.prepend(h('span', { class: 'sr-only' }, 'تحرير: ')); body.title = blockTitle(entry);
    body.onclick = () => openComponentEditor(t, idx);
    body.onkeydown = (event) => { if (['Enter', ' '].includes(event.key)) { event.preventDefault(); openComponentEditor(t, idx); } };
    list.appendChild(item);
  });
  // ترتيب بالسحب (فأرة/لمس/قلم) أو لوحة المفاتيح مع إعلانات قارئ الشاشة. القائمة (#home-elements / #ps-blocks)
  // حاوية ثابتة تُعاد رسمها ⇒ makeSortable يحدّث الإعدادات فقط في الاستدعاءات اللاحقة.
  makeSortable(list, {
    group: `layout:${scopeTag}`,
    item: '.element-item',
    handle: '.el-drag-handle',
    label: (k) => blockTitle(blocks[k]),
    onMove: (from, to) => {
      if (mutateList(t, (l) => { const [m] = l.splice(from, 1); l.splice(to, 0, m); })) toast('تم تغيير ترتيب العناصر');
    },
  });
  return { blocks, source };
}

function renderHomeElements() {
  const t = { kind: 'home' };
  const res = renderLayoutList($('#home-elements'), t);
  const note = $('#home-source-note');
  const restore = $('#btn-home-restore');
  if (!res) { note.textContent = 'جارٍ تحميل عناصر المتجر…'; restore.classList.add('hidden'); return; }
  if (res.source === 'store') {
    note.innerHTML = `العناصر كما يرسلها المتجر (<code>component/list</code>) — ${res.blocks.length} عنصرًا. أي تعديل أو ترتيب أو إخفاء يحوّلها إلى تخطيط محلي للمعاينة.`;
    restore.classList.add('hidden');
  } else {
    note.innerHTML = `تخطيط محلي للمعاينة (<code>dev/data/home-layout.json</code>) يطغى على عناصر المتجر — ${res.blocks.length} عنصرًا. محرر سلة الرسمي يبقى مرجع التخطيط عند الرفع.`;
    restore.classList.remove('hidden');
  }
  if (!res.blocks.length) $('#home-elements').append(h('p', { class: 'epanel__hint' }, 'لا عناصر — اضغط «إضافة قسم جديد».'));
}

// ───────────────────────── هيكل الصفحات الأخرى ─────────────────────────
function renderPageStructure() {
  const other = ED.page !== 'home';
  const pm = pageMeta();
  $('#product-structure').classList.toggle('hidden', !other);
  $('#structure-box').classList.toggle('hidden', other);
  $('[data-panel="home"] .epanel__head h2').textContent = other ? `عناصر: ${pageLabel()}` : 'عناصر الصفحة الرئيسية';
  const ctxBox = $('#page-context-box');
  ctxBox.classList.toggle('hidden', !other || !pm?.scope || !pm?.hooks?.length);
  if (!other) return;
  $('#product-structure > summary').innerHTML = `<i class="sicon-layout-grid-rearrange" aria-hidden="true"></i> هيكل: ${esc(pageLabel())}`;
  const t = target();

  // نطاق التخطيط (أساس النوع / تخصيص العنصر)
  if (pm?.scope && t) {
    const scopeSel = $('#page-layout-scope');
    scopeSel.value = t.scope;
    scopeSel.options[1].disabled = !t.entityKey;
    const hasOverride = !!(t.entityKey && ED.state.hooks?.[t.hook]?.entities?.[t.entityKey]);
    $('#page-scope-reset').classList.toggle('hidden', !hasOverride);
    const eff = effective(t);
    const srcTxt = { local: t.scope === 'entity' ? 'تخصيص مستقل لهذا العنصر' : 'تخطيط أساسي محلي لكل صفحات النوع', inherit: 'يرث التخطيط الأساسي', store: 'أقسام المتجر كما هي', loading: '…' }[eff.source];
    $('#page-context-status').textContent = `${ED.entityName || (t.entityId ? '#' + t.entityId : pageLabel())} · ${srcTxt}`;
  }

  // العنصر المعاين
  const psField = $('#ps-product').closest('.ps-field');
  psField.classList.toggle('hidden', !pm?.entity);
  if (pm?.entity) fillEntitySelect(pm);

  // المناطق الثابتة (من قالب الثيم — للعرض فقط)
  const zones = $('#ps-zones');
  zones.replaceChildren();
  (pm?.zones || []).forEach((z) => {
    zones.append(h('div', { class: 'zone-row is-locked', title: 'منطقة ثابتة من قالب الثيم (app/) — تُعدَّل من الكود أو من خيارات التصميم' },
      h('i', { class: 'sicon-layout-grid-rearrange' }), h('span', { class: 'zone-row__title' }, z), h('i', { class: 'sicon-lock zone-row__lock', 'aria-hidden': 'true' })));
  });
  if (!pm?.zones?.length) zones.append(h('p', { class: 'epanel__hint' }, 'محتوى هذه الصفحة يأتي كاملًا من قالب الثيم.'));

  // مواضع الأقسام
  const hasHooks = !!pm?.hooks?.length;
  $('#ps-hook-box').classList.toggle('hidden', !hasHooks);
  $('#ps-no-hooks').classList.toggle('hidden', hasHooks);
  if (!hasHooks) return;
  const hookSel = $('#ps-hook');
  hookSel.replaceChildren(...pm.hooks.map((x) => h('option', { value: x.name, selected: x.name === t.hook }, x.label)));
  hookSel.onchange = () => { ED.hookSel[pm.key] = hookSel.value; renderPageStructure(); };
  $('#ps-src').textContent = t.hook;
  const res = renderLayoutList($('#ps-blocks'), t);
  if (res && !res.blocks.length) $('#ps-blocks').append(h('p', { class: 'epanel__hint' }, 'لا أقسام في هذا الموضع. أضف من المكتبة — تظهر في كل صفحات النوع، أو لهذا العنصر وحده عند اختيار «تخصيص العنصر المعاين».'));
}

let entitySelectKey = '';
async function fillEntitySelect(pm) {
  const select = $('#ps-product');
  const key = `${ED.status?.store_id}#${pm.entity}#${ED.lang}#${ED.entityId}`;
  if (entitySelectKey === key && select.options.length) return;
  entitySelectKey = key;
  select.replaceChildren(h('option', { value: ED.entityId || '' }, ED.entityId ? `#${ED.entityId} — جارٍ التحميل…` : 'جارٍ التحميل…'));
  try {
    const rows = (await loadEntities(pm.entity)).filter((row) => catalogPreviewId(pm.key, row));
    const previewId = (row) => catalogPreviewId(pm.key, row);
    if (entitySelectKey !== key) return;
    const opts = rows.slice(0, 200).map((r) => h('option', { value: previewId(r), selected: previewId(r) === String(ED.entityId) }, r.name || previewId(r)));
    if (ED.entityId && !rows.some((r) => previewId(r) === String(ED.entityId))) opts.unshift(h('option', { value: ED.entityId, selected: true }, `#${ED.entityId}`));
    select.replaceChildren(...opts);
    const cur = rows.find((r) => previewId(r) === String(ED.entityId));
    if (cur && ED.entityName !== cur.name) { ED.entityName = cur.name; renderPageStructure(); }
    select.onchange = async () => {
      await flush();
      const target = pageUrl(pm.key, select.value);
      if (target) loadFrame(target);
    };
  } catch {
    select.replaceChildren(h('option', { value: ED.entityId || '' }, ED.entityId ? `#${ED.entityId}` : '—'));
  }
}

// ───────────────────────── المكتبة ─────────────────────────
function libraryEntries() {
  const features = new Set(ED.theme?.features || []);
  const custom = (ED.schema?.components || []).map((c) => blockMeta(c.path));
  const builtin = Object.entries(BUILTINS).filter(([, b]) => b.feature && features.has(b.feature)).map(([p]) => blockMeta(p));
  return [...custom, ...builtin];
}
function componentPreviewSvg(path) {
  const p = String(path || '');
  const S = (inner) => `<svg viewBox="0 0 120 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${inner}</svg>`;
  const card = (x) => `<rect x="${x}" y="14" width="26" height="26" rx="4" fill="currentColor" opacity=".28"/><rect x="${x}" y="44" width="20" height="4" rx="2" fill="currentColor" opacity=".5"/><rect x="${x}" y="51" width="13" height="3.5" rx="1.75" fill="currentColor" opacity=".3"/>`;
  if (/slider|photos/.test(p)) return S(`<rect x="8" y="10" width="104" height="40" rx="6" fill="currentColor" opacity=".22"/><circle cx="52" cy="57" r="2.6" fill="currentColor" opacity=".6"/><circle cx="60" cy="57" r="2.6" fill="currentColor" opacity=".3"/><circle cx="68" cy="57" r="2.6" fill="currentColor" opacity=".3"/><path d="M16 30l6-6v12z" fill="currentColor" opacity=".55"/><path d="M104 30l-6-6v12z" fill="currentColor" opacity=".55"/>`);
  if (/banner|parallax/.test(p)) return S(`<rect x="8" y="14" width="104" height="36" rx="6" fill="currentColor" opacity=".22"/><rect x="16" y="24" width="44" height="6" rx="3" fill="currentColor" opacity=".6"/><rect x="16" y="34" width="30" height="4" rx="2" fill="currentColor" opacity=".35"/><rect x="80" y="30" width="24" height="10" rx="5" fill="currentColor" opacity=".5"/>`);
  if (/square/.test(p)) return S(`<rect x="14" y="12" width="42" height="40" rx="6" fill="currentColor" opacity=".26"/><rect x="64" y="12" width="42" height="40" rx="6" fill="currentColor" opacity=".16"/>`);
  if (/brands/.test(p)) return S([22, 48, 74, 100].map((x) => `<circle cx="${x}" cy="32" r="13" fill="currentColor" opacity=".24"/>`).join(''));
  if (/testimonial/.test(p)) return S(`<rect x="18" y="10" width="84" height="44" rx="8" fill="currentColor" opacity=".18"/><circle cx="34" cy="26" r="7" fill="currentColor" opacity=".5"/><rect x="46" y="21" width="40" height="4" rx="2" fill="currentColor" opacity=".5"/><rect x="46" y="29" width="28" height="3.5" rx="1.75" fill="currentColor" opacity=".3"/><rect x="28" y="40" width="64" height="3.5" rx="1.75" fill="currentColor" opacity=".35"/>`);
  if (/links/.test(p)) return S([14, 44, 74].map((x) => `<rect x="${x}" y="24" width="26" height="16" rx="8" fill="currentColor" opacity=".28"/>`).join(''));
  if (/features/.test(p)) return S([18, 50, 82].map((x) => `<rect x="${x}" y="16" width="22" height="22" rx="6" fill="currentColor" opacity=".26"/><rect x="${x + 2}" y="42" width="18" height="3.5" rx="1.75" fill="currentColor" opacity=".4"/>`).join(''));
  if (/youtube/.test(p)) return S(`<rect x="14" y="12" width="92" height="40" rx="6" fill="currentColor" opacity=".2"/><path d="M54 24l16 8-16 8z" fill="currentColor" opacity=".65"/>`);
  if (/blog/.test(p)) return S([12, 47, 82].map((x) => `<rect x="${x}" y="12" width="26" height="20" rx="4" fill="currentColor" opacity=".24"/><rect x="${x}" y="36" width="24" height="4" rx="2" fill="currentColor" opacity=".5"/><rect x="${x}" y="44" width="18" height="3.5" rx="1.75" fill="currentColor" opacity=".3"/>`).join(''));
  return S(card(12) + card(47) + card(82));
}
let libTarget = null;
function renderLibrary(filter = '') {
  const grid = $('#library-grid');
  grid.replaceChildren();
  const t = libTarget || target();
  const used = new Set((t ? effective(t).blocks : []).map((b) => bare(b.path)));
  const q = String(filter || '').trim().toLowerCase();
  const entries = libraryEntries().filter((e) => !q || e.title.toLowerCase().includes(q) || e.path.toLowerCase().includes(q));
  if (!entries.length) { grid.innerHTML = '<p class="epanel__hint col-span-full py-6 text-center">لا مكوّنات مطابقة لبحثك.</p>'; return; }
  for (const entry of entries) {
    const nFields = entry.fields.length;
    const el = h('button', { type: 'button', class: 'library-item' });
    el.innerHTML = `
      <span class="lib-prev">${componentPreviewSvg(entry.path)}${entry.image ? `<img class="lib-thumb" alt="" loading="lazy" src="${esc(entry.image)}">` : ''}</span>
      <span class="lib-ico"><i class="${esc(entry.icon)}" aria-hidden="true"></i></span>
      ${entry.kind === 'custom' ? '<span class="lib-star" title="مكوّن مخصص في الثيم"><i class="sicon-star" aria-hidden="true"></i></span>' : ''}
      <strong>${esc(entry.title)}</strong>
      <span class="lib-meta">
        <span class="lib-badge${entry.kind === 'custom' ? ' lib-badge--custom' : ''}">${entry.kind === 'custom' ? 'مخصص' : 'مدمج'}</span>
        <span class="lib-count">${nFields ? nFields + ' حقول' : 'بلا حقول'}</span>
        ${used.has(entry.path) ? '<span class="lib-used">مستخدم</span>' : ''}
      </span>`;
    el.title = entry.path;
    el.querySelector('.lib-thumb')?.addEventListener('error', (e) => e.target.remove()); // تبقى الـwireframe خلفها
    el.onclick = () => {
      if (!t) return;
      const fields = { ...clone(entry.defaults), channel_visibility: { desktop: true, mobile: true } };
      const ok = mutateList(t, (l) => l.push({ id: randomId('b_', 6), path: entry.path, fields }));
      if (!ok) return;
      sidebarPage('root');
      toast(`تمت إضافة "${entry.title}" إلى ${t.kind === 'home' ? 'الرئيسية' : pageLabel()} ✓`, 'success');
      requestAnimationFrame(() => $(`${t.kind === 'home' ? '#home-elements' : '#ps-blocks'} .element-item:last-of-type`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    };
    grid.appendChild(el);
  }
}
function openLibrary() {
  libTarget = target();
  if (!libTarget) return;
  const si = $('#library-search');
  si.value = '';
  $('#library-title').textContent = libTarget.kind === 'home' ? 'إضافة قسم للرئيسية' : `إضافة قسم — ${pageMeta()?.hooks?.find((x) => x.name === libTarget.hook)?.label || libTarget.hook}`;
  renderLibrary('');
  sidebarPage('library');
  setTimeout(() => si.focus(), 60);
}

// ───────────────────────── محرر العنصر ─────────────────────────
let CE = null; // { t, idx }
export function openComponentEditor(t, idx) {
  CE = { t, idx };
  renderComponentEditor();
  sidebarPage('component', '#ce-title');
  $('#ce-body').scrollTop = 0;
  if (t.kind === 'home') {
    const vi = visibleIndex(effective(t).blocks, idx);
    if (vi != null) postToFrame({ kind: 'focus-block', index: vi });
  }
}
function renderComponentEditor() {
  if (!CE) return;
  const { t, idx } = CE;
  const { blocks } = effective(t);
  const entry = blocks[idx];
  if (!entry) { CE = null; sidebarPage('root'); return; }
  const meta = blockMeta(entry.path);
  $('#ce-title').textContent = `تعديل: ${meta.title}`;
  $('#ce-icon').querySelector('i').className = meta.icon || 'sicon-puzzle';
  $('#ce-path').textContent = `${entry.path} · ${meta.kind === 'custom' ? 'مكوّن مخصص' : meta.kind === 'builtin' ? 'مكوّن مدمج في المحرك' : 'مكوّن غير معروف'}`;
  $('#btn-ce-reset').onclick = async () => {
    if (!(await confirmDialog('سيُفقد ما عدّلته في حقول هذا العنصر (يمكن التراجع).', { title: 'استعادة البيانات الافتراضية؟', confirmLabel: 'استعادة', danger: true }))) return;
    mutateList(t, (l) => { l[idx].fields = { ...clone(meta.defaults), channel_visibility: l[idx].fields?.channel_visibility || { desktop: true, mobile: true } }; }, { render: ['home', 'ce'] });
    toast('تمت استعادة البيانات الافتراضية ✓');
  };
  const body = $('#ce-body');
  const scroll = body.scrollTop;
  body.replaceChildren();
  for (const note of componentNotes(entry.path)) body.append(h('p', { class: 'epanel__hint ce-note' }, note));
  const onPatch = (patch, o) => {
    if (o?.silent) { renderComponentEditor(); return; }
    mutateList(t, (l) => {
      const f = (l[idx].fields ||= {});
      for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete f[k]; else f[k] = v; }
        // step: عملية بنيوية (إضافة/تكرار/حذف/ترتيب) = خطوة تراجع مستقلة لا تُدمج مع الكتابة المتتابعة
    }, { key: o?.step ? null : `ce:${storeKey(t)}:${idx}:${Object.keys(patch).join(',')}`, render: o?.rerender ? ['home', 'ce'] : ['home'] });
  };
  body.append(...renderFields(meta.fields, entry.fields || {}, onPatch, { compPath: meta.path, blockId: entry.id, blockSlot: `${storeKey(t)}:${idx}` }));
  if (!meta.fields.length) body.append(h('p', { class: 'epanel__hint' }, meta.kind === 'unknown'
    ? 'هذا المسار غير مسجّل في twilight.json ولا ضمن مكوّنات المحرك — لن يُعرض. احذفه أو سجّل المكوّن.'
    : 'هذا القالب يعتمد على بيانات المتجر، ولا يملك حقول إعداد مستقلة.'));
  body.append(deviceVisibility(t, idx, entry));
  body.scrollTop = scroll;
}

// الظهور حسب الجهاز — channel_visibility كما يرسلها المتجر ويقرؤها المحرك (s-hide-on-mobile/desktop).
function deviceVisibility(t, idx, entry) {
  const wrap = h('details', { class: 'adv-vis', open: true });
  wrap.append(h('summary', {}, h('i', { class: 'sicon-settings' }), ' إعدادات متقدمة — الظهور حسب الجهاز'));
  const cur = { desktop: true, mobile: true, ...(entry.fields?.channel_visibility || {}) };
  const chip = (key, txt, icon) => {
    const off = cur[key] === false;
    return h('button', { type: 'button', class: 'vis-chip' + (off ? ' is-off' : ''), onclick: () => {
      mutateList(t, (l) => { const f = (l[idx].fields ||= {}); f.channel_visibility = { ...cur, [key]: off }; }, { render: ['home', 'ce'] });
      toast(off ? `العنصر ظاهر في ${txt} ✓` : `سيُخفى العنصر في ${txt} — جرّب مقاس المعاينة`, 'success');
    } }, h('i', { class: icon }), ` ${txt} `, h('span', { class: 'vis-state' }, off ? 'مخفي' : 'ظاهر'));
  };
  wrap.append(h('div', { class: 'adv-vis__body' },
    h('div', { class: 'vis-chips' }, chip('desktop', 'نسخة سطح المكتب', 'sicon-computer'), chip('mobile', 'نسخة الجوال', 'sicon-iphone')),
    h('p', { class: 'epanel__hint' }, 'نفس حقل channel_visibility في component/list — المحرك يضيف s-hide-on-mobile / s-hide-on-desktop للعنصر.')));
  return wrap;
}

// ───────────────────────── التوصيل ─────────────────────────
renderers.home = () => { renderHomeElements(); renderPageStructure(); if (sidebar.view === 'library') renderLibrary($('#library-search').value); };
renderers.ce = () => { if (sidebar.view === 'component') renderComponentEditor(); };

export function wireHome({ openGroupSettings, gotoTab }) {
  onSidebarRoot(() => { CE = null; renderers.home(); });
  $('#btn-ce-back').onclick = () => { CE = null; renderers.home(); sidebarPage('root'); };
  $('#btn-add-element').onclick = openLibrary;
  $('#ps-add').onclick = openLibrary;
  $('#btn-close-library').onclick = () => sidebarPage('root');
  $('#library-search').addEventListener('input', (e) => renderLibrary(e.target.value));
  $('#btn-home-restore').onclick = async () => {
    if (!(await confirmDialog('سيُحذف التخطيط المحلي للرئيسية وتعود العناصر كما يرسلها المتجر (component/list). يمكن التراجع.', { title: 'الرجوع لعناصر المتجر؟', confirmLabel: 'الرجوع لعناصر المتجر' }))) return;
    commit((s) => { s.home = { enabled: false, layout: null }; }, { render: ['home'] });
    toast('عادت الرئيسية لعناصر المتجر');
  };
  $('#page-layout-scope').onchange = (e) => {
    const t = target();
    if (e.target.value === 'entity' && t?.entityKey) {
      ED.layoutScope = 'entity';
      const tt = target();
      if (!getList(ED.state, tt)) {
        const base = effective({ ...tt, scope: 'type' });
        if (base.source === 'loading') { toast('لحظة — جارٍ تحميل الأقسام…'); ED.layoutScope = 'type'; renderPageStructure(); return; }
        commit((s) => setList(s, tt, clone(base.blocks).map((b) => ({ ...b, id: randomId('b_', 6) }))), { render: ['home'] });
        toast('أُنشئ تخصيص مستقل لهذا العنصر — يبدأ من التخطيط الأساسي');
      } else renderPageStructure();
    } else { ED.layoutScope = 'type'; renderPageStructure(); }
  };
  $('#page-scope-reset').onclick = async () => {
    const t = target();
    if (!t?.entityKey || !(await confirmDialog('يعود هذا العنصر إلى التخطيط الأساسي للصفحة.', { title: 'إزالة التخصيص؟', confirmLabel: 'إزالة التخصيص', danger: true }))) return;
    commit((s) => {
      const e = s.hooks?.[t.hook];
      if (e?.entities) { delete e.entities[t.entityKey]; if (!Object.keys(e.entities).length) delete e.entities; }
      if (e && !e.all && !e.entities) delete s.hooks[t.hook];
    }, { render: ['home'] });
    ED.layoutScope = 'type';
    renderPageStructure();
  };
  // اختصارات الهيكل (مشتركة بين لوحتي الرئيسية والصفحات الأخرى) — كما في محرر Twig
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-save-panel]')) { save(); return; }
    const item = e.target.closest('[data-struct]');
    if (!item) return;
    const kind = item.dataset.struct;
    const map = {
      header: [/هيدر|ترويسة|رأس|أعلى/, 'إعدادات الترويسة'],
      support: [/أسفل|تذييل|فوتر/, 'إعدادات التذييل'],
      product: [/صفحة المنتج|المنتج/, 'خيارات صفحة المنتج'],
      groups: [/^$a/, 'كل مجموعات الإعدادات'],
    }[kind];
    if (map) { openGroupSettings(map[0], map[1]); return; }
    if (kind === 'footer-menus') { gotoTab('menus'); toast('قوائم التذييل في لوحة القوائم'); return; }
    if (kind === 'social' || kind === 'contacts') {
      gotoTab('design');
      setTimeout(() => $(kind === 'social' ? '#branding-social' : '#branding-contacts')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 300);
      toast(kind === 'social' ? 'حسابات التواصل في لوحة الهوية' : 'قنوات الدعم في لوحة الهوية');
      return;
    }
    if (kind === 'badge') { toast('شهادة مركز الأعمال تُدار من لوحة سلة (بيانات المتجر الرسمية) — تعرضها التذييل تلقائيًا من store/settings'); return; }
    if (kind === 'apps') {
      const a = ED.storeInfo?.apps || {};
      toast(`روابط تطبيق المتجر (${Object.keys(a).length}) من بيانات المتجر — أيقونات التذييل تعرضها تلقائيًا`);
    }
  });
}
