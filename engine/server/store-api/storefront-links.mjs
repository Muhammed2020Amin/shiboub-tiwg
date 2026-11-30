import { routeLocale } from '../../client/locales.js';
import { localizeStorefrontLink } from '../../client/storefront-url.js';
export { localizeStorefrontLink } from '../../client/storefront-url.js';

// Store identity comes from unmodified settings, never a fixed demo hostname or a product URL.
// Keep discovery separate from traversal so parallel responses and store switches cannot mix identities.
const MAX_IDENTITIES = 32;
const TTL_MS = 5 * 60_000;
const FILE_EXT = /\.(?:jpe?g|png|gif|webp|avif|svg|ico|css|js|json|woff2?|ttf|mp4|webm|pdf)(?:[?#]|$)/i;
const LINK_KEYS = new Set(['url', 'link', 'href', 'redirect_url', 'store_url', 'base_url']);
const REMOTE_URL_KEYS = new Set(['api_url', 'login_url', 'checkout_url', 'payment_url', 'callback_url']);
const OPAQUE_KEYS = new Set(['login', 'auth', 'payments', 'checkout', 'image', 'images', 'logo', 'icon', 'thumbnail', 'recommendations']);
const isLinkKey = (key) => !!key && !REMOTE_URL_KEYS.has(key) && (LINK_KEYS.has(key) || /_(url|link)$/.test(key));

export function storefrontIdentity(store, storeId) {
  if (!store || String(store.id) !== String(storeId)) return null;
  try {
    const url = new URL(store.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    const username = typeof store.username === 'string' ? store.username : '';
    // Shared storefront hosts include the store's own username in their base path.
    const base = url.pathname.split('/').filter(Boolean).filter((part) => !routeLocale(part));
    return { storeId: String(storeId), host: url.host, username, base };
  } catch { return null; }
}

export function createStorefrontRegistry() {
  const entries = new Map();
  const pending = new Map();
  const keyOf = (ctx) => `${ctx.mode}:${ctx.storeId}`;
  const get = (ctx) => {
    const entry = entries.get(keyOf(ctx));
    return entry && Date.now() - entry.at < TTL_MS ? entry.identity : null;
  };
  const remember = (ctx, status, body) => {
    if (!(status >= 200 && status < 300) || !/^\/store\/settings\/?$/.test(ctx.apiPath)) return null;
    const identity = storefrontIdentity(body?.data?.store, ctx.storeId);
    if (!identity) return null;
    const key = keyOf(ctx);
    entries.delete(key);
    entries.set(key, { at: Date.now(), identity });
    if (entries.size > MAX_IDENTITIES) entries.delete(entries.keys().next().value);
    return identity;
  };
  return {
    get, remember,
    async resolve(ctx, status, body, loadSettings) {
      const known = remember(ctx, status, body) || get(ctx);
      if (known || /^\/store\/settings\/?$/.test(ctx.apiPath) || status < 200 || status >= 300) return known;
      const key = keyOf(ctx);
      if (!pending.has(key)) {
        const job = Promise.resolve().then(loadSettings).then((response) => {
          // A newer ordinary settings response wins over a slower discovery response.
          return get(ctx) || remember({ ...ctx, apiPath: '/store/settings' }, response?.status, response?.body);
        }).catch(() => null).finally(() => { if (pending.get(key) === job) pending.delete(key); });
        pending.set(key, job);
      }
      return pending.get(key);
    },
  };
}

export const storefronts = createStorefrontRegistry();

export function hasStorefrontLinks(node, key) {
  if (OPAQUE_KEYS.has(key)) return false;
  if (typeof node === 'string') return isLinkKey(key) && /^(?:https?:)?\/\//i.test(node) && !FILE_EXT.test(node);
  if (Array.isArray(node)) return node.some((item) => hasStorefrontLinks(item, key));
  return !!node && typeof node === 'object' && Object.entries(node).some(([name, value]) => hasStorefrontLinks(value, name));
}

export function bridgeStorefrontLinks(node, identity, key) {
  // Service configuration and media are not storefront navigation, even on the same host.
  if (OPAQUE_KEYS.has(key)) return node;
  if (typeof node === 'string') return isLinkKey(key) ? localizeStorefrontLink(node, identity) : node;
  if (Array.isArray(node)) return node.map((item) => bridgeStorefrontLinks(item, identity, key));
  if (node && typeof node === 'object') {
    return Object.fromEntries(Object.entries(node).map(([name, value]) => [name, bridgeStorefrontLinks(value, identity, name)]));
  }
  return node;
}
