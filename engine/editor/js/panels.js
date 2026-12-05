// لوحات: التخصيص عبر الكود · المعاينة والنشر (الرصد الحي + الإحصاءات + الزائر: حقيقي في الحي/محاكاة في المحلي) · إعدادات المعاينة.
import { $, $$, h, esc, ED, toast, commit, api, postToFrame, frame, renderers } from './core.js';
import { pricingControls } from './simulation-pricing.js';
import { confirmDialog } from './dialogs.js';

// ───────────────────────── الكود المخصص ─────────────────────────
function renderCode() {
  const css = $('#custom-css');
  const js = $('#custom-js');
  if (document.activeElement !== css) css.value = ED.state.customization?.css || '';
  if (document.activeElement !== js) js.value = ED.state.customization?.js || '';
}
function applyCode() {
  const css = $('#custom-css').value;
  const js = $('#custom-js').value;
  commit((s) => { s.customization = { ...(css.trim() ? { css } : {}), ...(js.trim() ? { js } : {}) }; });
  toast('تم تطبيق الكود المخصص على المعاينة ✓', 'success');
}
renderers.code = renderCode;

// ───────────────────────── الرصد الحي (Vite HMR) ─────────────────────────
export function bumpHot(files = []) {
  ED.hot.count += 1;
  ED.hot.last = new Date();
  ED.hot.files = [...files, ...ED.hot.files].slice(0, 8);
  const ind = $('#hot-indicator');
  ind.classList.remove('is-off');
  ind.classList.add('is-flash');
  setTimeout(() => ind.classList.remove('is-flash'), 900);
  ind.title = `آخر تحديث: ${ED.hot.last.toLocaleTimeString('ar-SA-u-nu-latn')} — ${files.join('، ') || 'ملفات الثيم'}`;
  $('#hot-count').textContent = String(ED.hot.count);
  $('#hot-last').textContent = ED.hot.last.toLocaleTimeString('ar-SA-u-nu-latn');
  $('#hot-files').replaceChildren(...ED.hot.files.map((f) => h('li', {}, h('i', { class: 'sicon-flash' }), ' ', f)));
  $('#status-message').textContent = `تحديث فوري: ${files[0] || 'ملفات الثيم'}${files.length > 1 ? ` (+${files.length - 1})` : ''}`;
  if (localStorage.getItem('ed-hot-toast') === '1') toast(`⚡ ${files.slice(0, 3).join('، ') || 'تحديث فوري'}`);
}
export function setHotState(state) {
  const labels = {
    connecting: ['جارٍ الاتصال…', 'رصد: جارٍ الاتصال'],
    live: ['متصل — بث حي', 'رصد: بث حي'],
    polling: ['قراءة دورية للإعدادات — SSE غير متاح', 'رصد: قراءة دورية'],
    disconnected: ['منقطع — إعادة محاولة…', 'رصد: منقطع'],
  };
  const [detail, short] = labels[state] || labels.disconnected;
  $('#hot-indicator').classList.toggle('is-off', state !== 'live');
  $('#hot-indicator').dataset.connection = state;
  $('#hot-status').textContent = detail;
  $('#status-hot').textContent = short;
}

// ───────────────────────── الإحصاءات + المحاكاة ─────────────────────────
function renderStats() {
  const box = $('#stats-box');
  const s = ED.state;
  const homeBlocks = Array.isArray(s.home?.layout) ? s.home.layout : null;
  const hookCount = Object.values(s.hooks || {}).reduce((n, e) => n + (e.all?.length || 0) + Object.values(e.entities || {}).reduce((m, l) => m + l.length, 0), 0);
  const menuLocal = ['header', 'footer'].reduce((n, t) => n + Object.keys(s.menus?.[t] || {}).length, 0);
  const line = (k, v) => `<div class="stat-line"><span>${k}</span><b>${esc(v)}</b></div>`;
  box.innerHTML = `<h3>إحصائيات الثيم الحالية</h3>
    ${line('إعدادات twilight.json القابلة للتعديل', (ED.schema?.settings || []).length)}
    ${line('إعدادات معدّلة عن قيم المتجر', Object.keys(s.settings || {}).length)}
    ${line('عناصر الرئيسية', homeBlocks ? `${homeBlocks.length} (تخطيط محلي)` : 'من المتجر')}
    ${line('عناصر مخفية في الرئيسية', homeBlocks ? homeBlocks.filter((b) => b.visible === false).length : 0)}
    ${line('أقسام مضافة لصفحات أخرى', hookCount)}
    ${line('قوائم معدّلة محليًا', menuLocal)}
    ${line('مكوّنات مخصصة في twilight.json', (ED.schema?.components || []).length)}
    ${line('وضع البيانات', { mock: 'محلي (محاكاة)', live: 'متجر حي حقيقي', record: 'تسجيل حي' }[ED.status?.mode] || '—')}
    ${line('fixtures محلية', ED.status?.fixtures ?? '—')}`;
  renderSim();
}
async function renderSim() {
  const storeId = ED.storeId;
  const box = $('#sim-box');
  const line = (k, v) => `<div class="stat-line"><span>${k}</span><b>${esc(v)}</b></div>`;
  // الوضع الحي = حقيقي بالكامل كالمحرك الرسمي: لا محاكاة تُعرض ولا تُصفَّر
  if (ED.status?.mode && ED.status.mode !== 'mock') {
    box.innerHTML = `<h3><i class="sicon-user" aria-hidden="true"></i> الزائر — اتصال حقيقي بسلة</h3>
      ${line('الدخول والتسجيل', 'accounts.salla.com (حقيقي)')}
      ${line('السلة والمفضلة والعملة', 'api.salla.dev (حقيقي)')}
      ${line('الدفع والطلبات', 'صفحات سلة نفسها')}
      ${line('نافذة الدخول على هذا المضيف', 'تتطلب قبول النطاق لدى سلة — لم يُتحقق من الدخول')}
      <p class="epanel__hint">لا محاكاة في الوضع الحي: كل ما يفعله الزائر يُنفَّذ في متجر سلة نفسه كما في المحرك الرسمي.
      تتحقق نافذة سلة الرسمية من نطاق الصفحة الأم قبل إظهار النموذج؛ قد يبقى نطاق المعاينة عند التحميل إن لم يُقبل.
      استخدم نطاق متجر تقبله سلة، أو localhost في بيئة التطوير المحلية. جاهزية SDK ليست إثباتًا لنجاح الدخول؛ لا نزوّر النطاق ولا نتجاوز التحقق.
      المحاكاة المحلية (OTP ثابت، كوبونات تجريبية) متاحة في الوضع المحلي فقط.</p>`;
    return;
  }
  let sim = ED.sim;
  if (!sim) {
    try { sim = await api('/api-studio/sim'); if (ED.storeId !== storeId || sim.store_id !== storeId) return; ED.sim = sim; } catch { if (ED.storeId === storeId) box.innerHTML = '<h3>المحاكاة</h3><p class="epanel__hint">تعذر القراءة.</p>'; return; }
  }
  box.innerHTML = `<h3><i class="sicon-user" aria-hidden="true"></i> محاكاة السلة والدخول والطلبات (الوضع المحلي)</h3>
    ${line('رمز التحقق (OTP)', sim.otp_code)}
    ${line('كوبونات تجريبية', (sim.coupons || []).join('، '))}
    ${line('حسابات مسجّلة', (sim.accounts || []).length)}
    ${line('جلسات / سلال', `${sim.sessions} / ${sim.carts}`)}
    ${line('طلبات محاكاة', sim.orders)}
    <p class="epanel__hint">الوضع المحلي بلا اتصال: السلة والدخول والمفضلة والطلبات محاكاة محلية (${esc(sim.file || '')}). في الوضع الحي كل ذلك حقيقي في سلة.</p>`;
  box.append(pricingControls(sim.commerce || {}, storeId));
  box.append(h('button', { class: 'btn btn--sm', html: '<i class="sicon-history" aria-hidden="true"></i> تصفير المحاكاة', onclick: async () => {
    if (!(await confirmDialog('تُحذف الحسابات والسلال والطلبات المحاكاة للمتجر المحدد فقط.', { title: 'تصفير المحاكاة؟', confirmLabel: 'تصفير', danger: true }))) return;
    if (ED.storeId !== storeId) return;
    try { await api('/api-studio/sim/reset', { method: 'POST' }); if (ED.storeId !== storeId) return; ED.sim = null; toast('صُفّرت المحاكاة', 'success'); renderStats(); frame().contentWindow?.location.reload(); }
    catch (err) { toast(err.message, 'error'); }
  } }));
}
renderers.stats = renderStats;

function renderAbout() {
  const n = ED.pages.reduce((a, g) => a + g.pages.length, 0);
  $('#about-pages').textContent = n ? `${n} صفحة في ${ED.pages.length} مجموعات — ${ED.pages.map((g) => g.title).join(' · ')}` : '';
}
renderers.about = renderAbout;

// ───────────────────────── إعدادات المعاينة ─────────────────────────
const SCROLL_KEY = 'ed-preview-scrollbars';
let showScrollbars = false;
export function syncPreviewPreferences() {
  const t = $('#preview-scrollbars-toggle');
  t.checked = showScrollbars;
  t.setAttribute('aria-checked', String(showScrollbars));
  $('#preview-scrollbars-status').textContent = showScrollbars ? 'شريط التمرير ظاهر بصريًا' : 'شريط التمرير مخفي بصريًا';
  postToFrame({ kind: 'preferences', showScrollbars });
}
// إطار الجوال/التابلت حول المعاينة — تفضيل للمتصفح (افتراضيًا ظاهر)
const BEZEL_KEY = 'ed-device-bezel';
function readBezel() {
  try { return localStorage.getItem(BEZEL_KEY) !== 'off'; } catch { return true; }
}
export function applyDeviceBezel(on) {
  $('#preview-frame-wrap').dataset.bezel = on ? 'on' : 'off';
  const t = $('#device-bezel-toggle');
  t.checked = on;
  t.setAttribute('aria-checked', String(on));
  $('#device-bezel-status').textContent = on ? 'إطار الجهاز ظاهر في معاينة الجوال والتابلت' : 'إطار الجهاز مخفي — حواف الصفحة فقط';
}

// شريط أدوات الجهاز فوق معاينة الجوال/التابلت — تفضيل للمتصفح (افتراضيًا ظاهر)؛ js/device.js يراقب data-toolbar
const TOOLBAR_KEY = 'ed-device-toolbar';
function readToolbar() {
  try { return localStorage.getItem(TOOLBAR_KEY) !== 'off'; } catch { return true; }
}
export function applyDeviceToolbar(on) {
  $('#preview-frame-wrap').dataset.toolbar = on ? 'on' : 'off';
  const t = $('#device-toolbar-toggle');
  t.checked = on;
  t.setAttribute('aria-checked', String(on));
  $('#device-toolbar-status').textContent = on ? 'شريط أدوات الجهاز ظاهر في معاينة الجوال والتابلت' : 'شريط أدوات الجهاز مخفي — المعاينة تأخذ المساحة كاملة';
}

export function wirePanels({ setLang }) {
  applyDeviceBezel(readBezel());
  applyDeviceToolbar(readToolbar());
  $('#device-toolbar-toggle').addEventListener('change', (e) => {
    try { localStorage.setItem(TOOLBAR_KEY, e.target.checked ? 'on' : 'off'); } catch {}
    applyDeviceToolbar(e.target.checked);
  });
  $('#device-bezel-toggle').addEventListener('change', (e) => {
    try { localStorage.setItem(BEZEL_KEY, e.target.checked ? 'on' : 'off'); } catch {}
    applyDeviceBezel(e.target.checked);
  });
  $('#btn-apply-code').onclick = applyCode;
  for (const id of ['#custom-css', '#custom-js']) {
    $(id).addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); applyCode(); } });
  }
  try { showScrollbars = localStorage.getItem(SCROLL_KEY) === 'visible'; } catch {}
  $('#preview-scrollbars-toggle').addEventListener('change', (e) => {
    showScrollbars = e.target.checked;
    try { localStorage.setItem(SCROLL_KEY, showScrollbars ? 'visible' : 'hidden'); }
    catch { $('#preview-scrollbars-storage').textContent = 'التخزين غير متاح؛ سيُطبّق اختيارك خلال جلسة المحرر الحالية.'; }
    syncPreviewPreferences();
  });
  window.addEventListener('storage', (event) => {
    if (event.key === BEZEL_KEY || event.key === null) applyDeviceBezel(readBezel());
    if (event.key === TOOLBAR_KEY || event.key === null) applyDeviceToolbar(readToolbar());
    if (event.key !== SCROLL_KEY && event.key !== null) return;
    try { showScrollbars = localStorage.getItem(SCROLL_KEY) === 'visible'; } catch { return; }
    syncPreviewPreferences();
  });
  $('#lang-radios').onchange = (event) => { if (event.target.name === 'preview-lang' && event.target.checked) setLang(event.target.value); };
  const hotToggle = $('#hot-toast-toggle');
  hotToggle.checked = localStorage.getItem('ed-hot-toast') === '1';
  hotToggle.onchange = () => { localStorage.setItem('ed-hot-toast', hotToggle.checked ? '1' : '0'); };
  syncPreviewPreferences();
}
export function paintLangRadios() {
  const langs = ED.languages.length ? ED.languages : [{ code: ED.lang, name: ED.lang.toUpperCase(), supported: true }];
  $('#lang-radios').replaceChildren(...langs.map((row) => h('label', {},
    h('input', { type: 'radio', name: 'preview-lang', value: row.code, checked: row.code === ED.lang, disabled: !row.supported }),
    ` ${row.name} (/${row.code})${row.supported ? '' : ' — لا يدعمها المحرك المثبّت'}`)));
  $('#lang-status').textContent = ED.languages.length ? 'من بيانات المتجر المحدد. القوائم وعناوين الأقسام تُحرَّر للغة الحالية.' : 'بيانات لغات المتجر غير متاحة؛ تُعرض لغة المسار الحالية فقط، وليست قائمة لغات متجر مؤكدة.';
  $('#status-lang').textContent = ED.lang;
}
