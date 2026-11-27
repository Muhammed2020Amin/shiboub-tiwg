// طبقات تُطبَّق على كل رد من الـ Store API المحلي (mock أو live) قبل إرساله:
//  1) جسر الروابط: روابط المتجر الحقيقي (demostore.salla.sa/<lang>/<username>/…) ← مسارات محلية.
//  2) store/settings: الوضع المحلي ← SDK المتصفح إلى الـ API المحلي (store.api)؛ الحي ← api.salla.dev كالرسمي.
// لاحقًا: إعدادات الثيم + المسودات (المحرر) + المحاكاة (سلة/دخول/مفضلة).
import { API_PREFIX, INTERNAL_ORIGIN, PORT, UPSTREAM_API_BASE } from '../config.mjs';
import { publicOrigin } from '../ssr-runtime.mjs';

const overlayHooks = [];
/** تسجيل طبقة إضافية: fn(ctx, status, body) => body */
export function registerOverlay(fn) {
  overlayHooks.push(fn);
}

// https://demostore.salla.sa/ar/dev-xxxx/slug/p123  →  /ar/slug/p123
// مضيف المتجر فقط (لا cdn.salla.sa ولا غيره)، ولا روابط ملفات (صور/خطوط).
const STORE_LINK = /^https?:\/\/demostore\.salla\.sa(?:\/(ar|en))?(?:\/dev-[a-z0-9]+)?(\/[^"\s]*)?$/i;
const FILE_EXT = /\.(?:jpe?g|png|gif|webp|avif|svg|ico|css|js|json|woff2?|ttf|mp4|webm|pdf)(?:[?#]|$)/i;

function localizeLink(value) {
  const m = STORE_LINK.exec(value);
  if (!m || FILE_EXT.test(value)) return value;
  const lang = m[1] ? `/${m[1]}` : '';
  const rest = m[2] && m[2] !== '/' ? m[2] : '';
  return `${lang}${rest}` || '/';
}

const LINK_KEYS = new Set(['url', 'link', 'href', 'redirect_url', 'store_url', 'base_url']);
// وأي مفتاح ينتهي بـ _url/_link (مثل display_all_url في عناصر الرئيسية).
const isLinkKey = (k) => !!k && (LINK_KEYS.has(k) || /_(url|link)$/.test(k));

function bridgeLinks(node, key) {
  if (typeof node === 'string') return isLinkKey(key) ? localizeLink(node) : node;
  if (Array.isArray(node)) return node.map((v) => bridgeLinks(v, key));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = bridgeLinks(v, k);
    return out;
  }
  return node;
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
  let out = bridgeLinks(body);
  out = settingsOverlay(ctx, out);
  for (const fn of overlayHooks) out = fn(ctx, status, out) ?? out;
  return out;
}
