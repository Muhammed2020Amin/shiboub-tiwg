import { crawlSyncRoute, syncOutcome } from './sync-crawl.mjs';
import { storeLanguages, routeLocale, FALLBACK_LOCALE } from '../client/locales.js';
// المزامنة الحية مع متجر سلة (قراءة فقط — لا يُكتب شيء إلى سلة أبدًا).
//
// الفكرة: بيانات الاستوديو المحلية = ردود Store API الخام محفوظة كـ fixtures (مفتاحها الطلب نفسه).
// المزامنة تزحف على كل مسارات الثيم عبر SSR مع ترويسة x-studio-sync=<token>؛ الـ Store API المحلي
// يرى التوكن النشط فيجلب الرد من api.salla.dev (متجاوزًا وضع mock والكاش) ويحفظه fixture.
// ما يطلبه المحرك فعليًا هو ما يُحفظ — بلا قائمة endpoints يدوية تتقادم.
//
//   diagnose()      ← حالة الاتصال (probe) + الإعداد + آخر مزامنة + النسخ الاحتياطية
//   startSync()     ← 202 فورًا؛ التقدم في syncStatus() وعبر SSE (sync-progress)
//   restore({id})   ← استرجاع نسخة احتياطية من data/fixtures.backup/<id>/
// الدمج: الحفظ يستبدل fixture المطابق فقط؛ البقية (مثل ما سُجّل يدويًا) تبقى.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, FIXTURES_DIR, INTERNAL_ORIGIN, loadStudioConfig, requireStoreConfig, readJson, writeJson } from './config.mjs';
import { allFixtures, reloadFixtures } from './store-api/fixtures.mjs';
import { probeUpstream, upstreamHealth } from './store-api/upstream.mjs';
import { previewRoutePlan } from './routes-list.mjs';
import { createPreviewCatalog, readPreviewSource } from './preview-catalog.mjs';

const STATUS_FILE = path.join(DATA_DIR, 'sync-status.json');
const BACKUP_ROOT = path.join(DATA_DIR, 'fixtures.backup');
const KEEP_BACKUPS = 5;
const SYNC_HOST = 'studio.sync.test';

let starting = false;
let active = null; // { token, saved:Set, errors:[] }
let progress = readJson(STATUS_FILE, null) || { state: 'idle' };
if (progress.state === 'running') progress = { ...progress, state: 'interrupted', reason: 'أُعيد تشغيل الاستوديو أثناء المزامنة' };
const listeners = new Set();

export function onSyncProgress(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function update(patch, persist = false) {
  progress = { ...progress, ...patch, updated_at: new Date().toISOString() };
  if (persist) writeJson(STATUS_FILE, progress);
  for (const fn of listeners) {
    try {
      fn(progress);
    } catch {}
  }
}

export function assertSyncIdle() {
  if (active || starting) throw Object.assign(new Error('لا يمكن تبديل المتجر أو المصدر أثناء المزامنة'), { statusCode: 409 });
}

export function syncStatus() {
  return progress;
}

/** هل هذا الطلب جزء من المزامنة الجارية؟ (توكن عشوائي لكل مزامنة — لا يمكن تزويره من الخارج) */
export function isSyncRequest(req) {
  const t = req.headers['x-studio-sync'];
  if (!active || typeof t !== 'string' || Buffer.byteLength(t) !== Buffer.byteLength(active.token)) return false;
  return crypto.timingSafeEqual(Buffer.from(t), Buffer.from(active.token));
}
/** يُستدعى من الـ Store API بعد حفظ fixture أثناء المزامنة. */
export function noteSynced(key, ok = true, token, status) {
  if (!active || token !== active.token) return;
  if (ok) active.saved.add(key);
  else { active.skipped += 1; active.apiErrors.set(key, { source: 'store-api', request: key, status: status || null }); }
}

export function listBackups() {
  if (!fs.existsSync(BACKUP_ROOT)) return [];
  return fs
    .readdirSync(BACKUP_ROOT)
    .filter((d) => /^\d{8}-\d{6}/.test(d))
    .sort()
    .reverse()
    .map((id) => ({ id, files: fs.readdirSync(path.join(BACKUP_ROOT, id)).filter((f) => f.endsWith('.json')).length }));
}

function pruneBackups() {
  for (const old of listBackups().slice(KEEP_BACKUPS)) fs.rmSync(path.join(BACKUP_ROOT, old.id), { recursive: true, force: true });
}
function backupFixtures({ prune = true } = {}) {
  const id = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15) + '-' + String(Date.now() % 1000).padStart(3, '0');
  const dest = path.join(BACKUP_ROOT, id);
  fs.mkdirSync(BACKUP_ROOT, { recursive: true });
  if (fs.existsSync(FIXTURES_DIR)) fs.cpSync(FIXTURES_DIR, dest, { recursive: true });
  else fs.mkdirSync(dest);
  if (prune) pruneBackups();
  return id;
}

export async function diagnose() {
  requireStoreConfig();
  const cfg = loadStudioConfig();
  const probe = await probeUpstream({ storeId: cfg.storeId });
  return {
    mode: cfg.mode,
    store_id: cfg.storeId,
    upstream: upstreamHealth(),
    probe,
    fixtures: allFixtures().length,
    sync: progress,
    backups: listBackups(),
    writes: cfg.mode === 'mock'
      ? 'simulated locally — external Salla writes are disabled'
      : 'live — real Salla operations; no local visitor simulation',
    policy: {
      recommendations: cfg.mode === 'mock' ? 'mock-empty' : 'live-proxy',
      public_read_cache_ttl_ms: 45_000,
      fallback: 'public reads only; customer operations never use fixtures',
      client: 'official TanStack Router and QueryClient cache policies remain enabled',
    },
  };
}

/** يبدأ المزامنة في الخلفية. يرمي { statusCode } إن كانت جارية أو الاتصال غير متاح. */
export async function startSync({ lang, extraLangs = [] } = {}) {
  if (active || starting) throw Object.assign(new Error('مزامنة جارية بالفعل'), { statusCode: 409 });
  const cfg = { ...requireStoreConfig() };
  starting = true;
  try {
    update({ state: 'running', phase: 'preparing', store_id: cfg.storeId, store_name: null,
      id: null, backup: null, started_at: new Date().toISOString(), finished_at: null,
      total: 0, done: 0, saved: 0, skipped: 0, succeeded: 0, expected: 0, failed_routes: 0,
      results: [], errors: [], warnings: [], unavailable: [], current: null, reason: null, languages: [], languages_available: false }, true);
    const probe = await probeUpstream({ storeId: cfg.storeId });
    if (!probe.ok) {
      throw Object.assign(new Error(`تعذّر الوصول إلى سلة: ${probe.reason}`), { statusCode: 503 });
    }
    // Explicit sync reads upstream even when the selected browsing mode is mock.
    // Fresh, store-pinned discovery is separate from the editor cache and never writes to Salla.
    const discoveryErrors = [];
    const discover = createPreviewCatalog({ read: async (config, locale, route) => {
      try {
        const response = await readPreviewSource({ ...config, mode: 'live' }, locale, route);
        if (response.status < 200 || response.status >= 300 || response.body?.success === false)
          discoveryErrors.push({ source: 'discovery', lang: locale, path: route, status: response.status });
        return response;
      } catch (error) { discoveryErrors.push({ source: 'discovery', lang: locale, path: route, error: String(error.message || error) }); throw error; }
    } });
    const languageSettings = await readPreviewSource({ ...cfg, mode: 'live' }, lang || FALLBACK_LOCALE, '/store/settings?include[]=store&include[]=languages');
    if (languageSettings.status < 200 || languageSettings.status >= 300 || languageSettings.body?.success === false || String(languageSettings.body?.data?.store?.id) !== cfg.storeId)
      throw Object.assign(new Error('تعذر التحقق من لغات المتجر قبل المزامنة'), { statusCode: 503 });
    const languages = storeLanguages(languageSettings.body?.data?.languages);
    const requested = lang ? [lang, ...extraLangs] : languages.filter((row) => row.supported).map((row) => row.code);
    if (requested.some((locale) => !routeLocale(locale))) throw Object.assign(new Error('Unsupported sync language'), { statusCode: 400 });
    if (!lang && languages.length && !requested.length) throw Object.assign(new Error('لا توجد لغة متجر مدعومة في المحرك المثبت'), { statusCode: 422 });
    const locales = [...new Set((requested.length ? requested : [FALLBACK_LOCALE]).map(routeLocale))];
    const catalogs = await Promise.all(locales.map((locale) => discover(locale)));
    const current = loadStudioConfig();
    if (current.storeId !== cfg.storeId || current.mode !== cfg.mode)
      throw Object.assign(new Error('تغيّر المتجر قبل بدء المزامنة — أعد المحاولة'), { statusCode: 409 });
    const { routes: unique, skipped: unavailable } = previewRoutePlan(catalogs);
    for (const row of languages.filter((row) => !row.supported)) unavailable.push({ type: 'language', lang: row.code, reason: 'لغة المتجر غير مدعومة في المحرك المثبت' });
    const warnings = [];
    if (!languages.length) warnings.push({ code: 'LANGUAGES_UNAVAILABLE', message: 'لغات المتجر غير متاحة؛ استُخدمت لغة المحرك الاحتياطية' });
    for (const row of languages.filter((row) => !row.supported)) warnings.push({ code: 'UNSUPPORTED_LANGUAGE', lang: row.code, message: 'لغة متجر غير مدعومة في المحرك المثبت' });
    const backup = backupFixtures();
    active = { token: crypto.randomBytes(24).toString('hex'), saved: new Set(), apiErrors: new Map(), skipped: 0, storeId: cfg.storeId, mode: cfg.mode };
    update({ state: 'running', phase: 'crawling', warnings, languages: locales, languages_available: languages.length > 0, id: backup, store_id: cfg.storeId, store_name: probe.store?.name ?? null, started_at: new Date().toISOString(), finished_at: null, total: unique.length, unavailable, done: 0, current: null, saved: 0, errors: discoveryErrors, backup, reason: null }, true);
    void runCrawl(unique, active, discoveryErrors, warnings).catch((error) => {
      console.error('[sync]', error);
      update({ state: 'failed', phase: 'finished', reason: String(error.message || error), finished_at: new Date().toISOString() });
    });
    return progress;
  } catch (error) {
    active = null; // A failed initial progress write must not leave an unstarted job holding the lock.
    update({ state: 'failed', phase: 'finished', current: null, reason: String(error.message || error),
      errors: [{ source: 'preparation', error: String(error.message || error) }], finished_at: new Date().toISOString() }, true);
    throw error;
  } finally { starting = false; }
}

async function runCrawl(routes, job, discoveryErrors, warnings) {
  const errors = [...discoveryErrors], results = [];
  let interrupted = false;
  const assertCurrent = () => {
    const config = loadStudioConfig();
    if (active !== job || config.storeId !== job.storeId || config.mode !== job.mode)
      throw Object.assign(new Error('تغيّر المتجر أو المصدر أثناء المزامنة'), { code: 'STORE_CONTEXT_CHANGED' });
  };
  try {
    for (const [name, path] of routes) {
      assertCurrent();
      update({ current: name });
      try {
        results.push(await crawlSyncRoute({ name, path, internalOrigin: INTERNAL_ORIGIN, publicOrigin: `https://${SYNC_HOST}`,
          headers: { 'x-studio-sync': job.token, 'x-studio-store': job.storeId, 'x-forwarded-host': SYNC_HOST,
            'x-forwarded-proto': 'https', accept: 'text/html' }, assertCurrent }));
      } catch (error) {
        const row = { route: name, path, outcome: 'failed', code: error.code || error.name || 'CRAWL_ERROR',
          ...(error.status ? { status: error.status } : {}), redirects: error.redirects || [], final_path: error.final_path || path, error: String(error.message || error) };
        results.push(row); errors.push(row);
        if (error.code === 'STORE_CONTEXT_CHANGED') { interrupted = true; break; }
      }
      update({ done: results.length, saved: job.saved.size, results: [...results], errors: [...errors, ...job.apiErrors.values()] });
      if (upstreamHealth().state === 'down') {
        interrupted = true; errors.push({ source: 'upstream', error: `انقطع الاتصال بسلة: ${upstreamHealth().reason}` }); break;
      }
    }
    assertCurrent();
  } catch (error) {
    interrupted = true; errors.push({ source: 'crawl', code: error.code || 'CRAWL_ERROR', error: String(error.message || error) });
  } finally {
    const saved = job.saved.size, skipped = job.skipped;
    errors.push(...job.apiErrors.values());
    if (!saved) warnings.push({ code: 'NO_RESPONSES_SAVED', message: 'لم تُحفظ ردود Store API جديدة؛ نجاح صفحة HTML وحده لا يؤكد تحديث البيانات المحلية' });
    let state = syncOutcome({ results, errors, warnings, saved, interrupted });
    try { reloadFixtures(); } catch (error) { state = 'failed'; errors.push({ source: 'fixtures', error: String(error.message || error) }); }
    const reason = state === 'done' ? null : state === 'partial'
      ? 'اكتملت جزئيًا؛ توجد أخطاء أو قيود تغطية. راجع التفاصيل، وما حُفظ باقٍ ويمكن استرجاع النسخة الاحتياطية.'
      : 'لم تكتمل المزامنة. راجع الأخطاء؛ ما حُفظ قبل الفشل باقٍ ويمكن استرجاع النسخة الاحتياطية.';
    try {
      update({ state, phase: 'finished', current: null, done: results.length, saved, skipped, results, errors, warnings,
        succeeded: results.filter((row) => row.outcome === 'success').length,
        expected: results.filter((row) => row.outcome.startsWith('expected-')).length,
        failed_routes: results.filter((row) => row.outcome === 'failed').length,
        finished_at: new Date().toISOString(), fixtures: allFixtures().length, reason }, true);
    } finally { if (active === job) active = null; }
  }
}

/** استرجاع نسخة احتياطية (آخر نسخة إن لم يُحدَّد id). يأخذ نسخة من الحالي أولًا. */
export function restore({ id } = {}) {
  if (active || starting) throw Object.assign(new Error('لا يمكن الاسترجاع أثناء المزامنة'), { statusCode: 409 });
  const backups = listBackups();
  const target = id ? backups.find((b) => b.id === id) : backups[0];
  if (!target || !/^[\d-]+$/.test(target.id)) throw Object.assign(new Error('لا توجد نسخة احتياطية بهذا المعرف'), { statusCode: 404 });
  const src = path.join(BACKUP_ROOT, target.id);
  const safety = backupFixtures({ prune: false });
  fs.rmSync(FIXTURES_DIR, { recursive: true, force: true });
  fs.cpSync(src, FIXTURES_DIR, { recursive: true });
  reloadFixtures();
  pruneBackups();
  update({ state: 'restored', restored_from: target.id, safety_backup: safety, finished_at: new Date().toISOString(), fixtures: allFixtures().length }, true);
  return progress;
}
