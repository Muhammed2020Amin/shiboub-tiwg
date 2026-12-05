import { connectStudioEvents } from '/__studio/client/event-connection.js';
import { localeInPath, withLocale, routeLocale, pickStoreLocale } from '/__studio/client/locales.js';
// إطار المحرر: الشريط العلوي (الصفحات/الأجهزة/المصدر الحي/API/التوافق/السمات/التراجع/الحفظ)، تبويبات الشريط
// الجانبي، التخاطب مع الإطار، أحداث الخادم (SSE)، ونوافذ اتصال سلة وفحص التوافق — كما في محرر Twig،
// مع تحويل أزرار Twig الخاصة (webpack build/live-config/التوكن) إلى ما يقابلها في استوديو React.
import { $, $$, h, esc, ED, MSG, api, toast, frame, loadFrame, withDraft, postToFrame, flush, save, undo, redo, discard, isDirty, clone, rerender, updateStatus, commit, labelRow, rememberStoreSession, restoreStoreSession, adoptExternalSaved } from './core.js';
import { confirmDialog } from './dialogs.js';
import { sidebar, sidebarPage, setSidebarCollapsed } from './sidebar.js';
import { detectPage, pageMeta, pageLabel, pageUrl, invalidateStoreBlocks } from './home.js';
import { loadStoreMenus } from './menus.js';
import { bumpHot, setHotState, syncPreviewPreferences, paintLangRadios } from './panels.js';
import { clearEntityCache, closePicker } from './fields.js';
import { wireDevice } from './device.js';

// ───────────────────────── التبويبات ─────────────────────────
export function gotoTab(tab) { $(`.etab[data-tab="${tab}"]`)?.click(); }
function wireTabs() {
  $$('#editor-tabs .etab').forEach((tab) => {
    const panel = $('[data-panel="' + tab.dataset.tab + '"]');
    panel.id = 'panel-' + tab.dataset.tab;
    tab.setAttribute('aria-controls', panel.id);
    tab.setAttribute('aria-pressed', String(tab.classList.contains('is-active')));
    tab.onclick = () => {
      if (sidebar.view === 'catalog') closePicker();
      sidebarPage('root');
      setSidebarCollapsed(false);
      $$('#editor-tabs .etab').forEach((t) => { t.classList.toggle('is-active', t === tab); t.setAttribute('aria-pressed', String(t === tab)); });
      $$('.epanel').forEach((p) => p.classList.toggle('is-active', p.dataset.panel === tab.dataset.tab));
      if (tab.dataset.tab === 'states') rerender('stats');
      try { sessionStorage.setItem('ed-tab', tab.dataset.tab); } catch {}
    };
  });
  const last = sessionStorage.getItem('ed-tab');
  if (last && last !== 'home') gotoTab(last);
}

// ───────────────────────── الصفحات ─────────────────────────
// قائمة الصفحات فارغة = فشل جلبها عند الإقلاع (كان الخطأ يُبتلع فتبقى القائمة فارغة طوال الجلسة)
// أو فُتحت قبل اكتماله — نعيد المحاولة عند الفتح مع رسالة تحميل/خطأ وزر إعادة.
let pagesLoading = null, pagesGeneration = 0;
function invalidatePagesList() { ED.pages = []; pagesGeneration++; pagesLoading = null; }
function loadPagesList({ fresh = false } = {}) {
  if (pagesLoading) return pagesLoading;
  const generation = pagesGeneration, lang = ED.lang, storeId = ED.status?.store_id;
  const task = api(`/api-editor/pages?lang=${encodeURIComponent(lang)}${fresh ? '&fresh=1' : ''}`)
    .then((r) => {
      if (generation !== pagesGeneration || lang !== ED.lang || (storeId && String(r.store_id) !== String(storeId))) return;
      ED.pages = r.groups || [];
    })
    .finally(() => { if (pagesLoading === task) pagesLoading = null; });
  pagesLoading = task;
  return task;
}
function renderPagesMenu() {
  const menu = $('#pages-dd-menu');
  if (!ED.pages.length) {
    menu.innerHTML = '<div class="pdd-group"><div class="pdd-group__title">جارٍ تحميل قائمة الصفحات…</div></div>';
    loadPagesList().then(
      () => { if (menu.classList.contains('is-open')) renderPagesMenu(); },
      (err) => {
        menu.innerHTML = '';
        const retry = h('button', { type: 'button', class: 'pdd-item', onclick: (e) => { e.stopPropagation(); renderPagesMenu(); } }, h('span', {}, 'إعادة المحاولة'));
        menu.append(h('div', { class: 'pdd-group' }, h('div', { class: 'pdd-group__title' }, `تعذّر تحميل قائمة الصفحات: ${err.message}`), h('div', { class: 'pdd-group__items' }, retry)));
      },
    );
    return;
  }
  menu.innerHTML = ED.pages.map((g) => `
    <div class="pdd-group">
      <div class="pdd-group__title">${esc(g.title)}</div>
      <div class="pdd-group__items">
        ${g.pages.map((p) => `<button class="pdd-item ${p.key === ED.page ? 'is-active' : ''}" data-page="${esc(p.key)}" role="menuitem" ${p.disabled ? `aria-disabled="true" title="${esc(p.reason)}"` : ''}><span>${esc(p.label)}${p.disabled ? ' <small style="opacity:.65">— غير متاحة</small>' : ''}</span>${p.hooks?.length ? '<i class="sicon-layout-grid-rearrange pdd-hooks" title="تدعم أقسامًا مضافة" aria-hidden="true"></i>' : ''}</button>`).join('')}
      </div>
    </div>`).join('');
  menu.querySelectorAll('.pdd-item').forEach((el) => { el.onclick = () => { navigateTo(el.dataset.page); closeMenu(); }; });
  menu.append(h('button', { type: 'button', class: 'pdd-item', onclick: (event) => {
    event.stopPropagation();
    invalidatePagesList();
    loadPagesList({ fresh: true }).catch(() => {});
    renderPagesMenu();
  } }, h('span', {}, 'تحديث بيانات الصفحات')));
}
function openMenu(focusFirst = false) {
  const menu = $('#pages-dd-menu');
  menu.style.setProperty('--pages-menu-top', $('.topbar').getBoundingClientRect().bottom + 8 + 'px');
  renderPagesMenu();
  menu.classList.add('is-open');
  $('#pages-dd-btn').setAttribute('aria-expanded', 'true');
  if (focusFirst) requestAnimationFrame(() => (menu.querySelector('.pdd-item.is-active') || menu.querySelector('.pdd-item'))?.focus({ preventScroll: false }));
  // النقر داخل إطار المعاينة لا يصل لمستند المحرر: نستمع في مستند الإطار نفسه (نفس الأصل) مرة واحدة
  try { $('#preview-frame').contentWindow?.addEventListener('pointerdown', () => closeMenu(), { once: true }); } catch {}
}
function closeMenu(returnFocus = false) {
  const menu = $('#pages-dd-menu');
  if (!menu.classList.contains('is-open')) return;
  if (returnFocus || menu.contains(document.activeElement)) $('#pages-dd-btn').focus({ preventScroll: true });
  menu.classList.remove('is-open');
  $('#pages-dd-btn').setAttribute('aria-expanded', 'false');
}
export async function navigateTo(key) {
  const pm = pageMeta(key);
  const target = pageUrl(key);
  if (!target || pm?.disabled) { toast(pm?.reason || 'لا توجد عينة متاحة لهذه الصفحة', 'warn'); return; }
  if (sidebar.view === 'catalog') closePicker();
  sidebarPage('root');
  $('#status-message').textContent = `جارٍ تحميل: ${pageLabel(key)}`;
  ED.pendingPage = key; // الصفحة التي اختارها المستخدم (لحسم الصفحات المتكافئة بعد تحويلات المحرك)
  await flush();
  loadFrame(target);
}
function wirePages() {
  const btn = $('#pages-dd-btn');
  btn.onclick = (e) => { e.stopPropagation(); $('#pages-dd-menu').classList.contains('is-open') ? closeMenu() : openMenu(); };
  document.addEventListener('click', (e) => { if (!$('#pages-dd-menu').contains(e.target)) closeMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  // فتح القائمة من لوحة المفاتيح يضع التركيز على الصفحة الحالية
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openMenu(true); }
  });
  btn.addEventListener('click', (e) => { if (e.detail === 0 && $('#pages-dd-menu').classList.contains('is-open')) openMenu(true); });
  $('#pages-dd-menu').addEventListener('keydown', (e) => {
    const items = [...$('#pages-dd-menu').querySelectorAll('.pdd-item')];
    const i = items.indexOf(document.activeElement);
    const go = (n) => { e.preventDefault(); items[(n + items.length) % items.length]?.focus(); };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
    else if (e.key === 'Escape') { e.stopPropagation(); closeMenu(true); }
    else if (e.key === 'Tab') closeMenu();
  });
  window.addEventListener('blur', () => closeMenu()); // احتياط: انتقال التركيز لنافذة أخرى
}
/** يُستدعى مع كل رسالة location من الإطار: يحدد الصفحة والعنصر المعاين ويحدّث اللوحات. */
function onFrameLocation(rawPath, dark) {
  // على localhost يحوّل المحرك كل مسار إلى /dev-<username>/… (اصطلاحه للتطوير المحلي، وهو المضيف الذي تثق به
  // نافذة الدخول الحقيقية accounts.salla.com) — نطبّعه هنا مرة واحدة فتعمل اللغة والكشف وكل اللوحات كما هي.
  const stripped = String(rawPath || '/').replace(/^\/dev-[a-z0-9]+(?=[/?#]|$)/i, '');
  const path = stripped.startsWith('/') ? stripped : `/${stripped}`;
  ED.path = path;
  $('#frame-loading').hidden = true;
  // path يشمل الاستعلام (/en?intended_to=…، /en/products?source=…): الحد بعد رمز اللغة قد يكون ? أو #
  // (كان (\/|$) فيُقرأ أي مسار إنجليزي باستعلام عربيًا وتنقلب لغة المحرر بصمت)
  const lang = localeInPath(path) || ED.lang;
  const langChanged = lang !== ED.lang;
  if (langChanged) { ED.lang = lang; paintLangRadios(); invalidatePagesList(); loadPagesList().catch(() => {}); }
  let { key, id } = detectPage(path);
  // «كل المنتجات» = /products ← يحوّله المحرك إلى ?source=latest؛ نبقي اختيار المستخدم بدل قفز التسمية
  if (key === 'latest' && (ED.pendingPage === 'products' || (!ED.pendingPage && ED.page === 'products'))) key = 'products';
  ED.pendingPage = null;
  const changed = key !== ED.page || String(id ?? '') !== String(ED.entityId ?? '');
  ED.page = key;
  if (changed) {
    ED.entityId = id;
    ED.entityName = null;
    const pm = pageMeta(key);
    const ek = id && pm?.scope ? `${pm.scope}:${id}` : null;
    ED.layoutScope = ek && pm.hooks?.some((x) => ED.state.hooks?.[x.name]?.entities?.[ek]) ? 'entity' : 'type';
  }
  $('#pages-dd-label').textContent = key === 'other' ? 'صفحة أخرى' : pageLabel(key);
  $('#status-page').textContent = key;
  $('#status-message').textContent = `معاينة: ${key === 'other' ? path : pageLabel(key)}`;
  if (typeof dark === 'boolean') paintDarkBtn(dark);
  if (changed || langChanged) rerender('home', ...(langChanged ? ['menus'] : []));
}

// ───────────────────────── اللغة ─────────────────────────
export async function setLang(lang) {
  if (!routeLocale(lang) || (ED.languages.length && !ED.languages.some((row) => row.code === lang && row.supported))) { toast('هذه اللغة غير متاحة للمعاينة في المتجر أو المحرك', 'warn'); return; }
  if (lang === ED.lang) return;
  ED.lang = lang;
  invalidatePagesList();
  loadPagesList().catch(() => {});
  paintLangRadios();
  await flush();
  const target = withLocale(ED.path, lang, location.origin);
  loadFrame(target || `/${lang}`);
  loadStoreMenus();
  rerender('home', 'menus');
}

// ───────────────────────── الإطار ─────────────────────────
function paintDarkBtn(dark) {
  ED.previewDark = dark;
  const b = $('#btn-dark');
  b.setAttribute('aria-pressed', String(dark));
  b.classList.toggle('is-active', dark);
  b.querySelector('i').className = dark ? 'sicon-sun' : 'sicon-moon';
}
let applyingApiConfig = false;
function wireFrameMessages() {
  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin || event.source !== frame().contentWindow || event.data?.type !== MSG) return;
    if (applyingApiConfig) return; // Ignore late messages from the previous store's document.
    const m = event.data.message || {};
    if (m.store_id && m.store_id !== ED.storeId) return;
    if (m.draftId && m.draftId !== ED.draftId) return;
    if (m.kind === 'location' || m.kind === 'ready') {
      onFrameLocation(m.path, m.dark);
      if (m.kind === 'ready') {
        syncPreviewPreferences();
        // A write acknowledged during navigation may have messaged the old document.
        postToFrame({ kind: 'refresh', store_id: ED.storeId, draftId: ED.draftId });
      }
    } else if (m.kind === 'refreshed') {
      ED.previewError = null; updateStatus();
      $('#status-message').textContent = `حُدّثت المعاينة في مكانها (${m.ms}ms)`;
    } else if (m.kind === 'refresh-error') {
      ED.previewError = 'تعذر تحديث المعاينة؛ حاول مجددًا من زر تحديث المعاينة';
      updateStatus(ED.previewError);
      toast(ED.previewError, 'error');
    } else if (m.kind === 'color-mode') {
      paintDarkBtn(!!m.dark);
    }
  });
  frame().addEventListener('load', () => { $('#frame-loading').hidden = true; syncPreviewPreferences(); });
}

// ───────────────────────── سمة المحرر ─────────────────────────
function wireChromeTheme() {
  const btn = $('#btn-ed-theme');
  const root = document.documentElement;
  const KEY = 'ed-chrome-theme';
  const paint = () => {
    const dark = root.getAttribute('data-ed-theme') !== 'light';
    btn.querySelector('i').className = dark ? 'sicon-cloud-day' : 'sicon-cloud-night';
    btn.setAttribute('aria-pressed', String(!dark));
    btn.title = dark ? 'سمة المحرر: ليلية — اضغط للتحويل إلى الفاتحة' : 'سمة المحرر: فاتحة — اضغط للتحويل إلى الليلية';
    // لون شريط المتصفح/النظام يتبع سمة المحرر (لون الشريط العلوي)
    const panel = getComputedStyle(root).getPropertyValue('--color-ed-panel').trim(); // رمز @theme (rgb(...))
    if (panel) document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', panel));
  };
  btn.onclick = () => {
    const next = root.getAttribute('data-ed-theme') === 'light' ? 'dark' : 'light';
    root.setAttribute('data-ed-theme', next);
    try { localStorage.setItem(KEY, next); } catch {}
    paint();
    toast(next === 'dark' ? 'سمة المحرر: ليلية 🌙' : 'سمة المحرر: فاتحة ☀️');
  };
  try {
    if (!localStorage.getItem(KEY) && window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => {
        if (localStorage.getItem(KEY)) return;
        root.setAttribute('data-ed-theme', e.matches ? 'light' : 'dark');
        paint();
      });
    }
  } catch {}
  paint();
}

// ───────────────────────── المصدر الحي + نافذة API ─────────────────────────
const MODE_LABEL = { mock: 'محلي بلا اتصال (محاكاة)', live: 'متجر سلة حي — حقيقي', record: 'تسجيل من سلة — حقيقي' };
const SYNC_LABEL = { idle: 'لم تتم مزامنة', running: 'جارية…', done: 'اكتملت', partial: 'اكتملت جزئيًا', failed: 'فشلت', restored: 'استُرجعت نسخة', interrupted: 'انقطعت' };
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
export function paintLiveBadge() {
  const st = ED.status || {};
  const b = $('#live-badge');
  const t = $('#live-badge-text');
  const sync = !st.sync?.store_id || st.sync.store_id === String(st.store_id) ? st.sync || {} : {};
  const up = st.upstream || {};
  b.classList.remove('is-live', 'is-mock', 'is-syncing');
  if (sync.state === 'running') {
    b.classList.add('is-syncing');
    t.textContent = `مزامنة ${sync.done || 0}/${sync.total || '…'}`;
  } else if (st.mode === 'mock') {
    b.classList.add('is-mock');
    t.textContent = `محاكاة · ${st.fixtures ?? 0}`;
  } else {
    b.classList.add(up.state === 'down' ? 'is-mock' : 'is-live');
    t.textContent = up.state === 'down' ? 'سلة غير متاحة — محلي' : `${st.mode === 'record' ? 'تسجيل' : 'سلة حي'}${sync.store_name ? ' · ' + sync.store_name : ''}`;
  }
  b.title = st.mode === 'mock'
    ? 'وضع المحاكاة — اضغط لمزامنة البيانات المحلية مع متجر سلة'
    : `${MODE_LABEL[st.mode] || st.mode} — المتجر ${st.store_id || '—'} · ${up.state === 'up' ? `متصل (${up.latency_ms ?? '—'}ms)` : up.state === 'down' ? `غير متاح: ${up.reason || ''}` : 'لم يُفحص'} — اضغط للمزامنة`;
  $('#status-twilight').textContent = `${MODE_LABEL[st.mode] || '—'} · Node ${st.node || ''}`;
}
export async function refreshStatus() {
  try { ED.status = await api('/api-studio/status'); } catch { /* يبقى السابق */ }
  paintLiveBadge();
  if (!$('#api-overlay').classList.contains('hidden')) paintApiSync();
}
async function startSync() {
  if (ED.status?.sync?.state === 'running') { openApi(); return; }
  try {
    await api('/api-studio/sync', { method: 'POST' });
    toast('بدأت المزامنة مع متجر سلة — تُحفظ الردود محليًا (نسخة احتياطية تلقائية)');
    await refreshStatus();
  } catch (err) { toast('تعذرت المزامنة: ' + err.message, 'error'); }
}
const setApiStatus = (txt, kind = '') => { const el = $('#api-status'); el.textContent = txt; el.className = 'api-status' + (kind ? ' is-' + kind : ''); };
function paintApiSync() {
  const st = ED.status || {};
  const sy = st.sync || { state: 'idle' };
  const box = $('#api-sync');
  const pct = sy.total ? Math.round((100 * (sy.done || 0)) / sy.total) : 0;
  box.innerHTML = `
    ${sy.store_id && sy.store_id !== String(st.store_id) ? `<p class="epanel__hint">آخر مزامنة تخص المتجر ${esc(sy.store_id)}، وليست المتجر المحدد حاليًا.</p>` : ''}
    <div class="stat-line"><span>المزامنة</span><b>${esc(SYNC_LABEL[sy.state] || sy.state)}${sy.finished_at ? ' · ' + esc(fmtTime(sy.finished_at)) : ''}</b></div>
    ${sy.state === 'running' || sy.total ? `<div class="sync-progress" role="progressbar" aria-label="تقدم المزامنة" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>` : ''}
    ${sy.state === 'running' ? `<p class="epanel__hint">${sy.phase === 'preparing' ? 'جارٍ التحقق من المتجر واكتشاف مساراته…' : ''} ${sy.done}/${sy.total} · ${esc(sy.current || '')} · حُفظ ${sy.saved} رد</p>` : ''}
    ${['done', 'partial', 'failed'].includes(sy.state) ? `<p class="epanel__hint">حُفظ ${sy.saved || 0} رد · نجاح ${sy.succeeded || 0} · حالات متوقعة ${sy.expected || 0} · صفحات فاشلة ${sy.failed_routes || 0} · الإجمالي ${sy.fixtures ?? st.fixtures} fixture</p>` : ''}
    ${sy.errors?.length ? `<details class="epanel__hint"><summary>أخطاء المزامنة (${sy.errors.length})</summary><ul>${sy.errors.map((row) => `<li>${esc(row.route || row.path || row.request || row.source || '')}: ${esc(row.error || row.status || row.code || '')}</li>`).join('')}</ul></details>` : ''}
    ${sy.results?.length ? `<details class="epanel__hint"><summary>نتائج الصفحات والتحويلات (${sy.results.length})</summary><ul>${sy.results.map((row) => `<li>${esc(row.route)} · ${esc(row.status || row.code || '')} · ${esc(row.outcome)} · ${esc(row.final_path || row.path || '')}${row.redirects?.length ? `<ul>${row.redirects.map((hop) => `<li>${esc(hop.status)}: ${esc(hop.from)} → ${esc(hop.to)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</ul></details>` : ''}
    ${sy.warnings?.length ? `<details class="epanel__hint"><summary>قيود التغطية (${sy.warnings.length})</summary><ul>${sy.warnings.map((row) => `<li>${esc(row.message || row.code || '')}${row.lang ? ` (${esc(row.lang)})` : ''}</li>`).join('')}</ul></details>` : ''}
    ${sy.unavailable?.length ? `<p class="epanel__hint">أنواع صفحات مستبعدة/غير متاحة: ${sy.unavailable.length} — المزامنة لعينات المسارات وليست نسخة كاملة لكل منتجات وطلبات المتجر.</p>` : ''}
    ${sy.reason ? `<p class="epanel__hint text-ed-danger" role="alert">${esc(sy.reason)}</p>` : ''}
    <div class="stat-line"><span>fixtures محلية</span><b>${esc(st.fixtures ?? '—')}</b></div>`;
  const backups = ED.backups || [];
  if (backups.length) {
    const sel = h('select', { class: 't-select', id: 'api-backup' }, backups.map((b) => h('option', { value: b.id }, `${b.id} (${b.files} ملف)`)));
    box.append(labelRow(h('div', { class: 'setting-row', style: { flexWrap: 'wrap' } }, h('div', { class: 'setting-row__label' }, 'نسخة احتياطية للاسترجاع'), h('div', { style: { width: '100%' } }, sel))));
  }
  $('#btn-api-restore').disabled = !backups.length;
  $('#btn-api-sync').disabled = sy.state === 'running';
}
async function openApi() {
  $('#api-overlay').classList.remove('hidden');
  $('#btn-api').setAttribute('aria-pressed', 'true');
  setApiStatus('جارٍ قراءة الاتصال الحالي…');
  try {
    const [st, sy] = await Promise.all([api('/api-studio/status'), api('/api-studio/sync')]);
    ED.status = st;
    ED.backups = sy.backups || [];
    $$('input[name="api-mode"]').forEach((r) => { r.checked = r.value === st.mode; });
    $('#api-store-id').value = st.store_id || '';
    const up = st.upstream || {};
    setApiStatus(st.mode === 'mock'
      ? `الوضع الحالي: محاكاة محلية — ${st.fixtures} fixture (بدون اتصال)`
      : up.state === 'up' ? `متصل بسلة ✓ — المتجر ${st.store_id}${st.sync?.store_name ? ` «${st.sync.store_name}»` : ''} · ${up.latency_ms ?? '—'}ms`
        : up.state === 'down' ? `سلة غير متاحة (${up.reason || '—'}) — الطلبات تذهب للبيانات المحلية فورًا مع فحص دوري` : `${MODE_LABEL[st.mode]} — لم يُفحص الاتصال بعد`,
      st.mode === 'mock' ? 'warn' : up.state === 'down' ? 'err' : 'ok');
    paintApiSync();
    paintLiveBadge();
  } catch (err) { setApiStatus('تعذر قراءة الاتصال: ' + err.message, 'err'); }
}
function closeApi() { if (applyingApiConfig) return; $('#api-overlay').classList.add('hidden'); $('#btn-api').setAttribute('aria-pressed', 'false'); }
function wireApi() {
  $('#live-badge').onclick = startSync;
  $('#btn-api').onclick = openApi;
  $('#api-close').onclick = closeApi;
  $('#api-overlay').onclick = (e) => { if (e.target === $('#api-overlay')) closeApi(); };
  $('#btn-api-save').onclick = async () => {
    if (applyingApiConfig) return;
    const mode = $('input[name="api-mode"]:checked')?.value || 'mock';
    const storeId = $('#api-store-id').value.trim();
    if (!/^\d{1,20}$/.test(storeId) || !/[1-9]/.test(storeId)) { setApiStatus('معرّف المتجر أرقام فقط', 'err'); return; }
    const previousKey = ED.page;
    applyingApiConfig = true;
    $('#btn-api-save').disabled = true;
    $('#api-close').disabled = true;
    setApiStatus('جارٍ الحفظ والتطبيق…');
    let suspended = false;
    try {
      rememberStoreSession();
      const selected = await api('/api-studio/status');
      if (String(selected.store_id) === ED.storeId) await flush();
      // Stop the old storefront before changing its API context. No old-ID reload in the new store.
      await new Promise((resolve) => {
        frame().addEventListener('load', resolve, { once: true });
        frame().src = 'about:blank';
      });
      suspended = true;
      const config = await api('/api-studio/mode', { method: 'POST', body: { mode, ...(storeId ? { store_id: storeId } : {}) } });
      ED.status = { ...(ED.status || {}), store_id: config.storeId, mode: config.mode };
      invalidatePagesList();
      invalidateStoreBlocks(); clearEntityCache(); ED.storeMenus = {}; ED.storeInfo = null; ED.languages = []; ED.gallery = null; ED.sim = null;
      $('#gallery-overlay').classList.add('hidden');
      await restoreStoreSession(config.storeId);
      await reloadStoreData();
      rerender('all');
      await openApi();
      // The old entity ID belongs to the previous store; resolve the same page type anew.
      loadFrame(pageUrl(previousKey) || `/${ED.lang}`);
      toast(`الوضع الآن: ${MODE_LABEL[mode]}`, 'success');
    } catch (err) {
      if (suspended) loadFrame(`/${ED.lang}`);
      rememberStoreSession();
      setApiStatus('فشل الحفظ: ' + err.message, 'err');
    } finally {
      applyingApiConfig = false;
      $('#btn-api-save').disabled = false;
      $('#api-close').disabled = false;
    }
  };
  $('#btn-api-test').onclick = async () => {
    const b = $('#btn-api-test'); b.disabled = true;
    setApiStatus('جارٍ إرسال GET حقيقي لإعدادات المتجر…');
    try {
      const r = await api('/api-studio/live');
      const p = r.probe || {};
      const root = $('#live-test-results');
      root.replaceChildren(
        h('p', {}, `${p.ok ? '✓ استجابة سليمة' : '✗ فشل'} — HTTP ${p.status ?? '—'} · ${p.latency_ms ?? '—'}ms · المتجر ${p.store?.id ?? '—'}${p.store?.name ? ` «${p.store.name}»` : ''}`),
        h('p', {}, `حالة الاتصال: ${r.upstream?.state || '—'}${r.upstream?.reason ? ' — ' + r.upstream.reason : ''} · fixtures محلية: ${r.fixtures ?? '—'}`),
        h('p', {}, `مطابقة المتجر المضبوط: ${String(p.store?.id ?? '') === String(r.store_id ?? '') ? 'نعم' : 'لا'} (${r.store_id || '—'})`));
      $('#live-test-details').open = true;
      setApiStatus(p.ok ? `متصل ✓ — ${p.latency_ms}ms` : `تعذر الاتصال: ${r.upstream?.reason || p.reason || ''}`, p.ok ? 'ok' : 'err');
      ED.status = { ...(ED.status || {}), upstream: r.upstream };
      paintLiveBadge();
    } catch (err) { setApiStatus('خطأ الاختبار: ' + err.message, 'err'); }
    finally { b.disabled = false; }
  };
  $('#btn-api-sync').onclick = startSync;
  $('#btn-api-restore').onclick = async () => {
    const id = $('#api-backup')?.value;
    if (!id || !(await confirmDialog(`تُستبدل fixtures الحالية بمحتوى النسخة ${id}.`, { title: 'استرجاع نسخة احتياطية؟', confirmLabel: 'استرجاع', danger: true }))) return;
    try {
      await api('/api-studio/restore', { method: 'POST', body: { id } });
      invalidateStoreBlocks(); clearEntityCache(); ED.storeMenus = {};
      toast('استُرجعت النسخة ✓', 'success');
      await openApi();
      loadFrame(ED.path);
    } catch (err) { setApiStatus('فشل الاسترجاع: ' + err.message, 'err'); }
  };
}

// ───────────────────────── فحص التوافق ─────────────────────────
async function runCompat() {
  const ov = $('#compat-overlay');
  const list = $('#compat-list');
  const foot = $('#compat-foot');
  const btn = $('#btn-compat');
  ov.classList.remove('hidden');
  btn.setAttribute('aria-pressed', 'true');
  btn.classList.add('is-busy');
  list.innerHTML = '<li class="compat-row is-busy"><i class="sicon-sync" aria-hidden="true"></i> جارٍ الفحص (فحص manifest الرسمي من المحرك + الكود + الحالة)…</li>';
  foot.textContent = '';
  try {
    const r = await api('/api-editor/compat');
    list.replaceChildren(...r.checks.map((c) => h('li', { class: 'compat-row ' + (c.ok ? 'is-ok' : 'is-warn') },
      h('i', { class: c.ok ? 'sicon-check-circle' : 'sicon-alert' }),
      h('div', { class: 'compat-row__body' },
        h('strong', {}, c.title),
        c.issues?.length ? h('ul', { class: 'compat-issues' }, c.issues.map((x) => h('li', {}, typeof x === 'string' ? x : JSON.stringify(x)))) : h('span', { class: 'compat-ok' }, 'سليم'),
        c.docs ? h('a', { href: c.docs, target: '_blank', rel: 'noopener noreferrer', class: 'compat-docs' }, 'المرجع') : null))));
    const bad = r.checks.filter((c) => !c.ok && !c.warnOnly).length;
    foot.textContent = `${r.checks.length - r.checks.filter((c) => !c.ok).length}/${r.checks.length} سليم${r.warnings ? ` · ${r.warnings} تنبيه` : ''}${bad ? ` · ${bad} مشكلة تمنع الرفع` : ' — جاهز للرفع إلى سلة'} · ${fmtTime(r.at)}`;
    foot.className = 'compat-foot ' + (bad ? 'is-warn' : 'is-ok');
  } catch (err) {
    list.innerHTML = `<li class="compat-row is-warn"><i class="sicon-alert" aria-hidden="true"></i> تعذر الفحص: ${esc(err.message)}</li>`;
  } finally { btn.classList.remove('is-busy'); }
}
function closeCompat() { $('#compat-overlay').classList.add('hidden'); $('#btn-compat').setAttribute('aria-pressed', 'false'); }

// ───────────────────────── التصدير/الاستيراد/إعادة التعيين ─────────────────────────
function exportSettings() {
  const blob = new Blob([JSON.stringify({ version: 2, store_id: ED.storeId, exportedAt: new Date().toISOString(), theme: ED.theme?.name, state: ED.state }, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `studio-theme-state-${ED.storeId}-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('تم تصدير الحالة الحالية (مع المسودة) ✓', 'success');
}
function importSettings(file) {
  const rd = new FileReader();
  rd.onload = async () => {
    try {
      const j = JSON.parse(String(rd.result));
      if (j.store_id && String(j.store_id) !== ED.storeId && !(await confirmDialog('هذا الملف يخص متجرًا آخر. هل تريد نسخه إلى مسودة المتجر الحالي؟', { title: 'نسخ تخصيصات بين متجرين', confirmLabel: 'نسخ إلى المتجر الحالي' }))) return;
      const st = j.state || j;
      if (!st || typeof st !== 'object' || Array.isArray(st)) throw new Error('ملف غير صالح');
      const known = ['settings', 'color', 'font', 'customization', 'home', 'hooks', 'menus', 'store'];
      if (!known.some((k) => k in st)) throw new Error('لا يحتوي على حالة محرر');
      commit((s) => { for (const k of known) if (k in st) s[k] = clone(st[k]); }, { render: ['all'] });
      flush();
      toast('استُورد الملف إلى المسودة — راجع ثم احفظ', 'success');
    } catch (err) { toast('فشل الاستيراد: ' + err.message, 'error'); }
  };
  rd.readAsText(file);
}
async function resetDefaults() {
  if (!(await confirmDialog('تُمسح الإعدادات والألوان والخط والكود المخصص وتخطيطات الرئيسية والصفحات المحفوظة (تبقى القوائم والهوية).', { title: 'إعادة تعيين الافتراضيات؟', confirmLabel: 'إعادة التعيين', danger: true }))) return;
  try {
    await api('/api-editor/reset', { method: 'POST', body: { settings: true, layout: true } });
    // discard() adopts the server's newest saved snapshot and revision only if no newer edit arrived.
    await discard();
    toast('تمت إعادة التعيين للافتراضيات', 'success');
  } catch (err) { toast('تعذرت إعادة التعيين: ' + err.message, 'error'); }
}

// ───────────────────────── بيانات المتجر الأصلية ─────────────────────────
export async function reloadStoreData() {
  const storeId = ED.storeId, lang = ED.lang;
  const [storeTheme, info] = await Promise.all([
    api(`/api-editor/store-theme?lang=${lang}`).catch(() => null),
    api(`/api-editor/store-info?lang=${lang}`).catch(() => null),
  ]);
  if (ED.storeId !== storeId || ED.lang !== lang || (info && info.store_id !== storeId)) return;
  ED.storeTheme = storeTheme || ED.storeTheme;
  ED.storeInfo = info;
  ED.languages = info?.language_details || [];
  const selected = pickStoreLocale(ED.languages, ED.lang);
  if (selected !== ED.lang) {
    ED.lang = selected; ED.path = withLocale(ED.path, selected, location.origin) || `/${selected}`;
    invalidatePagesList();
    const localizedTheme = await api(`/api-editor/store-theme?lang=${selected}`).catch(() => null);
    if (ED.storeId !== storeId || ED.lang !== selected) return;
    ED.storeTheme = localizedTheme || ED.storeTheme;
  }
  paintLangRadios();
  await loadPagesList().catch(() => {});
  if (ED.storeId !== storeId || ED.lang !== selected) return;
  applyBranding();
  rerender('design', 'home', 'menus');
}

export function applyBranding() {
  const name = (ED.theme?.name && (ED.theme.name.ar || ED.theme.name)) || 'الثيم';
  $('#meta-theme-name').textContent = `محرر ${name}`;
  // سطر المعلومات: اسم المتجر (نص عربي يُقص من طرفه المنطقي) + شارة الإصدار (LTR معزولة bidi) —
  // كان نصًا واحدًا مختلط الاتجاه بخط mono فينقلب ترتيبه ويُقص اسم المتجر نفسه
  const storeName = ED.storeInfo?.name || 'بيئة محلية';
  const tech = `React · Twilight ${ED.engineVersion || ''}`.trim();
  const meta = $('#meta-version');
  meta.replaceChildren(
    h('span', { class: 'topbar__store', title: storeName }, h('i', { class: 'sicon-store', 'aria-hidden': 'true' }), h('span', {}, storeName)),
    ED.engineVersion ? h('bdi', { class: 'topbar__ver', dir: 'ltr', title: tech }, `Twilight ${ED.engineVersion}`) : '',
  );
  meta.title = `${storeName} — ${tech}`;
  document.title = `محرر ${name} | بيئة التطوير المحلية`;
  const logo = (ED.state?.store?.logo) || ED.storeInfo?.logo;
  const img = $('#meta-logo');
  if (logo) { img.src = logo; img.style.display = ''; img.alt = ED.storeInfo?.name || ''; img.onerror = () => { img.style.display = 'none'; }; }
}

// ───────────────────────── أحداث الخادم (SSE) ─────────────────────────
// Catch up after a transport gap using the same guarded adoption as ordinary saves.
// A dirty editor is never silently rebased; adoptExternalSaved records a conflict.
export async function reconcileSavedSettings(meta) {
  const storeId = ED.storeId;
  if (!meta || meta.store_id !== storeId || !Number.isSafeInteger(meta.revision)
    || (ED.savedRevision !== null && meta.revision <= ED.savedRevision)) return false;
  const response = await api('/api-editor/state').catch(() => null);
  if (!response || ED.storeId !== storeId || response.store_id !== storeId) return false;
  const wasDirty = isDirty();
  const adopted = adoptExternalSaved(response);
  if (adopted) { rerender('all'); postToFrame({ kind: 'refresh' }); }
  if (adopted || (ED.conflict && ED.conflict.revision === response.revision)) {
    toast(wasDirty ? 'حُفظت تعديلات من تبويب آخر (مسودتك باقية)' : 'حُدّثت من تبويب آخر');
    rememberStoreSession();
    updateStatus();
  }
  return adopted;
}
let editorEventConnection = null;
export function connectEvents({ reloadSchema }) {
  editorEventConnection?.close();
  const es = editorEventConnection = connectStudioEvents({ onState: setHotState });
  es.addEventListener('hello', (e) => {
    let meta;
    try { meta = JSON.parse(e.data); } catch { return; }
    void reconcileSavedSettings(meta);
  });
  es.addEventListener('hot', (e) => {
    const d = JSON.parse(e.data || '{}');
    bumpHot(Array.isArray(d.files) ? d.files : d.file ? [d.file] : []);
  });
  es.addEventListener('theme-change', async (e) => {
    const evt = JSON.parse(e.data || '{}');
    if (evt.scope !== 'schema' && evt.store_id !== ED.storeId) return;
    if (evt.scope === 'schema') {
      await reloadSchema();
      if (!evt.reconcile) {
        bumpHot(['twilight.json']);
        toast('تغيّر twilight.json — أُعيد تحميل المخطط والمكتبة');
      }
    } else if (evt.scope === 'saved' && evt.draftId !== ED.draftId) {
      await reconcileSavedSettings(evt);
    }
  });
  es.addEventListener('studio-config', (e) => {
    const config = JSON.parse(e.data || '{}');
    if (config.store_id && config.store_id !== ED.storeId && !applyingApiConfig) {
      rememberStoreSession();
      frame().src = 'about:blank';
      toast('تغيّر المتجر في تبويب آخر؛ مسودتك محفوظة لهذا المتجر. افتح إعدادات الاتصال لاختيار المتجر ثم طبّق.', 'error');
    }
  });
  es.addEventListener('sync-progress', (e) => {
    const p = JSON.parse(e.data || '{}');
    if (p.store_id && p.store_id !== ED.storeId) return;
    const was = ED.status?.sync?.state;
    ED.status = { ...(ED.status || {}), sync: p };
    paintLiveBadge();
    if (!$('#api-overlay').classList.contains('hidden')) paintApiSync();
    if (was === 'running' && p.state !== 'running' && (!p.store_id || p.store_id === ED.storeId)) {
      toast(p.state === 'done' ? `اكتملت المزامنة — حُفظ ${p.saved} رد` : p.state === 'partial' ? `اكتملت المزامنة جزئيًا — حُفظ ${p.saved} رد؛ راجع التفاصيل` : `المزامنة: ${p.reason || p.state}`, p.state === 'done' ? 'success' : p.state === 'partial' ? 'warn' : 'error');
      invalidateStoreBlocks(); clearEntityCache(); ED.storeMenus = {}; ED.gallery = null; invalidatePagesList();
      refreshStatus(); reloadStoreData();
      loadFrame(ED.path);
    }
  });
  es.addEventListener('upstream', (e) => {
    ED.status = { ...(ED.status || {}), upstream: JSON.parse(e.data || '{}') };
    paintLiveBadge();
  });
  es.addEventListener('sim-change', (e) => {
    const sim = JSON.parse(e.data || '{}');
    if (sim.store_id !== ED.storeId) return;
    ED.sim = sim;
    if ($('[data-panel="states"]').classList.contains('is-active')) rerender('stats');
  });
}

// ───────────────────────── التوصيل ─────────────────────────
export function wireChrome() {
  wireTabs();
  wirePages();
  wireFrameMessages();
  wireChromeTheme();
  wireApi();
  $$('#device-switch .device-btn').forEach((btn) => {
    btn.onclick = () => {
      $$('#device-switch .device-btn').forEach((b) => { b.classList.toggle('is-active', b === btn); b.setAttribute('aria-pressed', String(b === btn)); });
      $('#preview-frame-wrap').dataset.device = btn.dataset.device;
      try { localStorage.setItem('ed-device', btn.dataset.device); } catch {}
    };
  });
  $$('#device-switch .device-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.classList.contains('is-active'))));
  wireDevice();
  const dev = localStorage.getItem('ed-device');
  if (dev && dev !== 'desktop') $(`#device-switch .device-btn[data-device="${dev}"]`)?.click();
  $('#btn-save').onclick = save;
  $('#btn-export').onclick = exportSettings;
  $('#btn-export2').onclick = exportSettings;
  $('#btn-import').onclick = () => $('#import-file').click();
  $('#import-file').onchange = (e) => { if (e.target.files[0]) importSettings(e.target.files[0]); e.target.value = ''; };
  $('#btn-reset').onclick = resetDefaults;
  $('#btn-refresh').onclick = async () => { await flush(); loadFrame(ED.path); };
  const openTab = async () => { await flush(); window.open(withDraft(ED.path), '_blank', 'noopener'); };
  $('#btn-open-tab').onclick = openTab;
  $('#btn-open-preview').onclick = openTab;
  $('#btn-dark').onclick = () => postToFrame({ kind: 'color-mode', mode: ED.previewDark ? 'light' : 'dark' });
  $('#btn-undo').onclick = undo;
  $('#btn-redo').onclick = redo;
  $('#btn-compat').onclick = runCompat;
  $('#compat-close').onclick = closeCompat;
  $('#compat-overlay').onclick = (e) => { if (e.target === $('#compat-overlay')) closeCompat(); };
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const inField = e.target.matches?.('input, textarea, select, [contenteditable]');
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
    else if (mod && e.key.toLowerCase() === 'z' && !inField) { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (mod && e.key.toLowerCase() === 'y' && !inField) { e.preventDefault(); redo(); }
    else if (e.key === 'Escape') {
      closeApi(); closeCompat();
      ['#gallery-overlay', '#icon-overlay', '#group-settings-overlay'].forEach((s) => $(s).classList.add('hidden'));
    }
  });
  window.addEventListener('beforeunload', (event) => { if (isDirty()) { event.preventDefault(); event.returnValue = ''; } });
}
