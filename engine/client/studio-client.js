// عميل الاستوديو في المتصفح — يُحقن في نهاية <body> لكل صفحة SSR (React 19 يتجاهل الوسوم
// غير المتوقعة في head/body أثناء الترطيب). نظير dev-assets/hot-client.js في shiboub-twig.
//
//  1) نقل واعٍ بالوضع: live/record إلى سلة، وmock بمحاكاة محلية وحظر كتابة صريح.
//  2) جلسة المحرر: draftId لكل تبويب (sessionStorage) ← ترويسة x-studio-draft على طلبات Store API.
//  3) SSE (‎/api-editor/events‎): عند تغيّر المحفوظ/المسودة نحدّث الصفحة في مكانها
//     (queryClient.invalidateQueries + router.invalidate) بلا إعادة تحميل.
//  4) جسر المحرر (postMessage): إبلاغ المسار الحالي، التمرير لعنصر في الرئيسية، التحديث عند الطلب.
import { connectStudioEvents } from '/__studio/client/event-connection.js';
import { installStudioTransport } from '/__studio/client/transport.js';
import { waitForRefreshWindow, removableQuery, assertRenderedRoute, isShapedQuery } from '/__studio/client/refresh-safety.js';
import { installStudioNavigation } from '/__studio/client/navigation.js';

installStudioNavigation({ getIdentity: () => {
  const config = window.salla?.config;
  const identity = config?.get?.('store.__studio_storefront');
  return identity && String(config.get('store.id')) === identity.storeId ? identity : null;
} });

const ORIGIN = location.origin;
let runtime = { mode: 'mock' };
try {
  const config = JSON.parse(document.getElementById('studio-runtime-config')?.textContent || '{}');
  if (['mock', 'live', 'record'].includes(config.mode)) runtime = config;
} catch { /* Conservative offline policy if bootstrap data is malformed. */ }
const DRAFT_HEADER = 'x-studio-draft';
const DRAFT_KEY = 'studio:draft';
const MSG = 'studio:editor';
const inEditorFrame = (() => {
  try {
    return window.parent !== window && !!window.frameElement?.hasAttribute('data-twilight-editor');
  } catch {
    return false;
  }
})();

// ───────────── 1) SDK سلة ─────────────
// توصيات المتصفح تمر عبر وكيل محلي ثابت: حي في live/record وفارغ معلَّم في mock.
// recommendations.api لا يمر عبر store/settings (المحرك يمرر قائمة مفاتيح محددة) فيبقى افتراضيًا
// api.salla.dev — config.merge في init سطحي و initData بلا هذا المفتاح، فالضبط المبكر يبقى.
const RECO_API = `${ORIGIN}/recommendations/v1`;
function patchSdkConfig() {
  try {
    const cfg = window.salla?.config;
    if (!cfg?.set) return false;
    if (cfg.get?.('recommendations.api') !== RECO_API) cfg.set('recommendations.api', RECO_API);
    return true;
  } catch {
    return false;
  }
}
(function waitForSdk(tries = 0) {
  if (!patchSdkConfig() && tries < 200) setTimeout(() => waitForSdk(tries + 1), 25);
})();
window.addEventListener('twilight::initiated', patchSdkConfig, { once: true });

// ───────────── 2) جلسة المسودة ─────────────
function myDraft() {
  try {
    const fromUrl = new URLSearchParams(location.search).get('_draft');
    const key = `${DRAFT_KEY}:${runtime.storeId}`;
    if (fromUrl) sessionStorage.setItem(key, fromUrl);
    return fromUrl || (inEditorFrame ? sessionStorage.getItem(key) : null);
  } catch { return null; }
}
const ssrHadDraft = new URLSearchParams(location.search).has('_draft');

// GET and write requests use the same mode policy. Live/record pass through;
// mock blocks external writes explicitly (409), while local simulation remains available.
const blocked = (window.__studioBlocked = []);
installStudioTransport({
  origin: ORIGIN,
  getMode: () => runtime.mode,
  getDraft: myDraft,
  getStoreId: () => runtime.storeId,
  onBlocked: (entry) => {
    blocked.push(entry);
    if (blocked.length > 100) blocked.shift();
  },
});

// Ready is an explicit TanStack first-render acknowledgement, not SDK presence.
async function readyRouter() {
  if (!window.__STUDIO_ROUTER_LIFECYCLE__) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { clearInterval(poll); reject(new Error('Studio router is unavailable')); }, 30_000);
      const poll = setInterval(() => {
        if (!window.__STUDIO_ROUTER_LIFECYCLE__) return;
        clearInterval(poll); clearTimeout(timer); resolve();
      }, 25);
    });
  }
  const lifecycle = window.__STUDIO_ROUTER_LIFECYCLE__;
  await lifecycle.ready;
  return lifecycle.router;
}

// ───────────── 3) التحديث في المكان ─────────────
let refreshTimer = null;
let refreshing = null;
let pendingRefresh = null;
function scheduleRefresh(reason) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => void refresh(reason), 80);
}
async function refresh(reason) {
  // لا نفقد التغيير الواصل أثناء جلب سابق: اجمع الطلبات إلى أحدث سبب،
  // ثم أعد الجلب بعد انتهاء العملية الحالية. كل منتظر ينتظر تفريغ الصف كاملاً.
  pendingRefresh = reason || 'update';
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      while (pendingRefresh !== null) {
        const reason = pendingRefresh;
        pendingRefresh = null;
        const started = performance.now();
        try {
          const router = await readyRouter();
          const qc = router.options.context?.queryClient;
          await waitForRefreshWindow(router, qc);
          const update = async (retaining = false) => {
            if (window.navigator?.onLine === false) throw new TypeError('Failed to fetch');
            // A successful view keeps its shaped query data. Loaders supply the
            // real queryFn to the guarded fresh read; initial-error recovery
            // retains the previous safe removal path instead.
            if (!retaining) qc?.removeQueries?.({ predicate: removableQuery });
            await qc?.invalidateQueries?.({ predicate: q => retaining ? !isShapedQuery(q) : !removableQuery(q) }, { cancelRefetch: false });
            await waitForRefreshWindow(router, qc);
            await router.invalidate({ sync: true });
            await waitForRefreshWindow(router, qc);
            assertRenderedRoute(router);
          };
          const guard = window.__STUDIO_STALE_REFRESH__;
          if (guard) await guard.run(update, () => JSON.stringify([runtime.storeId, runtime.mode, myDraft()]));
          else await update();
          post({ kind: 'refreshed', reason, ms: Math.round(performance.now() - started), path: currentPath() });
        } catch (err) {
          console.warn('[studio] تعذّر التحديث؛ يمكن إعادة المحاولة من المحرر:', err);
          post({ kind: 'refresh-error', reason, error: String(err?.message || err), path: currentPath() });
        }
      }
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

let eventStream = null;
function connectEvents() {
  eventStream?.close();
  const es = eventStream = connectStudioEvents({ getDraft: myDraft });
  // hello is sent on BOTH first connection and reconnection. Events have no
  // replay log: reconcile from the API instead of assuming no updates were missed.
  es.addEventListener('hello', (e) => {
    let meta;
    try { meta = JSON.parse(e.data); } catch { return; }
    if (!meta || meta.store_id !== runtime.storeId) return;
    scheduleRefresh('events-sync');
  });
  es.addEventListener('studio-config', (e) => {
    try {
      const next = JSON.parse(e.data);
      if (!['mock', 'live', 'record'].includes(next.mode)) return;
      if (next.store_id && next.store_id !== runtime.storeId) {
        if (!inEditorFrame) location.replace('/' + (/^\/(?:dev-[^/]+\/)?en(?:[/?#]|$)/.test(location.pathname) ? 'en' : 'ar'));
        return; // The parent editor adopts the new store; never repaint old entity IDs with new state.
      }
      runtime = { ...runtime, mode: next.mode };
      patchSdkConfig();
      scheduleRefresh('mode');
    } catch { /* Ignore malformed events; retain the last validated policy. */ }
  });
  es.addEventListener('theme-change', (e) => {
    let evt = {};
    try {
      evt = JSON.parse(e.data);
    } catch {}
    if (evt.scope !== 'schema' && evt.store_id !== runtime.storeId) return;
    const draft = myDraft();
    if (evt.scope === 'schema') scheduleRefresh('schema');
    else if (evt.scope === 'draft' && evt.draftId && evt.draftId === draft) scheduleRefresh('draft');
    else if (evt.scope === 'saved' && (!draft || evt.draftId === draft)) scheduleRefresh('saved');
  });
}

// No document reload: resume with the same scoped draft transport. Finite
// metadata reads are used only while the primary SSE channel cannot connect.
function recoverUpdates(reason) {
  if (!eventStream || eventStream.readyState === 2) connectEvents();
  scheduleRefresh(reason);
}
window.addEventListener('online', () => recoverUpdates('online'));
window.addEventListener('studio:retry-refresh', () => void refresh('retry-stale'));
window.addEventListener('pagehide', () => { eventStream?.close(); eventStream = null; });
window.addEventListener('pageshow', (e) => { if (e.persisted) recoverUpdates('pageshow'); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') recoverUpdates('visible');
});

// ───────────── 4) جسر المحرر ─────────────
function currentPath() {
  const u = new URL(location.href);
  u.searchParams.delete('_draft');
  u.searchParams.delete('_store');
  return u.pathname + u.search + u.hash;
}
function post(message) {
  if (!inEditorFrame) return;
  window.parent.postMessage({ type: MSG, message: { ...message, store_id: runtime.storeId, draftId: myDraft() } }, ORIGIN);
}
window.addEventListener('message', (event) => {
  if (event.origin !== ORIGIN || event.source !== window.parent || event.data?.type !== MSG) return;
  const m = event.data.message || {};
  if (m.kind === 'refresh') {
    if (m.store_id !== undefined && m.store_id !== runtime.storeId) return;
    if (m.draftId !== undefined && m.draftId !== myDraft()) return;
    scheduleRefresh('editor');
  }
  else if (m.kind === 'focus-block') focusBlock(Number(m.index));
  else if (m.kind === 'color-mode') setColorMode(m.mode === 'dark');
  else if (m.kind === 'preferences') applyPreferences(m);
  else if (m.kind === 'navigate' && typeof m.path === 'string' && m.path.startsWith('/')) {
    // Reject protocol-relative URLs and keep editor messages same-origin.
    const next = new URL(m.path, ORIGIN);
    if (next.origin !== ORIGIN) return;
    void readyRouter().then((router) => router.navigate({ href: next.pathname + next.search + next.hash }))
      .catch((err) => console.warn('[studio] تعذّر التنقل:', err));
  }
});
function focusBlock(index) {
  const started = Date.now();
  const find = () => {
    const el = document.querySelector(`[data-home-block="${index}"]`);
    if (!el) {
      if (Date.now() - started < 2500) requestAnimationFrame(find);
      return;
    }
    const prev = [el.style.outline, el.style.outlineOffset, el.style.scrollMarginTop];
    el.style.scrollMarginTop = '80px';
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.style.outline = '2px solid #0d9488';
    el.style.outlineOffset = '-2px';
    setTimeout(() => ([el.style.outline, el.style.outlineOffset, el.style.scrollMarginTop] = prev), 1400);
  };
  find();
}
// ── تفضيلات المعاينة من المحرر (لا تمس الثيم ولا المسودة) ──
// الوضع الليلي: Tailwind darkMode:'class' ← الصنف dark على <html>، والمحرك يضيف color-mode-dark على body
// حين theme.color.is_dark — نحاكي الاثنين معًا لمعاينة سريعة (القيمة الدائمة من لوحة التصميم).
function setColorMode(dark) {
  document.documentElement.classList.toggle('dark', dark);
  document.body?.classList.toggle('color-mode-dark', dark);
  document.body?.classList.toggle('color-mode-light', !dark);
  try {
    sessionStorage.setItem('studio:color-mode', dark ? 'dark' : 'light');
  } catch {}
  post({ kind: 'color-mode', dark });
}
function applyPreferences({ showScrollbars }) {
  let st = document.getElementById('studio-preview-prefs');
  if (!st) {
    st = document.createElement('style');
    st.id = 'studio-preview-prefs';
    document.head.appendChild(st);
  }
  st.textContent = showScrollbars ? '' : 'html{scrollbar-width:none}html::-webkit-scrollbar{width:0;height:0}';
}
try {
  if (inEditorFrame && sessionStorage.getItem('studio:color-mode') === 'dark') {
    const apply = () => setColorMode(true);
    if (document.body) apply();
    else addEventListener('DOMContentLoaded', apply, { once: true });
  }
} catch {}

function reportLocation() {
  post({ kind: 'location', path: currentPath(), title: document.title, dark: document.documentElement.classList.contains('dark') });
}

void readyRouter().then((router) => {
  reportLocation();
  const unsubscribe = router.subscribe('onResolved', () => queueMicrotask(() => { reportLocation(); paintMockPricingNotice(); }));
  window.addEventListener('pagehide', () => unsubscribe(), { once: true });
  if (myDraft() && !ssrHadDraft) scheduleRefresh('draft-rehydrate');
  post({ kind: 'ready', path: currentPath() });
}).catch((err) => console.warn('[studio] لم يكتمل تجهيز الراوتر:', err));

connectEvents();
window.__STUDIO__ = {
  version: 3, origin: ORIGIN, draft: myDraft, refresh, inEditorFrame,
  ready: readyRouter, mode: () => runtime.mode,
  navigate: async (href) => {
    const next = new URL(href, ORIGIN);
    if (next.origin !== ORIGIN) throw new Error('Studio navigation must stay same-origin');
    return (await readyRouter()).navigate({ href: next.pathname + next.search + next.hash });
  },
};


// Official cart widgets accept numeric totals; make incomplete mock assumptions visible alongside them.
function paintMockPricingNotice() {
  if (runtime.mode !== 'mock' || !runtime.pricing?.warnings?.length) return;
  if (!/\/(cart|checkout)(?:\/|$)/.test(location.pathname)) { document.getElementById('studio-mock-pricing-notice')?.remove(); return; }
  if (document.getElementById('studio-mock-pricing-notice')) return;
  const note = document.createElement('aside');
  note.id = 'studio-mock-pricing-notice'; note.setAttribute('role', 'status');
  note.textContent = /^\/(?:dev-[^/]+\/)?en(?:\/|$)/.test(location.pathname)
    ? 'Local simulation: tax or shipping settings are incomplete. Totals may be estimates, not a final quote. Configure mock pricing in the editor.'
    : 'محاكاة محلية: إعدادات الضريبة أو الشحن غير مكتملة؛ قد تكون الأرقام تقديرية وليست عرض سعر نهائيًا. أكمل تسعير المحاكاة في المحرر.';
  note.style.cssText = 'position:fixed;bottom:12px;inset-inline:12px;max-width:680px;margin:auto;padding:12px 16px;background:#fffbeb;color:#713f12;border:1px solid #f59e0b;border-radius:10px;z-index:9999;font:14px/1.7 system-ui;box-shadow:0 3px 12px #0002';
  document.body.append(note);
}
window.addEventListener('studio:router-ready', paintMockPricingNotice);
if (window.__STUDIO_ROUTER_LIFECYCLE__?.status === 'ready') paintMockPricingNotice();
