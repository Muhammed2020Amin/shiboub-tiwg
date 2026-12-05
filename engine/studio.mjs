#!/usr/bin/env node
import { ENGINE_LOCALES } from './client/locales.js';
// Shiboub React Dev Studio — نقطة الدخول.
// خادم Node واحد على 0.0.0.0:5180 يجمع:
//   /store/v1/*      Store API محلي (mock / record / live) يخدم SSR وSDK المتصفح
//   /api-studio/*    تشخيص وإدارة الاستوديو
//   كل ما عدا ذلك   ← Vite (HMR + أصول) ← TanStack Start SSR للثيم دون تعديل
import http from 'node:http';
import { handleFirstRun } from './server/first-run.mjs';
import { isPrivateStudioPath } from './server/file-access.mjs';
import {
  PORT,
  HOST,
  INTERNAL_API_BASE,
  INTERNAL_ORIGIN,
  API_PREFIX,
  THEME_ROOT,
  loadStudioConfig,
} from './server/config.mjs';
import { handleStoreApi, isStoreApiRequest, logRequest } from './server/store-api/index.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleStudioApi, isStudioApiRequest } from './server/studio-api.mjs';
import { installHtmlRewrite } from './server/html-rewrite.mjs';
import { installCompression } from './server/compression.mjs';
import { registerOverlay } from './server/store-api/overlays.mjs';
import { themeSettingsOverlay, homeLayoutOverlay, hookBlocksOverlay, menusOverlay } from './server/store-api/theme-overlay.mjs';
import { initializeStoreState, installDraftFetch, refreshSchema } from './server/theme-state.mjs';
import { handleEditorApi, isEditorApiRequest, serveEditorStatic, hostAllowed } from './server/editor-api.mjs';
import { runtimeMode } from './server/production-artifact.mjs';
import { createSsrHandler, publicOrigin } from './server/ssr-runtime.mjs';
import { simulationOverlay } from './server/store-api/sim-overlay.mjs';
import { handleSimPages } from './server/sim-pages.mjs';
import { commerceProfile } from './server/store-api/simulation-commerce.mjs';
import { installSimulationStorage } from './client/simulation-storage.js';
import { initializeStoreResources } from './server/store-resources.mjs';
import { initializeSimulation, onSimChange, simSummary } from './server/store-api/simulation.mjs';
import { onSyncProgress } from './server/live-sync.mjs';
import { onHealthChange } from './server/store-api/upstream.mjs';
import { broadcast } from './server/editor-api.mjs';
import { handleRecommendations, isRecommendationsRequest } from './server/recommendations-api.mjs';

const CLIENT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'client');
const STUDIO_CLIENT_TAG = '<script type="module" src="/__studio/client.js" data-studio-client></script>';
// تحليلات سلة (_app/e/api/s/page|track) تُخدم على نطاق المتجر نفسه نسبةً إلى store.url.
const ANALYTICS_RE = new RegExp(`^/(?:(?:${ENGINE_LOCALES.join('|')})/)?_app/e/`);

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 22)) {
  console.error(`[studio] يتطلب Node ≥ 22.22 (الحالي ${process.versions.node}).`);
  process.exit(1);
}

const production = runtimeMode() === 'production';
if (production) process.env.NODE_ENV = 'production';
const studio = loadStudioConfig();
initializeStoreResources();
initializeSimulation();
initializeStoreState();

// سجلات تتبّع المحرك الرسمي في وضع التطوير (HomeComponentRenderer RENDER/MOUNT لكل قسم في كل طلب SSR)
// تُغرق سجل الاستوديو وتخفي ما يهم. لا نعدّل المحرك — نرشّحها من الطرفية فقط (STUDIO_VERBOSE=1 يعيدها).
if (process.env.STUDIO_VERBOSE !== '1') {
  const ENGINE_TRACE = /^\[HomeComponentRenderer\] (?:RENDER|MOUNT|UNMOUNT):/;
  const origLog = console.log.bind(console);
  console.log = (...args) => (typeof args[0] === 'string' && ENGINE_TRACE.test(args[0]) ? undefined : origLog(...args));
  // أخطاء ky (HTTPError/TimeoutError) يطبعها المحرك كاملة مع كائن Request (~60 سطرًا لكل مهلة):
  // نختصرها إلى سطر «الاسم: الرسالة» — الرسالة تحمل الطريقة والرابط والحالة، وهي كل ما يلزم للتشخيص.
  const compact = (a) => (a instanceof Error && (a.request || a.response) ? `${a.name}: ${a.message}` : a);
  // مغادرة العميل أثناء البث (ssr-runtime يلغي request.signal بسبب «client disconnected») تجعل TanStack
  // تطبع سبب الإلغاء كخطأ unhandled، وتطبع CancelledError (silent) عند تفريغ QueryCache — نتيجتان متوقعتان لا أخطاء.
  const isDisconnect = (a) => a instanceof Error && (a.message === 'client disconnected' || a.cause?.message === 'client disconnected');
  const isSilentCancel = (a) => a && typeof a === 'object' && a.silent === true && /Cancelled/.test(a.constructor?.name || a.name || '');
  for (const level of ['error', 'warn']) {
    const orig = console[level].bind(console);
    console[level] = (...args) => (args.some((a) => isDisconnect(a) || isSilentCancel(a)) ? undefined : orig(...args.map(compact)));
  }
}

// يجب ضبطها قبل تحميل Vite: المحرك يقرأها عند تحميل وحداته (STORE_API_BASE يُحسب مرة واحدة).
process.env.VITE_API_URL = INTERNAL_API_BASE;
process.env.VITE_STORE_DOMAIN = studio.storeId || ''; // Never inherit an unrelated framework/demo .env value.

const productionHost = production
  ? await (await import('./server/production-host.mjs')).createProductionHost(THEME_ROOT) : null;
let viteMiddlewares = null;
let ssrHandler = productionHost?.handleSsr || null;
let viteStarting;
async function ensureVite() {
  if (productionHost) return;
  if (viteStarting) return viteStarting;
  if (!loadStudioConfig().storeId) return;
  process.env.VITE_STORE_DOMAIN = loadStudioConfig().storeId;
  viteStarting = (async () => {
    const { createViteHost } = await import('./server/vite-host.mjs');
    const { vite } = await createViteHost({ httpServer: server });
    ssrHandler = createSsrHandler(vite);
    await refreshSchema().catch((err) => console.warn('[studio] المخطط:', err?.message || err));
    viteMiddlewares = vite.middlewares;
    console.log('[studio] جاهز → /editor · /api-studio/status');
  })();
  return viteStarting;
}
/** كاش محتوى ملفات عميل الاستوديو — { file → { mtimeMs, body } } (يُطلب مع كل صفحة). */
const clientFileCache = new Map();

// طبقات إعدادات الثيم (المحفوظ + مسودة المحرر) فوق ردود Store API، وربط SSR بالمسودة.
registerOverlay(themeSettingsOverlay);
registerOverlay(homeLayoutOverlay);
registerOverlay(hookBlocksOverlay);
registerOverlay(menusOverlay);
// المحاكاة: login.url ← صفحة الحسابات المحلية، وuser ← حساب المحاكاة عند وجود JWT صالح.
registerOverlay(simulationOverlay);
installDraftFetch(INTERNAL_ORIGIN);

// أحداث لوحة البيانات في المحرر عبر قناة SSE نفسها.
const simTimers = new Map();
onSimChange(({ store_id }) => {
  clearTimeout(simTimers.get(store_id));
  simTimers.set(store_id, setTimeout(() => {
    simTimers.delete(store_id); broadcast('sim-change', simSummary(store_id));
  }, 150));
});
onSyncProgress((p) => broadcast('sync-progress', p));
onHealthChange((h) => broadcast('upstream', h));

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://studio.local');
  try {
    if (isPrivateStudioPath(req.url)) {
      res.writeHead(403, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      return res.end('Forbidden');
    }
    // ضغط كل المسارات النصية (HTML/JSON/JS) حسب Accept-Encoding — يُثبَّت قبل
    // installHtmlRewrite (الذي يأتي لاحقًا لمسار الصفحة) فيكون الضغط طبقة داخلية.
    installCompression(res);
    // Vite no longer guards preview/static requests in the prebuilt runtime.
    // Keep the Studio allowlist, including validation of the real proxy hop.
    if (production && (!hostAllowed(req.headers.host)
      || (req.headers['x-forwarded-host'] && !hostAllowed(req.headers['x-forwarded-host'])))) {
      req.resume();
      res.writeHead(403, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      return res.end('Host not allowed');
    }
    if (handleFirstRun(req, res, url)) return;
    if (isStoreApiRequest(url.pathname)) return await handleStoreApi(req, res, url);
    if (isStudioApiRequest(url.pathname)) return await handleStudioApi(req, res, url);
    if (isEditorApiRequest(url.pathname)) return await handleEditorApi(req, res, url);
    if (['/editor', '/editor/'].includes(url.pathname)) await ensureVite();
    if (await serveEditorStatic(req, res, url)) return;
    // صفحات المحاكاة: الدخول (iframe) والدفع
    if (url.pathname.startsWith('/__studio/') && (await handleSimPages(req, res, url))) return;
    // ملفات عميل الاستوديو
    if (url.pathname.startsWith('/__studio/')) {
      const clientFiles = new Map([
        ['/__studio/client.js', 'studio-client.js'],
        ['/__studio/setup.js', 'setup.js'],
        ['/__studio/client/transport.js', 'transport.js'],
        ['/__studio/client/event-connection.js', 'event-connection.js'],
        ['/__studio/client/refresh-safety.js', 'refresh-safety.js'],
        ['/__studio/client/navigation.js', 'navigation.js'],
        ['/__studio/client/storefront-url.js', 'storefront-url.js'],
        ['/__studio/client/page-paths.js', 'page-paths.js'],
        ['/__studio/client/locales.js', 'locales.js'],
        ['/__studio/client/catalog-pages.js', 'catalog-pages.js'],
      ]);
      const name = clientFiles.get(url.pathname);
      const file = name && path.join(CLIENT_DIR, name);
      if (file) {
        // كاش بمtime: تُقرأ مرة لكل تغيير ملف (يُطلب مع كل تحميل صفحة) بدل قراءة متزامنة كل مرة.
        let stat = null;
        try {
          stat = fs.statSync(file);
        } catch {
          stat = null;
        }
        if (stat && !stat.isDirectory()) {
          let entry = clientFileCache.get(file);
          if (!entry || entry.mtimeMs !== stat.mtimeMs) {
            entry = { mtimeMs: stat.mtimeMs, body: fs.readFileSync(file) };
            clientFileCache.set(file, entry);
          }
          res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
          return res.end(entry.body);
        }
      }
      res.writeHead(404);
      return res.end();
    }
    if (ANALYTICS_RE.test(url.pathname)) {
      logRequest({ method: req.method, path: url.pathname, query: url.search, status: 200, source: 'analytics', ms: 0 });
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      return res.end('{"status":200,"success":true,"data":{}}');
    }
    if (isRecommendationsRequest(url.pathname)) return await handleRecommendations(req, res, url);
    // زر ⚙ الرسمي (DevSettingsWidget) يفتح ‎/__twilight/editor‎ — نوجّهه لمحرر الاستوديو.
    if (url.pathname === '/__twilight/editor' || url.pathname === '/__twilight/editor/') {
      res.writeHead(302, { location: `/editor${url.search}` });
      return res.end();
    }
    if (productionHost && await productionHost.serveStatic(req, res, url)) return;
    if (!productionHost && !viteMiddlewares && loadStudioConfig().storeId) await ensureVite();
    if (!ssrHandler || (!productionHost && !viteMiddlewares)) {
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '2' });
      return res.end('الاستوديو يبدأ… أعد التحميل بعد ثوانٍ');
    }
    // الـ origin الداخلي (apiBase + store.api + store.url) ← origin الزائر العام، مطلقًا.
    const runtime = loadStudioConfig();
    const runtimeConfig = JSON.stringify({ mode: runtime.mode, storeId: runtime.storeId,
      ...(runtime.mode === 'mock' ? { pricing: commerceProfile(runtime.storeId) } : {}) });
    // تعليق تعريف <salla-social-share> من الـ SDK حتى ترطيب محتوى الصفحة الحالية:
    // الـ SDK يُعرّف العنصر عند تحميل وحدته (~250ms) ويُعيد كتابة أبناءه (يزيل مرساة
    // <span slot="widget"> من SSR) قبل أن يصل React إلى الترطيب، فيفشل ترطيب صفحة
    // الويش-ليست ويعيد بناء الشجرة. السكربت يؤجّل التعريف ويُطلقه عند حدث
    // studio:router-ready (بعد تأثير StudioPageHydrated الذي يؤكد ترطيب مسار الصفحة)،
    // أو بعد 20s كحد أقصى أمان. سكربت كلاسيكي في مقدمة head يُنفَّذ أثناء التحليل
    // قبل وحدة الـ SDK (type=module تُؤجَّل).
    installHtmlRewrite(res, [
      ['<head>', `<head><script type="application/json" id="studio-runtime-config">${runtimeConfig}</script><script>(${installSimulationStorage.toString()})(${runtimeConfig});</script><script>(function () {
  var queue = [], orig = CustomElementRegistry.prototype.define, flushed = false, t0 = Date.now();
  window.addEventListener('studio:router-ready', function () { window.__shiboubHydrated = true; });
  var flush = function () {
    if (flushed) return;
    if (!window.__shiboubHydrated && Date.now() - t0 < 20000) { setTimeout(flush, 40); return; }
    flushed = true;
    CustomElementRegistry.prototype.define = orig;
    for (var i = 0; i < queue.length; i++) orig.apply(customElements, queue[i]);
    queue.length = 0;
  };
  CustomElementRegistry.prototype.define = function (name) {
    if (name === 'salla-social-share') { queue.push(arguments); setTimeout(flush, 0); return; }
    return orig.apply(this, arguments);
  };
})();</script>`],
      [INTERNAL_ORIGIN, publicOrigin(req)],
      ['</body>', `${STUDIO_CLIENT_TAG}</body>`],
    ]);
    // أصول Vite/HMR أولًا، وما لم تخدمه Vite يذهب إلى SSR (مثل workerd في الإنتاج).
    if (productionHost) await ssrHandler(req, res);
    else viteMiddlewares(req, res, () => { ssrHandler(req, res); });
  } catch (err) {
    console.error('[studio] request error', err);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(String(err?.stack || err));
  }
});

// ── إصلاح مصافحة HMR خلف بوابة المعاينة ──
// Vite ≥ 8 يشترط البروتوكول الفرعي «vite-hmr» في طلب الترقية، وإلا تجاهله بصمت
// فتعلق مصافحة WebSocket إلى الأبد (لا 101 ولا رفض — تم التحقق بـ curl خام).
// gatewayHmrPlugin (vite-host.mjs) ينزع البروتوكول من عميل Vite المُخدَم لأن بوابة
// المعاينة تُسقط الترويسة أصلًا — فيصل الطلب هنا بلا بروتوكول فيتجاهله Vite.
// الحل: هذا المستمع يُسجَّل قبل مستمع Vite (ترتيب EventEmitter) فيعيد حقن البروتوكول
// في «الطلب» فقط، ثم يجرد رد 101 من «Sec-WebSocket-Protocol» لأن المتصفح لم يطلبه
// ويجب ألا يؤكَّد له (RFC 6455 §4.1). فحص التوكن والمضيف داخل Vite يبقى كما هو.
server.on('upgrade', (req, socket) => {
  const proto = req.headers['sec-websocket-protocol'];
  if (proto === 'vite-ping') return;
  if (typeof proto === 'string' && proto.split(',').map((s) => s.trim()).includes('vite-hmr')) return;
  req.headers['sec-websocket-protocol'] = 'vite-hmr';
  const write = socket.write.bind(socket);
  socket.write = (chunk, encoding, callback) => {
    // مصافحة ws تُكتب سلسلة واحدة تبدأ بـ «HTTP/1.1 101» (ws 8.21 — completeUpgrade).
    if (typeof chunk === 'string' && chunk.startsWith('HTTP/1.1 101')) {
      chunk = chunk.replace(/Sec-WebSocket-Protocol:[^\r\n]*\r\n/i, '');
      socket.write = write;
    }
    return typeof encoding === 'function' ? write(chunk, encoding) : write(chunk, encoding, callback);
  };
});

server.listen(PORT, HOST, async () => {
  console.log(`[studio] يستمع على http://${HOST}:${PORT}  (الثيم: ${THEME_ROOT})`);
  console.log(`[studio] وضع البيانات: ${studio.mode} · المتجر: ${studio.storeId}`);
  console.log(`[studio] runtime: ${production ? 'production (prebuilt; no Vite/HMR)' : 'development (Vite/HMR)'}`);
  try {
    if (!studio.storeId) {
      console.log(`[studio] يلزم اختيار متجر → http://localhost:${PORT}/editor (لن يُختَر متجر عرض تلقائيًا)`);
      return;
    }
    await ensureVite();
    if (productionHost) console.log('[studio] جاهز → /editor · /api-studio/status (production)');
    if (studio.mode !== 'mock') {
      // Provider-owned domain validation also applies to public preview hosts.
      console.log('[studio] الوضع الحي حقيقي بالكامل (لا محاكاة). الدخول يتطلب نطاقًا تقبله نافذة سلة الرسمية؛ جاهزية SDK وحدها لا تثبت نجاح الدخول.');
    }
  } catch (err) {
    console.error('[studio] فشل تشغيل Vite:', err);
    process.exitCode = 1;
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));

// ───────────── متانة العملية ─────────────
server.on('error', (err) => {
  // بلا هذا المعالج يظهر خطأ EADDRINUSE كاستثناء غير معالَج بمكدّس طويل بلا سبب واضح.
  if (err?.code === 'EADDRINUSE') console.error(`[studio] المنفذ ${PORT} محجوز — أوقف النسخة الأخرى أو شغّل بـ PORT=<منفذ آخر>`);
  else console.error('[studio] خطأ في الخادم:', err);
  process.exit(1);
});
// وعد مرفوض بلا معالَج (شائع في مسارات غير منتظَرة): نسجّله ونكمل — إسقاط الاستوديو على خطأ عابر
// في التطوير يقطع جلسة المحرر كلها. أما الاستثناء غير المعالَج فالحالة بعده غير محدَّدة: نسجّله ونخرج.
process.on('unhandledRejection', (err) => console.error('[studio] وعد مرفوض بلا معالَج:', err?.stack || err));
process.on('uncaughtException', (err) => {
  console.error('[studio] استثناء غير معالَج:', err?.stack || err);
  process.exit(1);
});
