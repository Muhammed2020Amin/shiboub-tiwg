// إعدادات Shiboub React Dev Studio — مصدر واحد للمسارات والمنافذ ومتغيرات البيئة.
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DEV_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const THEME_ROOT = path.resolve(process.env.THEME_ROOT || path.join(DEV_ROOT, '..'));
export const DATA_DIR = path.join(DEV_ROOT, 'data');
export const FIXTURES_DIR = path.join(DATA_DIR, 'fixtures');
export const SECRETS_DIR = path.join(DEV_ROOT, '.secrets');

export const PORT = Number(process.env.PORT || 5180);
export const HOST = process.env.HOST || '0.0.0.0';
/** العنوان الذي يستخدمه SSR داخل نفس العملية للوصول إلى الـ Store API المحلي. */
export const INTERNAL_ORIGIN = `http://127.0.0.1:${PORT}`;
/** بادئة الـ Store API المحلي — نفس شكل https://api.salla.dev/store/v1 */
export const API_PREFIX = '/store/v1';
export const INTERNAL_API_BASE = `${INTERNAL_ORIGIN}${API_PREFIX}`;

export const UPSTREAM_API_BASE = 'https://api.salla.dev/store/v1';

/**
 * أوضاع مصدر البيانات:
 *  - mock   : من data/fixtures فقط (بدون شبكة) — الافتراضي الآمن عند غياب اختيار.
 *  - record : تمرير إلى المتجر الحقيقي + حفظ كل رد كـ fixture.
 *  - live   : تمرير إلى المتجر الحقيقي مع كاش، والرجوع إلى fixtures عند الفشل.
 * الإقلاع الجديد يبدأ بـ mock دون اختيار متجر تلقائيًا.
 */
export const DATA_MODES = ['mock', 'record', 'live'];

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** كتابة ذرّية: tmp ثم rename — لا ملف ناقص إن قُطعت الكتابة. */
export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'w', 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(data, null, 2)}\n`);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    fs.renameSync(tmp, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(tmp); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
}

const studioConfigFile = () => path.join(SECRETS_DIR, 'studio-config.json');

// الأولوية: اختيار المحرر الجاري ← الاختيار المحفوظ ← متغيرات البيئة كتهيئة أولى فقط.
let runtimeOverride = {};

// كاش بختم mtime: loadStudioConfig يُستدعى مع كل طلب HTML/SSR وتقاطعات المحاكاة،
// وقراءة+تحليل JSON لكل طلب بلا داعٍ. statSync أرخص بمراحل؛ أي تغيير للملف (بما فيه
// الكتابة الخارجية عبر rename) يُغيّر mtime فيُعاد التحميل تلقائيًا.
let savedConfigCache = null; // { stamp: number|null, data: object }

function readSavedConfig() {
  const file = studioConfigFile();
  let stamp = null;
  try {
    stamp = fs.statSync(file).mtimeMs;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    stamp = null; // الملف غائب
  }
  if (savedConfigCache && savedConfigCache.stamp === stamp) return savedConfigCache.data;
  let data = {};
  if (stamp !== null) {
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { throw new Error('Invalid studio-config.json; original retained. Repair or restore the local configuration file.'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid studio-config.json object; original retained');
  }
  savedConfigCache = { stamp, data };
  return data;
}

const configError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
export function normalizeStoreId(value) {
  if (typeof value !== 'string' && !(typeof value === 'number' && Number.isSafeInteger(value)))
    throw configError('معرّف المتجر يجب أن يكون رقمًا صحيحًا من 1 إلى 20 خانة');
  const id = String(value).trim();
  if (!/^\d{1,20}$/.test(id) || !/[1-9]/.test(id)) throw configError('معرّف المتجر يجب أن يكون رقمًا موجبًا من 1 إلى 20 خانة');
  return id;
}
function normalizeMode(value) {
  if (typeof value !== 'string' || !DATA_MODES.includes(value.trim())) throw configError(`mode ∈ ${DATA_MODES}`);
  return value.trim();
}
function effectiveConfig(saved) {
  const envStore = process.env.SALLA_STORE_ID?.trim() || undefined;
  const store = Object.hasOwn(runtimeOverride, 'store_id') ? runtimeOverride.store_id : Object.hasOwn(saved, 'store_id') ? saved.store_id : envStore;
  const mode = Object.hasOwn(runtimeOverride, 'mode') ? runtimeOverride.mode : Object.hasOwn(saved, 'mode') ? saved.mode : process.env.STUDIO_DATA_MODE?.trim() || 'mock';
  return { mode: normalizeMode(mode), storeId: store === undefined ? null : normalizeStoreId(store) };
}
export function loadStudioConfig() { return effectiveConfig(readSavedConfig()); }
export function requireStoreConfig() {
  const config = loadStudioConfig();
  if (!config.storeId) throw configError('اختر متجرًا أولًا من /editor لبدء المعاينة', 428);
  return config;
}

// ── مضيفون إضافيون للنشر خلف وكلاء (STUDIO_ALLOWED_HOSTS) ──
/** مفصولة بفاصلة؛ البادئة «.» تعني النطاق وكل نطاقاته الفرعية. */
export const EXTRA_HOSTS = String(process.env.STUDIO_ALLOWED_HOSTS || '')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

/**
 * نطاق لوحات المعاينة (preview-*.space-z.ai): بوابة المنصة تعيد كتابة Host إلى نطاقها
 * الداخلي (‎*.fcapp.run‎) وتضع النطاق الفرعي الحقيقي للزائر في ترويسة Abc — فلا يصلنا
 * المضيف العام في ترويسات الوكيل المعتادة (x-forwarded-host يحمل نطاق البوابة نفسها).
 * عند ضبط STUDIO_ABC_ORIGIN (مثل ‎.space-z.ai‎) نستمد أصل الزائر https://{Abc}{القيمة}‎.
 * نثق بالترويسة فقط حين يكون Host نطاقًا عامًا من EXTRA_HOSTS (مسار البوابة الفعلي)،
 * لا من loopback أو شبكة خاصة — فلا يُتَزَيّف محليًا؛ وبدون المتغير لا يتغير أي سلوك.
 */
export const ABC_ORIGIN_SUFFIX = (() => {
  const v = String(process.env.STUDIO_ABC_ORIGIN || '').trim().toLowerCase();
  return v ? (v.startsWith('.') ? v : `.${v}`) : '';
})();
const ABC_VALUE_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)*$/;
const LOOPBACK_OR_PRIVATE = /^(?:localhost$|::1$|\[?::1\]?$|(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.))/;
export function abcPublicHost(req) {
  if (!ABC_ORIGIN_SUFFIX) return null;
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (!host || LOOPBACK_OR_PRIVATE.test(host)) return null;
  if (!EXTRA_HOSTS.some((h) => host === h || host.endsWith(`.${h.replace(/^\./, '')}`))) return null;
  const abc = String(req.headers.abc || '').trim().toLowerCase();
  if (!abc || !ABC_VALUE_RE.test(abc)) return null;
  return `${abc}${ABC_ORIGIN_SUFFIX}`;
}

export function saveStudioConfig(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw configError('Invalid studio configuration patch');
  const current = readSavedConfig(), effective = effectiveConfig(current);
  const storeId = Object.hasOwn(patch, 'store_id') ? normalizeStoreId(patch.store_id) : effective.storeId;
  const mode = Object.hasOwn(patch, 'mode') ? normalizeMode(patch.mode) : effective.mode;
  if (!storeId) throw configError('معرّف المتجر مطلوب للإعداد الأول', 428);
  const selected = { mode, store_id: storeId };
  fs.mkdirSync(SECRETS_DIR, { recursive: true, mode: 0o700 });
  // Publish runtime changes only AFTER durable persistence; failure keeps the previous selection.
  writeJson(studioConfigFile(), { ...current, ...selected });
  runtimeOverride = selected;
  savedConfigCache = null;
}
