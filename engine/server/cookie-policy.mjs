// سياسة مشتركة لكوكي جلسة المحاكاة وtoken، بما في ذلك حذف token.
// HTTPS وحده لا يستلزم إرسال الكوكي عبر المواقع؛ يلزم تفعيل صريح.
// ترويسات الوكيل يجب أن يضبطها وسيط موثوق عند النشر.
export function simulationCookiePolicy(req, crossSite = process.env.STUDIO_COOKIE_CROSS_SITE === '1') {
  const headers = req.headers || {};
  const proto = String(headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const secure = Boolean(req.socket?.encrypted) || proto === 'https'
    || /^https:/i.test(String(headers.origin || headers.referer || ''));
  if (!secure) return 'Lax'; // لا نصدر None دون Secure، حتى عند تفعيل الخيار.
  return crossSite ? 'None; Secure' : 'Lax; Secure';
}
