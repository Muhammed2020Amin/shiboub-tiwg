// الاتصال بـ Salla Store API الحقيقي (api.salla.dev) — نقطة واحدة لكل طلب صاعد.
//
// وضعان للترويسات: شفاف (live/record — كل شيء يمر ومنه Authorization، لا محاكاة) أو قائمة محددة (mock/المزامنة).
//
// قاطع دائرة (إصلاح B2 من Twig: صفحة المنتج ~4.5s بلا اتصال لأن كل طلب كان ينتظر مهلته):
//   أول فشل شبكة (DNS/رفض/مهلة) ← الحالة down لمدة COOLDOWN، وكل الطلبات خلالها تذهب للبيانات
//   المحلية فورًا بلا محاولة؛ فحص خفيف في الخلفية يعيدها up عند عودة الاتصال.
//   ردود HTTP (حتى 4xx/5xx) ليست فشل شبكة — المتجر موجود ويجيب.
//
// حالة واحدة بأسماء ثابتة (إصلاح B4: Twig خلط live_unavailable وlive_unavailable_reason):
//   { state: 'unknown'|'up'|'down', reason, since, checked_at, latency_ms, failures, store_id }
import http2 from 'node:http2';
import { UPSTREAM_API_BASE, loadStudioConfig, normalizeStoreId } from '../config.mjs';

/**
 * ترويسات SDK المحرك الرسمي (sharedHeaders في twilight-theme-engine/src/api/client.ts) عدا اللغة.
 * سلة لا تسطّح component/list بـ s-theme-type وحده: الشكل المسطّح (React) يتطلب أيضًا ترويسات الـ SDK
 * (s-source: twilight / s-app-*) — وإلا عادت حقول المكوّنات المخصصة ملفوفة {component:{…}}.
 * كل طلب داخلي «بشكل المحرك» (المحرر، المزامنة) يرسلها كلها.
 */
export const ENGINE_HEADERS = {
  accept: 'application/json',
  's-app-os': 'browser',
  's-app-version': '2.14.363',
  's-source': 'twilight',
  's-theme-type': 'react',
  's-store-api-version': 'swoole',
  'x-requested-with': 'XMLHttpRequest',
};
/** توقيع الشكل لمفتاح الكاش وقرار حفظ fixtures: engine = ما يقرؤه المحرك · twig = بلا s-theme-type · partial = غيره. */
export function responseShape(headers = {}) {
  if (!headers['s-theme-type']) return 'twig';
  return headers['s-source'] || headers['s-app-version'] ? 'engine' : 'partial';
}

export const FORWARD_HEADERS = [
  'accept',
  'accept-language',
  'currency',
  's-app-os',
  's-app-version',
  's-source',
  's-theme-type',
  's-store-api-version',
  's-scope-id',
  's-scope-type',
  's-version-id',
  'x-requested-with',
];

const TIMEOUT_MS = Number(process.env.STUDIO_UPSTREAM_TIMEOUT_MS || 8000);
const COOLDOWN_MS = Number(process.env.STUDIO_UPSTREAM_COOLDOWN_MS || 20000);

const health = {
  state: 'unknown',
  reason: null,
  since: null,
  checked_at: null,
  latency_ms: null,
  failures: 0,
  store_id: null,
};
let probeTimer = null;
const listeners = new Set();

export function upstreamHealth() {
  return { ...health, cooldown_ms: COOLDOWN_MS, timeout_ms: TIMEOUT_MS };
}
export function onHealthChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setHealth(patch) {
  const prev = health.state;
  Object.assign(health, patch, { checked_at: new Date().toISOString() });
  if (patch.state && patch.state !== prev) {
    health.since = health.checked_at;
    if (patch.state === 'down') console.warn(`[upstream] سلة غير متاحة (${health.reason}) — البيانات المحلية فورًا، فحص كل ${COOLDOWN_MS / 1000}s`);
    else if (prev === 'down') console.log('[upstream] عاد الاتصال بسلة ✓');
    for (const fn of listeners) {
      try {
        fn(upstreamHealth(), prev);
      } catch {}
    }
  }
}

// نصف مفتوح (half-open): بعد انقضاء التهدئة يمر طلب حقيقي واحد كتجربة دون انتظار مؤقّت الفحص —
// فلا تبقى الدائرة مفتوحة إن تعطّل الفحص الخلفي (رُصد: down لـ 20 دقيقة وسلة تجيب في 0.4s).
let trialInFlight = false;
let lastAttemptAt = 0;
/**
 * هل نتجاوز الشبكة الآن؟ (down وما زالت فترة التهدئة قائمة، أو تجربة جارية)
 * `reserve=true` يحجز «التجربة الوحيدة» ذريًا لحظة النجاح — فطلبات متزامنة لا تحجز
 * كلها تجربة معًا (stampede)؛ من لا يحجز يُرفض ويذهب للبيانات المحلية.
 */
function upstreamGate(reserve) {
  if (health.state !== 'down') return false;
  if (!trialInFlight && Date.now() - lastAttemptAt >= COOLDOWN_MS) {
    if (reserve) trialInFlight = true;
    return false; // هذا الطلب هو التجربة
  }
  return true;
}
export function isUpstreamDown() {
  return upstreamGate(false);
}

export class UpstreamUnavailable extends Error {
  constructor(reason) {
    super(`upstream unavailable: ${reason}`);
    this.name = 'UpstreamUnavailable';
    this.reason = reason;
  }
}

function networkReason(err) {
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') return `timeout ${TIMEOUT_MS}ms`;
  const code = err?.cause?.code || err?.code;
  return code ? `${code}` : String(err?.message || err).slice(0, 120);
}

function markDown(reason) {
  lastAttemptAt = Date.now();
  setHealth({ state: 'down', reason, failures: health.failures + 1 });
  scheduleProbe();
}

let probing = false;
function scheduleProbe() {
  if (probeTimer || probing) return;
  probeTimer = setTimeout(async () => {
    probeTimer = null;
    probing = true;
    try {
      // سقف صارم: فحص لا يُحسم (اتصال معلّق يتجاهل الإلغاء) لا يجمّد الاسترداد للأبد.
      await Promise.race([
        probeUpstream().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, TIMEOUT_MS + 2000).unref?.()),
      ]);
    } finally {
      probing = false;
      if (health.state === 'down') scheduleProbe();
    }
  }, COOLDOWN_MS);
  probeTimer.unref?.();
}

/** فحص خفيف (store/settings بلا include) — يحدّث الحالة ويعيد ملخصًا. */
export async function probeUpstream({ storeId = loadStudioConfig().storeId } = {}) {
  storeId = normalizeStoreId(storeId);
  const started = Date.now();
  try {
    const r = await rawFetch('GET', '/store/settings', '', { 'store-identifier': storeId, 'accept-language': 'ar' });
    const id = r.body?.data?.store?.id ?? null;
    setHealth({ state: 'up', reason: null, latency_ms: Date.now() - started, failures: 0, store_id: id });
    return { ok: true, status: r.status, latency_ms: Date.now() - started, store: { id, name: r.body?.data?.store?.name ?? null } };
  } catch (err) {
    markDown(networkReason(err));
    return { ok: false, reason: health.reason, latency_ms: Date.now() - started };
  }
}

// ── HTTP/2 مثل المتصفح ──
// جدار سلة (Cloudflare) يرفض بـ 403 (صفحة HTML) طلبات HTTP/1.1 على مسارات الدخول auth/* — حتى
// ‎curl --http1.1‎ — ويقبلها بـ HTTP/2 كما يرسلها المتصفح. fetch في Node (undici) يستعمل HTTP/1.1،
// فالوكيل الشفاف يتصل بـ HTTP/2 مباشرة (node:http2، جلسة واحدة مُعاد استعمالها، تعدد الطلبات عليها).
const UP = new URL(UPSTREAM_API_BASE);
let h2session = null;
function getSession() {
  if (h2session && !h2session.closed && !h2session.destroyed) return h2session;
  const s = http2.connect(UP.origin);
  s.on('error', () => {}); // تُرفض الطلبات المعلّقة بخطأها؛ الجلسة التالية تُنشأ عند الحاجة
  s.on('goaway', () => { if (h2session === s) h2session = null; });
  s.on('close', () => { if (h2session === s) h2session = null; });
  s.setTimeout(60_000, () => s.close()); // جلسة خاملة دقيقة ← تُغلق
  s.unref();
  h2session = s;
  return s;
}
/** أخطاء على مستوى الجلسة (أُغلقت/GOAWAY قبل أن يبدأ الرد) — تُعاد مرة واحدة على جلسة جديدة. */
const RETRYABLE_H2 = new Set(['ERR_HTTP2_GOAWAY_SESSION', 'ERR_HTTP2_INVALID_SESSION', 'ERR_HTTP2_STREAM_CANCEL', 'ERR_HTTP2_SESSION_ERROR']);

function h2Request(method, pathAndQuery, headers, body, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('upstream aborted'), { name: 'AbortError' }));
    let session;
    try {
      session = getSession();
    } catch (err) {
      return reject(err);
    }
    const out = { ':method': method, ':path': pathAndQuery };
    for (const [k, v] of Object.entries(headers)) if (v != null && v !== '') out[k.toLowerCase()] = String(v);
    if (body?.length) out['content-length'] = String(body.length);
    let req;
    try {
      req = session.request(out, { endStream: !body?.length });
    } catch (err) {
      h2session = null;
      return reject(err);
    }
    let started = false;
    const onAbort = () => {
      req.close(http2.constants.NGHTTP2_CANCEL);
      reject(Object.assign(new Error('upstream timeout'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const chunks = [];
    let resHeaders;
    req.on('response', (h) => { started = true; resHeaders = h; });
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      signal?.removeEventListener('abort', onAbort);
      const status = Number(resHeaders?.[':status']);
      if (!Number.isInteger(status) || status < 100 || status > 599) {
        return reject(Object.assign(new Error('upstream stream ended before response headers'), { code: 'ERR_HTTP2_STREAM_CANCEL', h2Started: started }));
      }
      resolve({ status, headers: resHeaders, buf: Buffer.concat(chunks) });
    });
    req.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      err.h2Started = started;
      reject(err);
    });
    if (body?.length) req.end(body);
  });
}

/** ترويسات الرد التي تُعاد للمتصفح كما هي (الباقي يخص النقل أو سلة الداخلية). */
const RESPONSE_HEADERS = ['s-ray', 'retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'content-language', 'content-disposition'];

async function rawFetch(method, apiPath, search, headers, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const target = `${UP.pathname.replace(/\/$/, '')}${apiPath}${search || ''}`;
  try {
    let r;
    try {
      r = await h2Request(method, target, headers, body, ctrl.signal);
    } catch (err) {
      if (!['GET', 'HEAD'].includes(method) || err?.name === 'AbortError' || err.h2Started || !RETRYABLE_H2.has(err?.code)) throw err;
      h2session = null;
      r = await h2Request(method, target, headers, body, ctrl.signal);
    }
    const buf = r.buf;
    const contentType = String(r.headers['content-type'] || '');
    const passHeaders = {};
    for (const h of RESPONSE_HEADERS) {
      const v = r.headers[h];
      if (v) passHeaders[h] = Array.isArray(v) ? v.join(', ') : String(v);
    }
    // تحليل واحد فقط (B3 في Twig: الرد كان يُحلَّل مرتين). رد غير JSON (فاتورة PDF، HTML) يعود خامًا كما هو.
    let parsed;
    let raw = null;
    if (!buf.length) parsed = {};
    else {
      try {
        parsed = JSON.parse(buf.toString('utf8'));
      } catch {
        raw = buf;
        parsed = { status: r.status, success: false, error: { message: 'non-json upstream', raw: buf.toString('utf8').slice(0, 500) } };
      }
    }
    return { status: r.status, body: parsed, raw, contentType, empty: !buf.length, headers: passHeaders };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * ترويسات لا تُمرَّر صعودًا في الوضع الشفاف: ترويسات النقل (hop-by-hop) وما يخص اتصال المتصفح بالاستوديو
 * نفسه (الكوكيز، الأصل، sec-*، x-forwarded-*) وترويساتنا الداخلية. كل ما عداها يمر كما أرسله المحرك/SDK
 * (Authorization، currency، s-scope-*، s-version-id، s-ray، s-cf-proxy-whitelist-id، user-agent…).
 */
const HOP_HEADERS = new Set([
  'host', 'connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'proxy-authorization',
  'proxy-connection', 'content-length', 'accept-encoding', 'cookie', 'origin', 'referer', 'forwarded',
  'x-real-ip', 'priority', 'dnt', 'store-identifier',
]);
export function transparentHeaders(reqHeaders = {}) {
  const out = {};
  for (const [k, v] of Object.entries(reqHeaders)) {
    const key = k.toLowerCase();
    if (HOP_HEADERS.has(key) || key.startsWith('sec-') || key.startsWith('x-forwarded-') || key.startsWith('x-studio-')) continue;
    if (v == null || v === '') continue;
    out[key] = Array.isArray(v) ? v.join(', ') : String(v);
  }
  return out;
}

/**
 * طلب صاعد واحد. يرمي UpstreamUnavailable إذا كانت الدائرة مفتوحة أو فشلت الشبكة الآن
 * (المستدعي يرجع للبيانات المحلية). ردود HTTP تعود كما هي.
 */
export async function fetchUpstream({ method = 'GET', apiPath, search = '', reqHeaders = {}, storeId, body, transparent = false }) {
  storeId = normalizeStoreId(storeId);
  // حجز ذري للتجربة (راجع upstreamGate): يُحرر في finally مهما فشل بناء الترويسات أو الشبكة.
  if (upstreamGate(true)) throw new UpstreamUnavailable(health.reason || 'down');
  const trial = health.state === 'down';
  lastAttemptAt = Date.now();
  try {
    let headers;
    if (transparent) {
      // الوضع الحي: وكيل شفاف كالمحرك الرسمي (المحرك/SDK يكلّمان api.salla.dev مباشرة) — كل ترويسات الطلب
      // تمر، ومنها Authorization (توكن العميل الحقيقي من سلة) وcurrency وs-scope-*.
      headers = { ...transparentHeaders(reqHeaders), 'store-identifier': storeId };
    } else {
      // mock/المزامنة: قراءات عامة فقط بقائمة ترويسات محددة — بلا Authorization (الزائر هنا محاكاة محلية).
      headers = { 'store-identifier': storeId };
      for (const h of FORWARD_HEADERS) if (reqHeaders[h]) headers[h] = reqHeaders[h];
      if (reqHeaders['content-type']) headers['content-type'] = reqHeaders['content-type'];
    }
    const started = Date.now();
    try {
      const r = await rawFetch(method, apiPath, search, headers, body);
      if (health.state !== 'up') setHealth({ state: 'up', reason: null, failures: 0 });
      health.latency_ms = Date.now() - started;
      return r;
    } catch (err) {
      markDown(networkReason(err));
      throw new UpstreamUnavailable(health.reason);
    }
  } finally {
    if (trial) trialInFlight = false;
  }
}
