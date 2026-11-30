// Pure URL policy shared by the server bridge and Studio-only navigation adapter.
import { routeLocale } from './locales.js';
const FILE_EXT = /\.(?:jpe?g|png|gif|webp|avif|svg|ico|css|js|json|woff2?|ttf|mp4|webm|pdf)(?:[?#]|$)/i;

export function localizeStorefrontLink(value, identity) {
  if (!identity || !/^(?:https?:)?\/\//i.test(value) || /[\u0000-\u0020\u007f\\]/.test(value)) return value;
  try {
    const url = new URL(value, 'https://relative.invalid');
    if (!['http:', 'https:'].includes(url.protocol) || url.host !== identity.host || url.username || url.password || FILE_EXT.test(url.pathname)) return value;
    let parts = url.pathname.split('/').filter(Boolean);
    const locale = routeLocale(parts[0]) ? parts.shift() : null;
    if (identity.base.length) {
      // Do not rewrite another shop on a shared host (or strip somebody else's username).
      if (!identity.base.every((part, index) => parts[index] === part)) return value;
      parts = parts.slice(identity.base.length);
    } else if (identity.username && parts[0] === identity.username) {
      parts.shift();
    }
    const pathname = '/' + [...(locale ? [locale] : []), ...parts].join('/');
    // Never produce protocol-relative URLs from an upstream path.
    return pathname + url.search + url.hash;
  } catch { return value; }
}
