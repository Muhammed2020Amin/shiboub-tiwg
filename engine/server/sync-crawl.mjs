// Pure, bounded read-only SSR crawler. The sync secret must never leave the internal origin.
import { localeInPath } from '../client/locales.js';
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const fail = (code, message) => Object.assign(new Error(message), { code });
export function syncTarget(value, current, { internalOrigin, publicOrigin }) {
  if (typeof value !== 'string' || !value || /[\u0000-\u0020\u007f\\]/.test(value)) throw fail('UNSAFE_REDIRECT', 'رابط تحويل غير آمن');
  let target;
  try { target = new URL(value, current); } catch { throw fail('UNSAFE_REDIRECT', 'رابط تحويل غير صالح'); }
  if (![internalOrigin, publicOrigin].includes(target.origin) || target.username || target.password)
    throw fail('EXTERNAL_REDIRECT', 'رُفض تحويل خارج معاينة المتجر الداخلية');
  // Never forward the sync token to management/API/asset endpoints, even on the same host.
  const pathname = target.pathname;
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { throw fail('UNSAFE_REDIRECT', 'ترميز مسار التحويل غير صالح'); }
  if (/[\\\u0000-\u0020\u007f]/.test(decoded) || decoded.includes('//') || decoded.split('/').some((part) => ['.', '..'].includes(part)))
    throw fail('UNSAFE_REDIRECT', 'مسار تحويل غير آمن');
  const route = pathname.replace(/^\/dev-[a-z0-9]+(?=\/|$)/i, '');
  const locale = localeInPath(route);
  if (route !== '/' && !locale) throw fail('NON_STOREFRONT_REDIRECT', 'التحويل ليس صفحة متجر مدعومة');
  const tail = locale ? decoded.replace(/^\/dev-[a-z0-9]+(?=\/|$)/i, '').slice(locale.length + 1) : '';
  if (/^\/(?:api[^/]*|store|editor|__[^/]*|@[^/]*|assets|node_modules)(?:\/|$)/i.test(tail))
    throw fail('NON_STOREFRONT_REDIRECT', 'لا تُتبع تحويلات الإدارة أو واجهات البرمجة');
  target.hash = ''; // Fragments are browser-only and must not evade loop detection.
  return new URL(target.pathname + target.search, internalOrigin);
}
function keyFor(url) { const key = new URL(url); key.searchParams.sort(); return key.href; }
async function drain(response, signal, maxBytes) {
  const reader = response.body?.getReader();
  if (!reader) return 0;
  let size = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) { signal.throwIfAborted(); return size; }
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw fail('BODY_LIMIT', 'تجاوز حجم صفحة المزامنة حد الأمان'); }
    }
  } finally { signal.removeEventListener('abort', abort); reader.releaseLock(); }
}
export async function crawlSyncRoute({ name, path, internalOrigin, publicOrigin, headers, read = fetch,
  assertCurrent = () => {}, maxRedirects = 5, timeoutMs = 60000, maxBytes = 8 * 1024 * 1024 }) {
  const origins = { internalOrigin, publicOrigin }, redirects = [], visited = new Set();
  const signal = AbortSignal.timeout(timeoutMs);
  let current = syncTarget(path, internalOrigin + '/', origins);
  const originalLocale = localeInPath(current.pathname);
  try {
    while (true) {
      assertCurrent(); signal.throwIfAborted();
      const key = keyFor(current);
      if (visited.has(key)) throw fail('REDIRECT_LOOP', 'حلقة تحويلات في صفحة المزامنة');
      visited.add(key);
      const response = await read(current.href, { method: 'GET', headers, redirect: 'manual', signal });
      try { assertCurrent(); signal.throwIfAborted(); }
      catch (error) { void response.body?.cancel().catch(() => {}); throw error; }
      if (REDIRECTS.has(response.status)) {
        await response.body?.cancel();
        if (redirects.length >= maxRedirects) throw fail('REDIRECT_LIMIT', 'تجاوز عدد تحويلات المزامنة حد الأمان');
        const target = syncTarget(response.headers.get('location'), current, origins);
        if (localeInPath(target.pathname) && localeInPath(target.pathname) !== originalLocale)
          throw fail('LANGUAGE_REDIRECT', 'التحويل يغيّر لغة مسار المزامنة');
        redirects.push({ status: response.status, from: current.pathname + current.search, to: target.pathname + target.search });
        current = target; continue;
      }
      const contentType = response.headers.get('content-type') || '';
      const bytes = await drain(response, signal, maxBytes);
      assertCurrent();
      const result = { route: name, path, final_path: current.pathname + current.search, status: response.status, redirects };
      if (name.startsWith('not-found:')) {
        if (response.status === 404) return { ...result, outcome: 'expected-not-found' };
        throw Object.assign(fail('EXPECTED_404', 'صفحة اختبار عدم الوجود لم تُرجع 404'), { status: response.status });
      }
      if (response.status < 200 || response.status >= 300) throw Object.assign(fail('HTTP_ERROR', `فشل صفحة المزامنة: HTTP ${response.status}`), { status: response.status });
      if (!bytes || [204, 205].includes(response.status)) throw fail('EMPTY_HTML', 'رد صفحة المزامنة فارغ');
      if (!/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(contentType)) throw fail('NOT_HTML', 'رد المزامنة ليس صفحة HTML');
      if (name.includes('(guest):') && redirects.length) {
        const stripped = current.pathname.replace(/^\/dev-[a-z0-9]+(?=\/|$)/i, '').replace(/\/$/, '');
        if (stripped === `/${originalLocale}` && current.searchParams.has('intended_to')) {
          try {
            const intended = syncTarget(current.searchParams.get('intended_to'), current, origins);
            const original = syncTarget(path, internalOrigin + '/', origins);
            const strip = (value) => value.replace(/^\/dev-[a-z0-9]+(?=\/|$)/i, '').replace(/\/$/, '');
            if (strip(intended.pathname) === strip(original.pathname)) return { ...result, outcome: 'expected-guest-redirect' };
          } catch { /* An unrelated or unsafe intended destination is not an expected login redirect. */ }
        }
        throw fail('UNEXPECTED_GUEST_REDIRECT', 'تحويل صفحة حساب الزائر لم ينتهِ بمسار الدخول المتوقع');
      }
      const home = current.pathname.replace(/^\/dev-[a-z0-9]+(?=\/|$)/i, '').replace(/\/$/, '');
      if (redirects.length && !name.startsWith('home:') && (home === `/${originalLocale}` || home === '')) throw fail('UNEXPECTED_HOME_REDIRECT', 'تحويل غير متوقع من الصفحة المطلوبة إلى الرئيسية');
      return { ...result, outcome: 'success' };
    }
  } catch (error) { error.redirects = redirects; error.final_path = current.pathname + current.search; throw error; }
}
export function syncOutcome({ results, errors, warnings = [], saved = 0, interrupted = false }) {
  if (interrupted) return 'failed';
  const useful = saved > 0 || results.some((row) => row.outcome === 'success');
  if (!useful) return 'failed';
  return errors.length || warnings.length ? 'partial' : 'done';
}
