// Store API المحلي: /store/v1/* — يخدم SSR (عبر VITE_API_URL) وSDK المتصفح (عبر store.api).
//
// الوضع الحي (live/record) = اتصال حقيقي كالمحرك الرسمي، بلا أي محاكاة:
//   وكيل شفاف إلى api.salla.dev لكل الطلبات (GET/POST/PUT/DELETE) بكل ترويساتها ومنها Authorization —
//   الدخول والتسجيل (iframe ‏accounts.salla.com الحقيقي) والسلة والمفضلة والعملة والبحث والطلبات كلها في سلة.
//   الكاش (45s) للقراءات العامة فقط: GET بلا توكن وخارج مسارات الزائر، ومفتاحه يشمل العملة والنطاق والنسخة.
//   الرجوع للبيانات المحلية عند بطء/انقطاع سلة: للقراءات العامة فقط؛ ما يخص الزائر يعيد خطأ سلة الحقيقي/503.
//
// الوضع المحلي (mock) — للعمل بلا اتصال:
//   1) المحاكاة المحلية (simulation.mjs): السلة/الدخول/المفضلة/الطلبات.
//   2) طلب مزامنة يكتب أو يخص الزائر ← 409 (المزامنة قراءة فقط).
//   3) مصدر البيانات:
//        mock   ← fixtures
//        record ← سلة (عبر قاطع الدائرة) + حفظ fixture
//        live   ← سلة + كاش 45s؛ عند انقطاع الاتصال: الكاش القديم ثم fixtures فورًا (إصلاح B2)
//        مزامنة ← طلب يحمل توكن المزامنة النشط: سلة دائمًا (أي وضع) + حفظ fixture
//   4) تذكّر المنتجات من كل رد GET (لتسعير السلة/المفضلة في المحاكاة) ثم الطبقات (overlays).
import { API_PREFIX, PORT, loadStudioConfig } from '../config.mjs';
import { findFixture, findSideFixture, normalizeQuery, saveFixture } from './fixtures.mjs';
import { findCategoryListFixture } from './catalog-fixtures.mjs';
import { findProductRouteFixture } from './product-routing-fixtures.mjs';
import { applyOverlays, originFor } from './overlays.mjs';
import { fetchUpstream, UpstreamUnavailable, responseShape, ENGINE_HEADERS } from './upstream.mjs';
import { storefronts, hasStorefrontLinks } from './storefront-links.mjs';
import { handleSimulation, rememberProducts, USER_SCOPED } from './simulation.mjs';
import { isSyncRequest, noteSynced } from '../live-sync.mjs';

const LIVE_TTL_MS = 45_000;
// مهلة الرد الحي حين يوجد بديل محلي (كاش قديم أو fixture مطابق): المحرك يتخلى عن طلبات SSR بعد 5000ms
// (ky timeout في store.settings/advertisements/apps/snippets) بينما مهلة سلة عندنا 8000ms — فكان بطء سلة
// يُسقط الصفحة إلى نسخة ناقصة رغم وجود البيانات محليًا. نرد بالبديل بعد المهلة ونكمل طلب سلة في الخلفية.
const LIVE_DEADLINE_MS = Math.max(500, Number(process.env.STUDIO_LIVE_DEADLINE_MS) || 3000);
const inflight = new Map(); // cacheKey -> Promise<{status, body}> — دمج الطلبات المتطابقة المتزامنة (SSR + المتصفح)
const LIVE_CACHE_MAX = 500;
let cacheGeneration = 0;
const liveCache = new Map(); // key -> { at, status, body }

/** طلبات POST للقراءة فقط (لا تغيّر شيئًا في المتجر) — تُمرَّر صعودًا في live. */
const SAFE_READ_POST = /^\/products\/(?:\d+\/price|search)$/;

/** سجل آخر الطلبات لتشخيص الاستوديو (/api-studio/requests). */
const REQUEST_LOG_MAX = 300;
export const requestLog = [];
export function logRequest(entry) {
  requestLog.push({ at: new Date().toISOString(), ...entry });
  if (requestLog.length > REQUEST_LOG_MAX) requestLog.splice(0, requestLog.length - REQUEST_LOG_MAX);
}

const langOf = (req, url) =>
  (url.searchParams.get('lang') || String(req.headers.lang || req.headers['accept-language'] || '').split(/[,;]/)[0] || 'ar')
    .trim()
    .toLowerCase();

function send(res, status, body, extra = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extra,
  });
  res.end(text);
}

async function readRaw(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 2 * 1024 * 1024) throw Object.assign(new Error('payload too large'), { statusCode: 413 });
    chunks.push(c);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

export function isStoreApiRequest(pathname) {
  return pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`);
}

/**
 * هل يصلح الرد للكاش المشترك؟ 2xx أو 404 JSON فقط (منتج غير موجود غير موجود للجميع). أما 401/403/429 وصفحات
 * Cloudflare (error 1010، Just a moment) فتخص الطالب نفسه (توقيعه/عنوانه/توكنه) — كاشها يسمّم الرد لكل من بعده
 * (رُصد: طلب أداة بـ User-Agent مرفوض أعاد 403 من الكاش لكل المتصفحات بعده).
 */
const cacheable = (r) => !r.raw && ((r.status >= 200 && r.status < 300) || r.status === 404);

function cacheSet(key, value) {
  liveCache.delete(key);
  liveCache.set(key, value);
  if (liveCache.size > LIVE_CACHE_MAX) liveCache.delete(liveCache.keys().next().value);
}
export function liveCacheStats() {
  return {
    entries: liveCache.size, max: LIVE_CACHE_MAX, inflight: inflight.size,
    ttl_ms: LIVE_TTL_MS,
    scope: 'unauthenticated public GET requests only',
    fallback: 'public reads only; never customer mutations or authenticated data',
  };
}
export function clearLiveCache() {
  cacheGeneration += 1;
  liveCache.clear();
  inflight.clear();
}

const localOnly = (apiPath) => ({
  status: 409,
  success: false,
  error: {
    code: 'LOCAL_SIMULATION_ONLY',
    message: `الاستوديو لا يكتب إلى سلة: ${apiPath} غير مدعوم في المحاكاة المحلية بعد`,
  },
});

/** مفتاح الكاش لقراءة عامة: كل ما يغيّر رد سلة لنفس المسار (اللغة، العملة، النطاق/الفرع، نسخة الثيم، شكل الرد). */
function cacheKeyFor(req, apiPath, url, lang, shape, storeId) {
  const h = req.headers;
  const vary = [storeId, h.currency, h['s-scope-type'], h['s-scope-id'], h['s-scope-allocation-id'], h['s-version-id']].map((v) => v || '').join('|');
  return `${req.method} ${apiPath}${url.search} #${lang} $${vary}${shape === 'engine' ? '' : ` ~${shape}`}`;
}

/**
 * توكن العميل للـ SSR على مضيف http غير محلي (IP الشبكة للجوال، studio.test): المحرك يكتب كوكي token
 * بعلامة Secure فيُسقطه المتصفح على http، فيصل SSR صفحات الحساب بلا توكن ويحوّل للدخول. نعكس توكن
 * Authorization الذي أرسله المحرك نفسه في كوكي غير Secure بالاسم والمسار ذاتهما (clearAuthTokenCookie
 * في المحرك يمسحه عند الخروج). على https وlocalhost لا نتدخل — كوكي المحرك يعمل كما هو.
 */
function mirrorTokenCookie(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
  if (!m) return null;
  // طلبات SSR الداخلية (127.0.0.1:PORT بلا x-forwarded-host) ليست متصفحًا — لا كوكي لها.
  if (!req.headers['x-forwarded-host'] && String(req.headers.host || '') === `127.0.0.1:${PORT}`) return null;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').replace(/:\d+$/, '');
  const secure = String(req.headers['x-forwarded-proto'] || '').startsWith('https') || ['localhost', '127.0.0.1', '[::1]'].includes(host);
  if (secure) return null;
  const current = /(?:^|;\s*)token=([^;]*)/.exec(String(req.headers.cookie || ''))?.[1];
  if (current === m[1]) return null;
  return `token=${m[1]}; Path=/; Max-Age=${60 * 60 * 24 * 30}; SameSite=Lax`;
}

export async function handleStoreApi(req, res, url) {
  if (req.method === 'OPTIONS') {
    // نفس الأصل دائمًا (المتصفح يصل عبر الاستوديو نفسه) — لا CORS مفتوح.
    res.writeHead(204, { allow: 'GET,POST,PUT,PATCH,DELETE,OPTIONS' });
    return res.end();
  }
  const started = Date.now();
  const { mode, storeId } = loadStudioConfig();
  if (!storeId) { req.resume?.(); return send(res, 428, { success: false, error: { code: 'STUDIO_SETUP_REQUIRED', message: 'اختر متجرًا أولًا من /editor' } }); }
  if (req.headers['x-studio-store'] && String(req.headers['x-studio-store']) !== storeId) {
    req.resume?.();
    return send(res, 409, { status: 409, success: false, error: { code: 'STUDIO_STORE_CHANGED', message: 'Store context changed; reload the editor' } });
  }
  const apiPath = url.pathname.slice(API_PREFIX.length) || '/';
  const lang = langOf(req, url);
  const generation = cacheGeneration;
  const shape = responseShape(req.headers);
  const scope = JSON.stringify([storeId, req.headers.currency || '', req.headers['s-scope-type'] || '', req.headers['s-scope-id'] || '', req.headers['s-scope-allocation-id'] || '', req.headers['s-version-id'] || '', shape]);
  const fxReq = { method: req.method, path: apiPath, query: normalizeQuery(url.searchParams), lang, scope };
  const ctx = { req, url, apiPath, lang, mode, storeId };
  const syncing = isSyncRequest(req);
  // حقيقي = live/record: لا محاكاة ولا حجب، وكيل شفاف (طلب المزامنة يبقى قراءة عامة بلا توكن).
  const real = mode !== 'mock' && !syncing;
  let source = mode;
  let status;
  let body;
  let upstreamRaw = null; // رد سلة كما هو (للردود غير JSON والفارغة في الوضع الشفاف)
  const extraHeaders = {};

  try {
    const rawBody = await readRaw(req);
    if (loadStudioConfig().storeId !== storeId || loadStudioConfig().mode !== mode) {
      return send(res, 409, { status: 409, success: false, error: { code: 'STUDIO_STORE_CHANGED', message: 'Store context changed while reading request' } });
    }

    // 1) المحاكاة — في الوضع المحلي فقط. الوضع الحي لا يحاكي شيئًا.
    const sim = real || syncing ? null : await handleSimulation({ req, url, apiPath, lang, rawBody, storeId, origin: originFor(req) });
    if (sim) {
      ({ status, body } = sim);
      if (sim.headers?.['set-cookie']) extraHeaders['set-cookie'] = sim.headers['set-cookie'];
      source = 'sim';
    } else {
      const remote = mode !== 'mock' || syncing;
      const userScoped = USER_SCOPED.test(apiPath);
      const isRead = req.method === 'GET' || (req.method === 'POST' && SAFE_READ_POST.test(apiPath));
      // قراءة عامة = يجوز كاشها والرد عليها بالبيانات المحلية: GET بلا توكن عميل وخارج مسارات الزائر.
      const publicRead = req.method === 'GET' && !userScoped && !req.headers.authorization;

      // 2) سياسة الكتابة — الوضع المحلي فقط (طلب مزامنة في mock). الوضع الحي يمرر كل شيء إلى سلة.
      if (remote && !real && (!isRead || userScoped)) {
        status = 409;
        body = localOnly(apiPath);
        source = 'blocked';
      } else if (remote) {
        // 3) سلة (قراءة فقط)
        // سلة تغيّر شكل بعض الردود حسب s-theme-type (component/list: حقول مسطّحة لـ React مقابل {component:{…}}
        // لـ Twig). طلب بلا الترويسة (SDK في المتصفح/أداة خارجية) لا يجوز أن يملأ كاش ما يقرؤه المحرك.
        // ولا يكفي s-theme-type وحده: بلا ترويسات الـ SDK (s-source/s-app-*) تعود المكوّنات المخصصة ملفوفة أيضًا.
        const cacheKey = cacheKeyFor(req, apiPath, url, lang, shape, storeId);
        const cached = publicRead || (!real && req.method === 'GET') ? liveCache.get(cacheKey) : null;
        if (cached && mode === 'live' && !syncing && Date.now() - cached.at < LIVE_TTL_MS) {
          ({ status, body } = cached);
          source = 'live-cache';
        } else {
          try {
            const fetchIt = () => fetchUpstream({ method: req.method, apiPath, search: url.search, reqHeaders: req.headers, storeId, body: rawBody, transparent: real });
            const canShare = publicRead && mode === 'live' && !syncing;
            let pending;
            if (canShare && inflight.has(cacheKey)) pending = inflight.get(cacheKey);
            else {
              pending = fetchIt();
              if (canShare) {
                inflight.set(cacheKey, pending);
                // يُكمل في الخلفية حتى لو رددنا بالبديل: نتيجة سلة المتأخرة تملأ الكاش للطلب التالي
                pending.then((r) => { if (generation === cacheGeneration && cacheable(r)) cacheSet(cacheKey, { at: Date.now(), status: r.status, body: r.body }); }, () => {})
                  .finally(() => { if (inflight.get(cacheKey) === pending) inflight.delete(cacheKey); });
              }
            }
            const local = canShare ? (cached ? { fixture: cached, stale: true } : (() => { const f = findFixture(fxReq, { strictCatalog: req.headers['x-studio-catalog'] === '1' }); return f && !f.approximate ? f : null; })()) : null;
            let timer;
            const winner = local
              ? await Promise.race([pending, new Promise((r) => { timer = setTimeout(() => r(null), LIVE_DEADLINE_MS); })]).finally(() => clearTimeout(timer))
              : await pending;
            if (winner) {
              ({ status, body } = winner);
              upstreamRaw = winner;
              if (syncing && (status < 200 || status >= 300 || body?.success === false))
                noteSynced(`${apiPath}${url.search}#${lang}`, false, req.headers['x-studio-sync'], status);
              source = syncing ? 'sync' : mode;
              Object.assign(extraHeaders, winner.headers || {});
              if (generation === cacheGeneration && (publicRead || syncing || (!real && req.method === 'GET')) && cacheable(winner)) {
                cacheSet(cacheKey, { at: Date.now(), status, body });
                if ((mode === 'record' || syncing) && (!syncing || (status >= 200 && status < 300 && body?.success !== false)) && !(shape !== 'engine' && /^\/component\/list/.test(apiPath))) {
                  saveFixture(fxReq, status, body);
                  noteSynced(`${apiPath}${url.search}#${lang}`, true, req.headers['x-studio-sync']);
                }
              }
            } else {
              ({ status, body } = local.fixture);
              source = local.stale ? 'slow-stale' : 'slow-fallback';
              extraHeaders['x-studio-upstream'] = `slow; >${LIVE_DEADLINE_MS}ms`;
            }
          } catch (err) {
            if (!(err instanceof UpstreamUnavailable)) throw err;
            if (syncing) noteSynced(`${apiPath}${url.search}#${lang}`, false, req.headers['x-studio-sync'], 503);
            // انقطاع: كاش قديم (أي عمر) ← fixture ← 503 — فورًا بلا انتظار مهلة لكل طلب.
            // في الوضع الحي للقراءات العامة فقط: سلة/دخول/مفضلة الزائر لا تُستبدل ببيانات محلية أبدًا.
            const hit = cached ? { fixture: cached } : real && !publicRead ? null : findFixture(fxReq, { strictCatalog: req.headers['x-studio-catalog'] === '1' });
            if (hit) {
              ({ status, body } = hit.fixture);
              source = cached ? 'stale-cache' : 'fallback';
            } else {
              status = 503;
              body = { status: 503, success: false, error: { code: 'UPSTREAM_UNAVAILABLE', message: err.message } };
              source = 'unavailable';
            }
            extraHeaders['x-studio-upstream'] = `down; ${err.reason}`;
          }
        }
      } else {
        // وضع mock: يُسمح بالـ fixtures القديمة بلا نطاق (allowLegacy) كآخر ملاذ — راجع findFixture.
        // النواقص الجانبية (شارات العروض/التقييم/الكاش باك + شحنات الطلب): نمط المسار
        // (شكل حقيقي مسجّل لمعرّف آخر) أو شكل فارغ صالح — راجع findSideFixture.
        const strictCatalog = req.headers['x-studio-catalog'] === '1';
        const hit = findFixture(fxReq, { allowLegacy: true, strictCatalog })
          || findCategoryListFixture(fxReq, { strictCatalog })
          || findProductRouteFixture(fxReq, { strictCatalog }) || findSideFixture(fxReq);
        if (hit) {
          ({ status, body } = hit.fixture);
          source = hit.kind === 'derived' ? 'mock~derived'
            : hit.kind === 'pattern' ? 'mock~pattern'
            : hit.kind === 'empty' ? 'mock~empty'
            : hit.legacy ? 'mock~legacy'
            : hit.approximate ? 'mock~' : 'mock';
        } else {
          status = 404;
          body = { status: 404, success: false, error: { message: `لا يوجد fixture لـ ${req.method} ${apiPath}` } };
          source = 'mock-miss';
        }
      }
      // 4) ذاكرة المنتجات لتسعير المحاكاة (الوضع المحلي فقط)
      if (!real && req.method === 'GET' && status < 400) rememberProducts(lang, apiPath, body, storeId, req.headers.currency);
    }
    // قائمة أقسام صفحة (component/list?hooks=…) بلا رد محفوظ/حي: سلة تعيد قائمة فارغة لا خطأ —
    // فتظهر أقسام المحرر المضافة لتلك الصفحة حتى في الوضع المحلي.
    if (status >= 400 && req.method === 'GET' && /^\/component\/list\/?$/.test(apiPath) && url.searchParams.has('hooks')) {
      status = 200;
      body = { status: 200, success: true, data: [] };
      source = `${source}+empty-hook`;
    }
    if (real && status < 400) {
      // فقط حين قبلت سلة التوكن (401 token_invalid لا يُعكس في كوكي)
      const cookie = mirrorTokenCookie(req);
      if (cookie) extraHeaders['set-cookie'] = cookie;
    }
    // رد سلة غير JSON (PDF/HTML) أو فارغ (204) يمر كما هو بلا طبقات
    if (real && upstreamRaw && (upstreamRaw.raw || upstreamRaw.empty)) {
      if (syncing && status >= 300) noteSynced(`${apiPath}${url.search}#${lang}`, false, req.headers['x-studio-sync'], status);
      logRequest({ method: req.method, path: apiPath, query: url.search, lang, status, source, ms: Date.now() - started });
      res.writeHead(status, {
        'cache-control': 'no-store',
        ...(upstreamRaw.raw ? { 'content-type': upstreamRaw.contentType || 'application/octet-stream' } : {}),
        'x-studio-source': source,
        ...extraHeaders,
      });
      return res.end(upstreamRaw.raw || undefined);
    }
    // Products can be requested before the first page/settings request. Discover the selected
    // store's hostname once (deduplicated), not from arbitrary product/external URLs.
    ctx.storefront = storefronts.remember(ctx, status, body) || storefronts.get(ctx);
    if (!ctx.storefront && hasStorefrontLinks(body)) ctx.storefront = await storefronts.resolve(ctx, status, body, async () => {
      const settingsReq = { ...fxReq, method: 'GET', path: '/store/settings',
        query: normalizeQuery(new URLSearchParams('include[]=store')) };
      const local = () => findFixture(settingsReq, { allowLegacy: mode === 'mock' })?.fixture;
      if (mode === 'mock') return local();
      try {
        return await fetchUpstream({ method: 'GET', apiPath: '/store/settings',
          search: '?include%5B%5D=store', storeId,
          reqHeaders: { ...ENGINE_HEADERS, lang }, transparent: false });
      } catch (error) {
        if (!(error instanceof UpstreamUnavailable)) throw error;
        return local();
      }
    });
    body = applyOverlays(ctx, status, body);
  } catch (err) {
    status = err.statusCode && err.statusCode < 500 ? err.statusCode : 502;
    body = { status, success: false, error: { message: String(err?.message || err) } };
    source = 'error';
    if (status === 502) console.error('[store-api]', apiPath, err);
  }

  if (syncing && (status >= 300 || body?.success === false)) noteSynced(`${apiPath}${url.search}#${lang}`, false, req.headers['x-studio-sync'], status);
  logRequest({ method: req.method, path: apiPath, query: url.search, lang, status, source, ms: Date.now() - started });
  send(res, status, body, { 'x-studio-source': source, ...extraHeaders });
}
