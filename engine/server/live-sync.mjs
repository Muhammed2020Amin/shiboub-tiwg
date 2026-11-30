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
import { DATA_DIR, FIXTURES_DIR, INTERNAL_ORIGIN, loadStudioConfig, readJson, writeJson } from './config.mjs';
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
export function noteSynced(key, ok = true) {
  if (!active) return;
  if (ok) active.saved.add(key);
  else active.skipped += 1;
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
  starting = true;
  try {
    const cfg = loadStudioConfig();
    const probe = await probeUpstream({ storeId: cfg.storeId });
    if (!probe.ok) {
      update({ state: 'failed', reason: `تعذّر الوصول إلى سلة: ${probe.reason}`, finished_at: new Date().toISOString() }, true);
      throw Object.assign(new Error(progress.reason), { statusCode: 503 });
    }
    // Explicit sync reads upstream even when the selected browsing mode is mock.
    // Fresh, store-pinned discovery is separate from the editor cache and never writes to Salla.
    const discover = createPreviewCatalog({ read: (config, locale, route) => readPreviewSource({ ...config, mode: 'live' }, locale, route) });
    const languageSettings = await readPreviewSource({ ...cfg, mode: 'live' }, lang || FALLBACK_LOCALE, '/store/settings?include[]=store&include[]=languages');
    if (languageSettings.status < 200 || languageSettings.status >= 300 || String(languageSettings.body?.data?.store?.id) !== cfg.storeId)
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
    const backup = backupFixtures();
    active = { token: crypto.randomBytes(24).toString('hex'), saved: new Set(), skipped: 0, storeId: cfg.storeId, mode: cfg.mode };
    update({ state: 'running', languages: locales, languages_available: languages.length > 0, id: backup, store_id: cfg.storeId, store_name: probe.store?.name ?? null, started_at: new Date().toISOString(), finished_at: null, total: unique.length, unavailable, done: 0, current: null, saved: 0, errors: [], backup, reason: null }, true);
    runCrawl(unique).catch((err) => update({ state: 'failed', reason: String(err?.message || err) }, true));
    return progress;
  } finally { starting = false; }
}

async function runCrawl(routes) {
  const errors = [];
  let contextChanged = false;
  try {
    for (const [name, p] of routes) {
      const config = loadStudioConfig();
      if (config.storeId !== active.storeId || config.mode !== active.mode) {
        contextChanged = true;
        errors.push({ route: name, error: 'تغيّر المتجر أو المصدر أثناء المزامنة' });
        break;
      }
      update({ current: name });
      try {
        const r = await fetch(`${INTERNAL_ORIGIN}${p}`, {
          headers: { 'x-studio-sync': active.token, 'x-forwarded-host': SYNC_HOST, 'x-forwarded-proto': 'https', accept: 'text/html' },
          redirect: 'manual',
          signal: AbortSignal.timeout(60_000),
        });
        await r.arrayBuffer();
        if (r.status >= 500) errors.push({ route: name, status: r.status });
      } catch (err) {
        errors.push({ route: name, error: String(err?.message || err) });
      }
      update({ done: progress.done + 1, saved: active.saved.size, errors });
      if (upstreamHealth().state === 'down') {
        errors.push({ route: name, error: `انقطع الاتصال بسلة: ${upstreamHealth().reason}` });
        break;
      }
    }
  } finally {
    const saved = active.saved.size;
    const skipped = active.skipped;
    active = null;
    reloadFixtures();
    const broken = contextChanged || upstreamHealth().state === 'down';
    update({ state: broken ? 'failed' : 'done', current: null, saved, skipped, errors, finished_at: new Date().toISOString(), fixtures: allFixtures().length, reason: contextChanged ? 'تغيّر المتجر أو المصدر أثناء المزامنة' : broken ? 'انقطع الاتصال أثناء المزامنة — ما حُفظ قبل الانقطاع باقٍ، ويمكن الاسترجاع' : null }, true);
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
