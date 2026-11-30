// Routing contract of the installed Twilight engine, NOT languages enabled on a merchant's store.
// A regression test compares this list to @salla.sa/twilight-theme-engine/i18n on upgrades.
export const ENGINE_LOCALES = Object.freeze(['ar', 'bg', 'bn', 'cs', 'da', 'de', 'el', 'en', 'es', 'et', 'fa', 'fi', 'fr', 'ga', 'he', 'hi', 'hr', 'hu', 'hy', 'ind', 'it', 'ja', 'ko', 'lv', 'ms', 'mt', 'nl', 'pl', 'pt', 'ro', 'ru', 'sl', 'sq', 'sv', 'tl', 'tr', 'uk', 'ur', 'zh']);
export const FALLBACK_LOCALE = 'ar'; // Official engine fallback, not evidence of store configuration.
const supported = new Set(ENGINE_LOCALES);
export const localeCode = (value) => typeof value === 'string' && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(value) ? value.toLowerCase() : null;
export const routeLocale = (value) => supported.has(String(value).toLowerCase()) ? String(value).toLowerCase() : null;
export const localeDirection = (code) => ['ar', 'fa', 'he', 'ur'].includes(String(code).split('-')[0]) ? 'rtl' : 'ltr';
export function localeInPath(path) {
  return routeLocale(String(path || '').replace(/^\/dev-[a-z0-9]+(?=[/?#]|$)/i, '').match(/^\/([^/?#]+)(?=[/?#]|$)/)?.[1]);
}
export function withLocale(value, lang, origin = 'https://studio.invalid') {
  lang = routeLocale(lang);
  if (!lang) return null;
  try {
    const url = new URL(value || '/', origin);
    if (url.origin !== origin || url.username || url.password || /[\\\u0000-\u0020\u007f]/.test(String(value))) return null;
    const path = url.pathname.replace(/^\/dev-[a-z0-9]+(?=\/|$)/i, '');
    const parts = path.split('/').filter(Boolean);
    if (routeLocale(parts[0])) parts.shift();
    return '/' + [lang, ...parts].join('/') + url.search + url.hash;
  } catch { return null; }
}
export function storeLanguages(value) {
  const rows = Array.isArray(value) ? value : value && typeof value === 'object' ? Object.entries(value).map(([key, row]) => typeof row === 'object' && row ? { code: key, ...row } : row) : [];
  const seen = new Set();
  return rows.flatMap((row) => {
    const code = localeCode(typeof row === 'string' ? row : row?.code || row?.iso_code);
    if (!code || seen.has(code) || row?.is_enabled === false || row?.enabled === false) return [];
    seen.add(code);
    return [{ code, name: typeof row?.name === 'string' ? row.name : code.toUpperCase(),
      dir: typeof row?.is_rtl === 'boolean' ? row.is_rtl ? 'rtl' : 'ltr' : localeDirection(code), supported: !!routeLocale(code) }];
  });
}
export function pickStoreLocale(languages, preferred) {
  const enabled = languages.filter((row) => row.supported);
  return enabled.some((row) => row.code === preferred) ? preferred : enabled[0]?.code || routeLocale(preferred) || FALLBACK_LOCALE;
}
export function isLanguageMap(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
    && Object.keys(value).every((key) => routeLocale(key) === key) && Object.values(value).every((part) => typeof part === 'string');
}
export function localizedText(value, lang) {
  if (!isLanguageMap(value)) return value;
  return value[lang] ?? value[FALLBACK_LOCALE] ?? value.en ?? Object.values(value)[0] ?? '';
}
