import { runtimeMode } from './production-artifact.mjs';
import { initializeStoreState } from './theme-state.mjs';
import { initializeStoreResources } from './store-resources.mjs';
// /api-studio/* — حالة الاستوديو، سجل طلبات الـ Store API، تبديل وضع البيانات.
import fs from 'node:fs';
import path from 'node:path';
import { loadStudioConfig, saveStudioConfig, requireStoreConfig, THEME_ROOT } from './config.mjs';
import { requestLog, clearLiveCache, liveCacheStats } from './store-api/index.mjs';
import { allFixtures, reloadFixtures } from './store-api/fixtures.mjs';
import { upstreamHealth } from './store-api/upstream.mjs';
import { initializeSimulation, simSummary, resetSimulation, configureCommerce } from './store-api/simulation.mjs';
import { assertSyncIdle, diagnose, startSync, syncStatus, restore, listBackups } from './live-sync.mjs';
import { assertMutationAllowed, hostAllowed, readJsonBody, broadcast } from './editor-api.mjs';

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body, null, 2));
};

// نفس قارئ المحرر (حد 64KB → 413، JSON تالف → 400) — كان الخطأ يُبتلع بـ catch(() => ({}))
// فيُنفَّذ الطلب بجسم فارغ ويرجع 200 مضلِّلًا، وكان for-await يقطع المقبس قبل الرد.
const readStudioBody = (req) => readJsonBody(req, 64 * 1024);

/**
 * حماية نقاط الكتابة — نفس حارس المحرر (assertMutationAllowed): مضيف من القائمة المسموحة
 * (ضد DNS rebinding) + Origin مطابق للمضيف إن أُرسل (ضد CSRF). كانت هنا فحص Origin فقط.
 */
function sameOrigin(req) {
  try {
    assertMutationAllowed(req);
    return true;
  } catch {
    return false;
  }
}

// تأخر حلقة الأحداث — مؤشر الحجب المتزامن (SSR/تحويلات Vite/السجلات). يُصفَّر عند كل قراءة.
import { monitorEventLoopDelay } from 'node:perf_hooks';
const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();
function eventLoopStats() {
  const ms = (n) => Math.round(n / 1e6);
  const out = { p50_ms: ms(loopDelay.percentile(50)), p99_ms: ms(loopDelay.percentile(99)), max_ms: ms(loopDelay.max), since_s: Math.round((Date.now() - loopSince) / 1000) };
  loopDelay.reset();
  loopSince = Date.now();
  return out;
}
let loopSince = Date.now();

// ملف CPU قصير (STUDIO_DEBUG=1): أثقل الدوال بالزمن الذاتي — لتشخيص ما يحجب الخيط الرئيسي.
async function cpuProfile(ms) {
  const { Session } = await import('node:inspector/promises');
  const session = new Session();
  session.connect();
  try {
    await session.post('Profiler.enable');
    await session.post('Profiler.setSamplingInterval', { interval: 1000 });
    await session.post('Profiler.start');
    await new Promise((r) => setTimeout(r, ms));
    const { profile } = await session.post('Profiler.stop');
    const dt = profile.timeDeltas || [];
    const self = new Map();
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    (profile.samples || []).forEach((id, i) => self.set(id, (self.get(id) || 0) + (dt[i] || 0)));
    const agg = new Map();
    let total = 0;
    for (const [id, us] of self) {
      const cf = byId.get(id)?.callFrame || {};
      const file = (cf.url || '').replace(/^.*node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?/, '').replace(/^file:\/\/.*?\/shiboub-react\//, '');
      const key = `${cf.functionName || '(anon)'}  ${file}:${(cf.lineNumber ?? -1) + 1}`;
      agg.set(key, (agg.get(key) || 0) + us);
      total += us;
    }
    const top = [...agg].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, us]) => ({ ms: Math.round(us / 1000), pct: +(100 * us / (total || 1)).toFixed(1), fn: k }));
    return { window_ms: ms, sampled_ms: Math.round(total / 1000), top };
  } finally {
    session.disconnect();
  }
}

let engineVer;
function engineVersion() {
  if (engineVer === undefined) {
    try {
      engineVer = JSON.parse(fs.readFileSync(path.join(THEME_ROOT, 'node_modules/@salla.sa/twilight-theme-engine/package.json'), 'utf8')).version;
    } catch { engineVer = null; }
  }
  return engineVer;
}

export const isStudioApiRequest = (p) => p.startsWith('/api-studio/');

export async function handleStudioApi(req, res, url) {
  // SEC-1: قراءات الاستوديو (state/sim/status/…) مقيّدة بالمضيف؛ هذا ليس تسجيل دخول.
  if ((req.method === 'GET' || req.method === 'HEAD') && !hostAllowed(req.headers.host)) {
    return json(res, 403, { error: 'Host not allowed' });
  }
  try {
    if (!['/api-studio/status', '/api-studio/mode'].includes(url.pathname)) requireStoreConfig();
    return await route(req, res, url);
  } catch (err) {
    const status = err.statusCode || (err instanceof SyntaxError ? 400 : 500);
    if (status >= 500) console.error('[api-studio]', err);
    if (res.headersSent) return res.end();
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(status === 413 && { connection: 'close' }) });
    res.end(JSON.stringify({ ok: false, error: String(err.message || err) }));
  }
}

async function route(req, res, url) {
  const p = url.pathname;
  if (p === '/api-studio/status') {
    const cfg = loadStudioConfig();
    const sim = cfg.storeId ? simSummary(cfg.storeId) : null; // نداء واحد للحالة (كان يُستدعى مرتين في نفس الرد)
    return json(res, 200, {
      ok: true,
      mode: cfg.mode,
      runtime: runtimeMode(),
      store_id: cfg.storeId,
      configuration_required: !cfg.storeId,
      fixtures: allFixtures().length,
      node: process.versions.node,
      engine: engineVersion(),
      upstream: upstreamHealth(),
      sync: syncStatus(),
      event_loop: eventLoopStats(),
      memory: (({ rss, heapUsed, heapTotal, external, arrayBuffers }) => ({ rss_mb: rss >> 20, heap_used_mb: heapUsed >> 20, heap_total_mb: heapTotal >> 20, external_mb: external >> 20, buffers_mb: arrayBuffers >> 20 }))(process.memoryUsage()),
      live_cache: liveCacheStats(),
      simulation: sim ? { otp_code: sim.otp_code, accounts: sim.accounts.length } : null,
    });
  }
  // ── المزامنة الحية (قراءة فقط من سلة) ──
  if (p === '/api-studio/live' && req.method === 'GET') return json(res, 200, await diagnose());
  if (p === '/api-studio/sync') {
    if (req.method === 'GET') return json(res, 200, { sync: syncStatus(), upstream: upstreamHealth(), backups: listBackups() });
    if (req.method !== 'POST') return json(res, 405, { error: 'GET|POST' });
    if (!sameOrigin(req)) return json(res, 403, { error: 'cross-origin' });
    try {
      return json(res, 202, { ok: true, sync: await startSync() });
    } catch (err) {
      return json(res, err.statusCode || 500, { ok: false, error: err.message, sync: syncStatus(), upstream: upstreamHealth() });
    }
  }
  if (p === '/api-studio/restore' && req.method === 'POST') {
    if (!sameOrigin(req)) return json(res, 403, { error: 'cross-origin' });
    const body = await readStudioBody(req);
    try {
      const out = restore({ id: body.id });
      clearLiveCache();
      return json(res, 200, { ok: true, sync: out, fixtures: allFixtures().length });
    } catch (err) {
      return json(res, err.statusCode || 500, { ok: false, error: err.message });
    }
  }
  // ── محاكاة الزائر (سلة/دخول/مفضلة/طلبات) ──
  const simStoreId = loadStudioConfig().storeId;
  const assertSimStore = (required = false) => {
    const expected = req.headers['x-studio-store'];
    if (required && !expected) throw Object.assign(new Error('Store context required: x-studio-store'), { statusCode: 428 });
    if ((expected && expected !== simStoreId) || loadStudioConfig().storeId !== simStoreId)
      throw Object.assign(new Error('Store context changed; reload the editor'), { statusCode: 409 });
  };
  if (p === '/api-studio/sim' && req.method === 'GET') { assertSimStore(); return json(res, 200, simSummary(simStoreId)); }
  if (p === '/api-studio/sim/commerce' && req.method === 'POST') {
    if (!sameOrigin(req)) return json(res, 403, { error: 'cross-origin' });
    assertSimStore(true);
    if (loadStudioConfig().mode !== 'mock') return json(res, 409, { error: 'Mock pricing settings are available in mock mode only' });
    const body = await readStudioBody(req);
    assertSimStore(true);
    if (loadStudioConfig().mode !== 'mock') return json(res, 409, { error: 'Mock mode changed' });
    return json(res, 200, { ok: true, commerce: configureCommerce(body.overrides, simStoreId) });
  }
  if (p === '/api-studio/sim/reset' && req.method === 'POST') {
    if (!sameOrigin(req)) return json(res, 403, { error: 'cross-origin' });
    assertSimStore(true);
    const body = await readStudioBody(req);
    assertSimStore(true);
    return json(res, 200, { ok: true, simulation: resetSimulation({ storeId: simStoreId, keepAccounts: !!body.keep_accounts }) });
  }
  if (p === '/api-studio/requests') {
    const misses = url.searchParams.has('misses');
    const rows = misses ? requestLog.filter((r) => r.source === 'mock-miss' || r.status >= 400) : requestLog;
    return json(res, 200, { count: rows.length, requests: rows.slice(-200) });
  }
  if (p === '/api-studio/fixtures') {
    return json(res, 200, {
      count: allFixtures().length,
      fixtures: allFixtures().map((f) => ({ ...f.request, status: f.status, recorded_at: f.recorded_at })),
    });
  }
  if (p === '/api-studio/mode' && req.method === 'POST') {
    if (!sameOrigin(req)) return json(res, 403, { error: 'cross-origin' });
    const body = await readStudioBody(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: 'Invalid studio configuration body' });
    if (body.initial_setup === true && loadStudioConfig().storeId) return json(res, 409, { error: 'تم إعداد المتجر من جلسة أخرى؛ أعد تحميل المحرر' });
    assertSyncIdle();
    saveStudioConfig({ ...(Object.hasOwn(body, 'mode') ? { mode: body.mode } : {}),
      ...(Object.hasOwn(body, 'store_id') ? { store_id: body.store_id } : {}) });
    initializeStoreResources(); initializeSimulation(); initializeStoreState();
    reloadFixtures();
    clearLiveCache();
    const config = loadStudioConfig();
    broadcast('studio-config', { mode: config.mode, store_id: config.storeId });
    return json(res, 200, { ok: true, ...config });
  }
  if (p === '/api-studio/debug/profile' && process.env.STUDIO_DEBUG === '1') {
    const ms = Math.min(60000, Math.max(500, Number(url.searchParams.get('ms')) || 10000));
    return json(res, 200, await cpuProfile(ms));
  }
  if (p === '/api-studio/debug/modules' && process.env.STUDIO_DEBUG === '1') {
    const { createRequire } = await import('node:module');
    const req2 = createRequire(import.meta.url);
    const filter = url.searchParams.get('q') || '/react';
    return json(res, 200, Object.keys(req2.cache).filter((k) => k.includes(filter)));
  }
  return json(res, 404, { error: 'unknown studio endpoint' });
}
