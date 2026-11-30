// نقطة إقلاع محرر الثيم (React) — نفس تجربة محرر shiboub-twig: شريط علوي + شريط جانبي بصفحات منزلقة + معاينة حية.
// الوحدات: core (الحالة/المسودة/الحفظ) · sidebar · fields · home (التخطيط والأقسام) · design · menus · panels · chrome
//          · sortable (السحب للترتيب) · scrollbars (أشرطة تظهر عند الحاجة) · dialogs (inert + إدارة التركيز للحوارات).
import { $, ED, DRAFT_KEY, api, toast, clone, isDirty, randomId, rerender, updateStatus, loadFrame, isPlain } from './core.js';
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

  // جلسة المسودة: واحدة لكل تبويب (sessionStorage يشاركه الإطار نفس الأصل) — إعادة تحميل المحرر تستعيد المسودة.
  ED.draftId = sessionStorage.getItem(DRAFT_KEY);
  if (!/^[a-zA-Z0-9_-]{16,80}$/.test(ED.draftId || '')) {
    ED.draftId = randomId('ed_');
    sessionStorage.setItem(DRAFT_KEY, ED.draftId);
  }
  const params = new URLSearchParams(location.search);
  const startPath = params.get('path')?.startsWith('/') ? params.get('path') : '/ar';
  ED.lang = /^\/en(?=[/?#]|$)/.test(startPath) ? 'en' : 'ar';
  ED.path = startPath;
  paintLangRadios();

  try {
    const [, state, storeTheme, status, pages] = await Promise.all([
      loadSchema(),
      api(`/api-editor/state?draft=${ED.draftId}`),
      api(`/api-editor/store-theme?lang=${ED.lang}`),
      api('/api-studio/status').catch(() => ({})),
      // فشلها لا يوقف المحرر؛ قائمة الصفحات تعيد المحاولة عند فتحها (chrome.js → loadPagesList)
      api(`/api-editor/pages?lang=${ED.lang}`).catch((err) => { console.warn('[editor] pages:', err.message); return { groups: [] }; }),
    ]);
    ED.saved = state.saved;
    ED.savedJson = JSON.stringify(state.saved);
    ED.storeTheme = storeTheme;
    ED.status = status;
    ED.engineVersion = status.engine || '';
    ED.pages = pages.groups || [];
    if (state.draft) {
      ED.state = clone(state.effective);
      ED.revision = state.draft.revision;
      ED.lastSentJson = JSON.stringify(state.effective);
      if (isDirty()) toast('استُعيدت مسودة غير محفوظة من هذه الجلسة');
    } else {
      ED.state = clone(state.saved);
      ED.lastSentJson = ED.savedJson;
    }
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
  loadFrame(startPath);
  connectEvents({ reloadSchema });
  refreshStatus();
  // بيانات المتجر الأصلية (الهوية والقوائم) لا تؤخّر ظهور المحرر
  reloadStoreData().catch(() => {});
  loadStoreMenus().then(() => renderMenus()).catch(() => {});
  setInterval(refreshStatus, 30000);
}

boot();
