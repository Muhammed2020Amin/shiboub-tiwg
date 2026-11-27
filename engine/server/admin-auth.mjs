// ─────────────────────────────────────────────────────────────────────────────
// مصادقة الإدارة الاختيارية للنشر العام — STUDIO_ADMIN_BASIC="user:pass"
//
// السياق: حارس المضيف/الأصل يمنع CSRF وDNS-reinding فقط — الزائر المباشر يعيد
// إرسال الترويسات بـcurl فيمرّ. على استضافة عامة يجب حماية سطح الإدارة:
//   /editor · /api-editor/* · /api-studio/*
// صفحات الموقع (/ar, /en, /store/v1, /__studio/*) تبقى مفتوحة لزوار المتجر.
//
// المتغيّر غير مضبوط ⇒ بلا مصادقة (تطوير محلي/QA كما كانت السلوك) —
// في النشر العام: ضعه إلزامياً (راجع DEPLOY.md).
// المتصفح يعرض نافذة دخول واحدة ثم يرفق الترويسة تلقائياً لكل طلب بنفس الأصل
// (fetch وSSE وEventSource) — فلا حاجة لتغيير أي كود في المحرر.
// ─────────────────────────────────────────────────────────────────────────────
import crypto from 'node:crypto';

const ADMIN_PREFIXES = ['/editor', '/api-editor', '/api-studio'];

/** هل هذا المسار من سطح الإدارة؟ */
export function isAdminPath(pathname) {
  return ADMIN_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** اعتماد المُعدّ (user:pass) — غير مضبوط أو تالف ⇒ null (معطّل). */
export function adminAuthCredential() {
  const v = String(process.env.STUDIO_ADMIN_BASIC || '').trim();
  return v.includes(':') && v.length > 4 ? v : null;
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) {
    // مقارنة وهمية حتى لا يُستدل على الطول عبر الزمن.
    crypto.timingSafeEqual(ba, ba);
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

/** هل الطلب مخوَّلاً؟ (true دائماً حين تكون المصادقة معطّلة) */
export function checkAdminAuth(req, credential = adminAuthCredential()) {
  if (!credential) return true;
  const m = /^Basic\s+(\S+)$/i.exec(String(req.headers?.authorization || ''));
  if (!m) return false;
  let decoded;
  try {
    decoded = Buffer.from(m[1], 'base64').toString('utf8');
  } catch {
    return false;
  }
  return timingSafeEqualStr(decoded, credential);
}

/**
 * يطبّق المصادقة: يرد 401 ويرجع true إن كان يجب إيقاف الطلب،
 * ويرجع false (اعتمر) حين يُسمح بالمتابعة.
 */
export function enforceAdminAuth(req, res) {
  const credential = adminAuthCredential();
  if (!credential) return false;
  if (checkAdminAuth(req, credential)) return false;
  res.writeHead(401, {
    'www-authenticate': 'Basic realm="shiboub studio", charset="UTF-8"',
    'cache-control': 'no-store',
    'content-type': 'text/plain; charset=utf-8',
  });
  res.end('401 Unauthorized');
  return true;
}
