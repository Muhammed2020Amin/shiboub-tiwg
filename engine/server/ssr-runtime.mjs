// بيئة تشغيل SSR الخاصة بالاستوديو — بديل workerd.
// تستورد مدخل خادم TanStack Start من بيئة Vite «ssr» (ModuleRunner داخل Node، مع HMR للوحدات)
// وتمرّر له Request قياسيًا، ثم تبث الـ Response إلى Node دون تخزين.
import { Readable } from 'node:stream';
import { requestContext, draftIdFromRequest, draftInfo, savedMeta } from './theme-state.mjs';
import { simIdFromCookie, simulationAuthForPage } from './store-api/simulation.mjs';
import { loadStudioConfig, abcPublicHost } from './config.mjs';

const SERVER_ENTRY = 'virtual:tanstack-start-server-entry';

// ───────────── كاش إعدادات المحرك الرسمي (devSettingsCache) ─────────────
// المحرك يمسك رد store/settings ستين دقيقة بمفتاح = (الطريقة + الرابط + كل الترويسات) محسوبًا في
// خطّاف beforeRequest. ترويسة مسودتنا (x-studio-draft) تُضاف داخل مُغلّف fetch — أي بعد حساب المفتاح —
// فلا تبطل الكاش: كان SSR يقدّم رد المتجر الخام فلا تصل تعديلات الإعدادات/الألوان/الخط/الكود المخصص
// إلى المعاينة، بينما component/list (غير مخزّن) يعمل. آلية المحرك الرسمية لإبطاله هي كوكي
// twilight_dev_refresh (كما يفعل زر «Fetch fresh store data»)، فنشتقّه من مراجعة الحالة: يتغيّر عند كل
// تعديل فعلي فقط، فتبقى حماية سلة من تجاوز معدّل الطلبات ولا نعيد الجلب مع كل طلب.
// ── إضافة وضع البيانات والمتجر: تبديل live↔mock↔record أو تغيير store_id عند التشغيل كان يترك الكاش
// (60 دقيقة) يقدّم إعدادات الوضع السابق — store.api وlogin.url قديمتان في المعاينة (رُصد: بعد التبديل
// إلى mock بقي login.url = accounts.salla.com فتحل نافذة الدخول الحقيقية بدل /__studio/accounts،
// وذهب SDK إلى api.salla.dev مباشرة فلا تظهر السلة المحاكاة). التوكن يُشتق من الوضع نفسه الآن.
const DEV_REFRESH_COOKIE = 'twilight_dev_refresh';
const DEV_REFRESH_RE = /(?:^|;\s*)twilight_dev_refresh=[^;]*/g;

/** قيمة الكوكي: الوضع + المتجر + مراجعة الحالة المحفوظة + مراجعة المسودة (إن وُجدت). */
export function devRefreshToken(draftId, config = loadStudioConfig()) {
  const { mode, storeId } = config;
  const d = draftId ? draftInfo(draftId, storeId) : null;
  return `${mode}:${storeId}:${savedMeta(storeId).revision}${d ? `.${draftId}.${d.revision}` : ''}`;
}

/** يضبط الكوكي داخل ترويسة cookie (يستبدل أي قيمة سابقة له). */
export function withDevRefreshCookie(cookieHeader, token) {
  const rest = String(cookieHeader || '').replace(DEV_REFRESH_RE, '').replace(/^[\s;]+|[\s;]+$/g, '');
  return rest ? `${rest}; ${DEV_REFRESH_COOKIE}=${token}` : `${DEV_REFRESH_COOKIE}=${token}`;
}

/** الـ origin العام كما يراه المتصفح (المعاينة خلف وكيل https). */
export function publicOrigin(req) {
  // بوابة لوحة المعاينة تعيد كتابة Host وترويسات الوكيل إلى نطاقها الداخلي، وتضع نطاق
  // الزائر الحقيقي في ترويسة Abc — نستمد منه الأصل الصحيح https (config.mjs يوثّق الثقة).
  const abc = abcPublicHost(req);
  if (abc) return `https://${abc}`;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
  return `${proto}://${host}`;
}

function toWebRequest(req, res, cookie) {
  const url = new URL(req.originalUrl || req.url || '/', publicOrigin(req));
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (k.startsWith(':') || v == null) continue;
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else headers.set(k, String(v));
  }
  if (cookie) headers.set('cookie', cookie);
  const hasBody = !['GET', 'HEAD'].includes(req.method || 'GET');
  const ctrl = new AbortController();
  req.once('close', () => {
    if (!req.complete) ctrl.abort();
  });
  // انقطاع العميل أثناء بث الرد (المحرر يغيّر src الإطار قبل اكتمال الصفحة — شائع جدًا): بدون هذا لا تعلم
  // TanStack بالمغادرة فيبقى عارض SSR ومحمّلاته ومؤقّته حيًّا حتى «Stream lifetime exceeded» بعد 120s.
  // transformStreamWithRouter يفكّك كل شيء فور إلغاء request.signal.
  res?.once('close', () => {
    if (!res.writableFinished) ctrl.abort(new Error('client disconnected'));
  });
  return new Request(url, {
    method: req.method,
    headers,
    body: hasBody ? Readable.toWeb(req) : undefined,
    duplex: hasBody ? 'half' : undefined,
    signal: ctrl.signal,
  });
}

// المحرك يبني intended_to (تحويل الزائر لصفحة العميل) بـ https لأي مضيف غير loopback
// (request-host.ts → requestOriginOf). على http عبر الشبكة المحلية (جوال على 192.168.x.x:5180) يعود
// المستخدم بعد الدخول إلى https غير موجود. نصحّح البروتوكول في ترويسة Location فقط — المحرك لا يُعدَّل.
export function fixIntendedTo(location, origin) {
  if (!location || !origin.startsWith('http://') || !location.includes('intended_to=')) return location;
  const host = origin.slice('http://'.length);
  return location.split(encodeURIComponent(`https://${host}`)).join(encodeURIComponent(`http://${host}`));
}

async function sendWebResponse(res, webRes, origin, localCookies = []) {
  const headers = {};
  webRes.headers.forEach((value, key) => {
    if (key === 'set-cookie') return;
    headers[key] = key === 'location' && origin ? fixIntendedTo(value, origin) : value;
  });
  const cookies = [...(webRes.headers.getSetCookie?.() || []), ...localCookies];
  if (cookies.length) headers['set-cookie'] = cookies;
  // صفحات SSR في وضع التطوير يجب ألا تُخزَّن أبدًا: بدون هذه الترويسة يلجأ المتصفح
  // للتخزين الاستدلالي، فيبقى الزائر (وإطار المحرر) على نسخة قديمة معطوبة حتى بعد
  // إصلاح الخادم — وهي إحدى أسباب «الصفحة تعلق في الهيكل/Skeleton» بعد الترقيعات.
  // Vite يضبط ترويسات الأصول بنفسه (تُطبَّق لاحقًا فتسبق هذه)، وهذا خاص بصفحات HTML فقط.
  const contentType = String(headers['content-type'] || webRes.headers.get('content-type') || '');
  if (contentType.includes('text/html') && !headers['cache-control'] && !webRes.headers.get('cache-control')) {
    headers['cache-control'] = 'no-store';
  }
  res.writeHead(webRes.status, webRes.statusText, headers);
  if (!webRes.body) return res.end();
  const stream = Readable.fromWeb(webRes.body);
  await new Promise((resolve) => {
    stream.on('error', (err) => {
      if (!res.destroyed && !res.writableEnded) console.error('[studio:ssr] stream error', err);
      res.end();
      resolve();
    });
    res.on('close', () => {
      stream.destroy();
      resolve();
    });
    stream.pipe(res);
    stream.on('end', resolve);
  });
}

/**
 * محاكاة توقيع workerd: fetch(request, env, ctx).
 * env = متغيرات الـ worker (wrangler vars) — نمرر VITE_* و SENTRY_DSN من بيئة العملية.
 * ctx = ExecutionContext: waitUntil يُنفَّذ في الخلفية ويُسجَّل فشله دون إسقاط الطلب.
 */
function workerEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (k.startsWith('VITE_') || k === 'SENTRY_DSN') env[k] = v;
  return env;
}
function executionContext() {
  return {
    waitUntil(promise) {
      Promise.resolve(promise).catch((err) => console.warn('[studio:ssr] waitUntil rejected:', err?.message || err));
    },
    passThroughOnException() {},
    props: {},
  };
}

export function createSsrHandler(vite) {
  const serverEnv = vite.environments.ssr;
  if (!serverEnv?.runner) throw new Error('بيئة Vite «ssr» ليست RunnableDevEnvironment — هل بقيت إضافة workerd؟');
  return createFetchSsrHandler({ loadEntry: () => serverEnv.runner.import(SERVER_ENTRY),
    fixStacktrace: err => vite.ssrFixStacktrace(err) });
}

// Share request scope, simulation cookies, cancellation and streaming between
// the existing development runner and the optional precompiled worker.
export function createFetchSsrHandler({ loadEntry, fixStacktrace = () => {}, production = false }) {
  return async function handleSsr(req, res) {
    // مسودة المحرر لهذه الصفحة (?_draft= أو x-studio-draft) تنتقل لكل fetch داخلي عبر ALS.
    const config = loadStudioConfig();
    const pageUrl = new URL(req.url || '/', 'http://studio.local');
    if (pageUrl.searchParams.has('_store') && pageUrl.searchParams.get('_store') !== config.storeId) {
      res.writeHead(409, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      return res.end('Store context changed; reload the editor');
    }
    const draftId = draftIdFromRequest(req, pageUrl);
    // كوكي تحديث الإعدادات مشتقٌّ من مراجعة الحالة: يُبطل كاش المحرك عند كل تعديل (انظر الأعلى).
    const auth = config.mode === 'mock' && process.env.STUDIO_SIM_DISABLE !== '1'
      ? simulationAuthForPage(req, config.storeId) : { cookie: req.headers.cookie, setCookies: [] };
    const cookie = withDevRefreshCookie(auth.cookie, devRefreshToken(draftId, config));
    const webReq = toWebRequest(req, res, cookie);
    if (production) {
      // Overwrite, never trust incoming dispatcher headers or a URL's storeId.
      webReq.headers.set('x-studio-runtime', 'production-v1');
      webReq.headers.set('x-studio-store', config.storeId);
    }
    // هوية زائر المحاكاة (كوكي) وجلسة المزامنة (ترويسة من زاحف المزامنة الداخلي) تنتقلان كذلك.
    const simId = simIdFromCookie(req.headers.cookie, config.storeId);
    const syncToken = typeof req.headers['x-studio-sync'] === 'string' ? req.headers['x-studio-sync'] : null;
    try {
      const mod = await loadEntry();
      await requestContext.run({ storeId: config.storeId, draftId, simId, syncToken }, async () => {
        const webRes = await mod.default.fetch(webReq, workerEnv(), executionContext());
        await sendWebResponse(res, webRes, publicOrigin(req), auth.setCookies);
      });
    } catch (err) {
      if (webReq.signal.aborted) return res.end(); // العميل غادر — ليس خطأ SSR
      try {
        fixStacktrace(err);
      } catch {}
      console.error('[studio:ssr]', err);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><meta charset="utf-8"><title>SSR error</title><body dir="ltr" style="font:14px monospace;padding:24px"><h2>SSR error</h2><pre>${String(err?.stack || err).replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'))}</pre>`
      );
    }
  };
}
