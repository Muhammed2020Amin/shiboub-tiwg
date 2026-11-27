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
/** متجر العرض الرسمي لثيم رائد React (مفاتيح component/list فيه تطابق twilight.json). */
export const DEFAULT_STORE_ID = '1510890315';

/**
 * أوضاع مصدر البيانات:
 *  - mock   : من data/fixtures فقط (بدون شبكة) — عند اختياره صراحةً.
 *  - record : تمرير إلى المتجر الحقيقي + حفظ كل رد كـ fixture.
 *  - live   : الافتراضي؛ تمرير إلى المتجر الحقيقي مع كاش، والرجوع إلى fixtures عند الفشل.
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

// الأولوية: تبديل وقت التشغيل (من المحرر/الـ API) ← متغير البيئة عند الإقلاع ← الملف المحفوظ.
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
  } catch {
    stamp = null; // الملف غائب
  }
  if (savedConfigCache && savedConfigCache.stamp === stamp) return savedConfigCache.data;
  const data = stamp === null ? {} : readJson(file, {}) || {};
  savedConfigCache = { stamp, data };
  return data;
}

export function loadStudioConfig() {
  const saved = readSavedConfig();
  const mode = runtimeOverride.mode || process.env.STUDIO_DATA_MODE || saved.mode || 'live';
  return {
    mode: DATA_MODES.includes(mode) ? mode : 'live',
    storeId: String(runtimeOverride.store_id || process.env.SALLA_STORE_ID || saved.store_id || DEFAULT_STORE_ID),
  };
}

export function saveStudioConfig(patch) {
  runtimeOverride = { ...runtimeOverride, ...patch };
  const current = readSavedConfig();
  fs.mkdirSync(SECRETS_DIR, { recursive: true, mode: 0o700 });
  writeJson(studioConfigFile(), { ...current, ...patch });
  savedConfigCache = null; // إبطال مباشر — الكتابة تغيّر الملف فعلًا
}
