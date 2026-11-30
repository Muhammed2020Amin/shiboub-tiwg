import { localeInPath, FALLBACK_LOCALE } from '/__studio/client/locales.js';
// نقطة إقلاع محرر الثيم (React) — نفس تجربة محرر shiboub-twig: شريط علوي + شريط جانبي بصفحات منزلقة + معاينة حية.
// الوحدات: core (الحالة/المسودة/الحفظ) · sidebar · fields · home (التخطيط والأقسام) · design · menus · panels · chrome
//          · sortable (السحب للترتيب) · scrollbars (أشرطة تظهر عند الحاجة) · dialogs (inert + إدارة التركيز للحوارات).
import { $, ED, api, toast, clone, isDirty, rerender, updateStatus, loadFrame, isPlain, restoreStoreSession } from './core.js';
import { wireSidebar, wireSidebarTooltips } from './sidebar.js';
import { wirePicker, resetRawFormats } from './fields.js';
import { wireHome } from './home.js';
import { openGroupSettings } from './design.js';
import { renderMenus, loadStoreMenus } from './menus.js';
import { wirePanels, paintLangRadios } from './panels.js';
import { wireScrollbars } from './scrollbars.js';
import { wireDialogs } from './dialogs.js';
import { wireChrome, gotoTab, setLang, connectEvents, refreshStatus, applyBranding, reloadStoreData } from './chrome.js';

async function loadSchema() {
  const r = await api('/api-editor/schema');
  ED.schema = r.schema;
  ED.theme = r.theme;
  ED.settingsRaw = r.settingsRaw || [];
  ED.componentsRaw = r.componentsRaw || [];
  if (!ED.theme.name && r.schema.themeName) ED.theme.name = r.schema.themeName;
  resetRawFormats?.();
}
async function reloadSchema() {
  await loadSchema();
  rerender('design', 'home', 'ce');
}

async function boot() {
  wireScrollbars();
  wireDialogs();
  wireSidebar();
  wireSidebarTooltips();
  wirePicker();
  wireHome({ openGroupSettings, gotoTab });
  wirePanels({ setLang });
  wireChrome();

  const params = new URLSearchParams(location.search);
  const startPath = params.get('path')?.startsWith('/') ? params.get('path') : '/ar';
  ED.lang = localeInPath(startPath) || FALLBACK_LOCALE;
  ED.path = startPath;
  paintLangRadios();

  try {
    const status = await api('/api-studio/status');
    const [, state, storeTheme, pages] = await Promise.all([
      loadSchema(),
      restoreStoreSession(String(status.store_id)),
      api(`/api-editor/store-theme?lang=${ED.lang}`),
      // فشلها لا يوقف المحرر؛ قائمة الصفحات تعيد المحاولة عند فتحها (chrome.js → loadPagesList)
      api(`/api-editor/pages?lang=${ED.lang}`).catch((err) => { console.warn('[editor] pages:', err.message); return { groups: [] }; }),
    ]);
    const current = await api('/api-studio/status');
    if (String(current.store_id) !== ED.storeId) throw new Error('تغيّر المتجر أثناء تحميل المحرر؛ أعد التحميل');
    ED.storeTheme = storeTheme;
    ED.status = status;
    ED.engineVersion = status.engine || '';
    ED.pages = pages.groups || [];
    if (state.draft || isDirty()) toast('استُعيدت مسودة هذا المتجر من هذه الجلسة');
    // ضمان الحقول الجديدة حتى مع حالات محفوظة قديمة
    for (const [k, v] of Object.entries({ settings: {}, color: {}, customization: {}, hooks: {}, menus: { header: {}, footer: {} }, store: {} })) {
      if (!isPlain(ED.state[k])) ED.state[k] = clone(v);
    }
    if (!isPlain(ED.state.home)) ED.state.home = { enabled: false, layout: null };
  } catch (err) {
    $('#status-message').textContent = 'تعذر تحميل المحرر: ' + err.message;
    toast('تعذر تحميل المحرر: ' + err.message, 'error');
    updateStatus();
    return;
  }

  applyBranding();
  updateStatus();
  rerender('all');
  await reloadStoreData().catch(() => {});
  loadFrame(ED.path);
  connectEvents({ reloadSchema });
  refreshStatus();
  // لغة المتجر تُحسم قبل المعاينة؛ القوائم تُحمّل بعدها دون تعطيل المحرر
  loadStoreMenus().then(() => renderMenus()).catch(() => {});
  setInterval(refreshStatus, 30000);
}

boot();
