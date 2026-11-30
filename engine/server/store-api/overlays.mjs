// طبقات تُطبَّق على كل رد من الـ Store API المحلي (mock أو live) قبل إرساله:
//  1) جسر الروابط: روابط المتجر المحدد ديناميكيًا ← مسارات محلية.
//  2) store/settings: الوضع المحلي ← SDK المتصفح إلى الـ API المحلي (store.api)؛ الحي ← api.salla.dev كالرسمي.
// لاحقًا: إعدادات الثيم + المسودات (المحرر) + المحاكاة (سلة/دخول/مفضلة).
import { API_PREFIX, INTERNAL_ORIGIN, PORT, UPSTREAM_API_BASE } from '../config.mjs';
import { publicOrigin } from '../ssr-runtime.mjs';
import { storefronts, bridgeStorefrontLinks } from './storefront-links.mjs';

const overlayHooks = [];
/** تسجيل طبقة إضافية: fn(ctx, status, body) => body */
export function registerOverlay(fn) {
  overlayHooks.push(fn);
}

// fetch في Node (undici) يرسل sec-fetch-mode تلقائيًا، فالتمييز يكون بالمضيف فقط.
const INTERNAL_HOSTS = new Set([`127.0.0.1:${PORT}`]);
export function originFor(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  if (!req.headers['x-forwarded-host'] && INTERNAL_HOSTS.has(host)) return INTERNAL_ORIGIN;
  return publicOrigin(req);
}

function settingsOverlay(ctx, body) {
  if (!/^\/store\/settings\/?$/.test(ctx.apiPath) || !body?.data) return body;
  const data = { ...body.data };
  if (data.store) {
    // SDK المتصفح (axios) يأخذ baseURL من store.api ويمرره لـ new URL() فيجب أن يكون مطلقًا.
    // طلب SSR الداخلي (127.0.0.1) يأخذ العنوان الداخلي كعلامة، ثم يستبدله مُعيد كتابة HTML
    // بالـ origin العام للزائر؛ أما طلب المتصفح المباشر فيأخذ origin الزائر فورًا.
    // store.url كذلك: SDK (errorMonitor) يستدعي new URL(store.url) — مسار نسبي يرمي Invalid URL.
    const origin = originFor(ctx.req);
    const url = typeof data.store.url === 'string' && data.store.url.startsWith('/') ? data.store.url : '/';
    if (ctx.mode === 'mock') {
      data.store = { ...data.store, api: `${origin}${API_PREFIX}/`, url: `${origin}${url}` };
      // initData = بيانات settings منشورة في Salla.config، فهذا يحوّل recommendations.api
      // (افتراضيًا api.salla.dev مباشرة، 403 لمتاجر التطوير) إلى خادمنا.
      data.recommendations = { ...(data.recommendations || {}), api: `${origin}/recommendations/v1` };
    } else {
      // الوضع الحي = كالمحرك الرسمي: SDK المتصفح (السلة، المفضلة، العملة، الدخول) ونافذة الدخول
      // (accounts.salla.com تأخذ apiUrl من store.api) تكلّم سلة مباشرة. سلة لا ترسل store.api أصلًا
      // فيستعمل SDK افتراضيه api.salla.dev — إلا على مضيف ‎.test/.group حيث يتحول إلى origin/api/v1/
      // (اصطلاح داخلي لسلة)؛ لذا نسمّيه صراحة بقيمة الافتراضي نفسها. recommendations تبقى كما أرسلتها سلة.
      data.store = { ...data.store, api: `${UPSTREAM_API_BASE}/`, url: `${origin}${url}` };
    }
  }
  return { ...body, data };
}

export function applyOverlays(ctx, status, body) {
  if (!body || typeof body !== 'object') return body;
  // Capture settings before store.url is rewritten to the Studio origin.
  const identity = ctx.storefront || storefronts.remember(ctx, status, body) || storefronts.get(ctx);
  let out = bridgeStorefrontLinks(body, identity);
  out = settingsOverlay(ctx, out);
  if (identity && /^\/store\/settings\/?$/.test(ctx.apiPath) && out?.data?.store) {
    // Public identity for the Studio-only anchor bridge (e.g. links injected by app snippets).
    out = { ...out, data: { ...out.data, store: { ...out.data.store, __studio_storefront: identity } } };
  }
  for (const fn of overlayHooks) out = fn(ctx, status, out) ?? out;
  // Editor-owned saved/draft layouts may also contain original store links.
  return bridgeStorefrontLinks(out, identity);
}
