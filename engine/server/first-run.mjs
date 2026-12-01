// No store is assumed on first boot. This is configuration UI, NOT authentication.
import { loadStudioConfig } from './config.mjs';
import { hostAllowed } from './editor-api.mjs';

const PAGE = `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>إعداد المتجر — الاستوديو</title>
<style>:root{color-scheme:light dark;font-family:system-ui,sans-serif;background:#10151b;color:#edf3f8}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px}main{max-width:560px;width:100%;background:#18212b;border:1px solid #344352;padding:32px;border-radius:20px}h1{font-size:1.8rem;margin-top:0}p{line-height:1.9;color:#c4d0dc}label{display:block;margin:22px 0 9px;font-weight:600}input,select,button{font:inherit;border-radius:9px;padding:12px;width:100%;border:1px solid #526678;background:#101923;color:#fff}button{margin-top:24px;background:#2dd4bf;color:#082f2b;font-weight:750;cursor:pointer}button:disabled{opacity:.6;cursor:wait}a{color:#61ddcf}#setup-error{color:#ffb5b5;white-space:pre-wrap}.hint{font-size:.9rem}input:focus,select:focus,button:focus{outline:3px solid #5eead4;outline-offset:3px}</style></head>
<body><main><h1>اختر متجرك أولًا</h1><p>لم يُضبط متجر لهذا الاستوديو. أدخل معرّف المتجر الذي تريد معاينته؛ لن نختار متجر عرض أو ننقل تخصيصات مجهولة الملكية إلى متجرك تلقائيًا.</p>
<form id="setup-form"><label for="setup-store">معرّف المتجر (Store-Identifier)</label><input id="setup-store" name="store_id" type="text" inputmode="numeric" dir="ltr" autocomplete="off" required maxlength="20" pattern="[0-9]{1,20}" placeholder="معرّف متجرك" aria-describedby="setup-hint">
<p id="setup-hint" class="hint">يُحفظ اختيارك محليًا ويُستعاد بعد إعادة التشغيل. لن يغيّر الملف قالب المتجر المنشور.</p>
<label for="setup-mode">مصدر البيانات</label><select id="setup-mode" name="mode"><option value="mock">محاكاة محلية — دون اتصال بسلة</option><option value="live">اتصال حي — عمليات المتجر حقيقية</option><option value="record">اتصال حي مع تسجيل الردود العامة</option></select>
<p class="hint">المحاكاة تتطلب تسجيلات تخص المتجر المختار؛ لا يُستبدل بمتجر آخر عند غيابها. في live وrecord عمليات دخول وسلة وطلبات العملاء حقيقية. زر الإعداد لا يبدأ مزامنة.</p>
<p class="hint">المحرر بلا تسجيل دخول. استخدم عنوانًا محليًا أو شبكة موثوقة؛ من يصل إلى الخادم المسموح يمكنه تعديل إعداداته.</p>
<p id="setup-error" role="alert" aria-live="polite"></p><button id="setup-submit" type="submit">حفظ وفتح المحرر</button></form>
<script type="module" src="/__studio/setup.js"></script></main></body></html>`;

export function handleFirstRun(req, res, url) {
  if (loadStudioConfig().storeId) return false;
  // These handlers retain their own Host/Origin and configuration checks.
  if (url.pathname.startsWith('/api-studio/') || url.pathname.startsWith('/api-editor/') || url.pathname.startsWith('/store/v1')) return false;
  if (url.pathname === '/__studio/setup.js') return false;
  if (!hostAllowed(req.headers.host)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end('Host not allowed'); return true;
  }
  if (['/editor', '/editor/'].includes(url.pathname) && ['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : PAGE); return true;
  }
  if (['GET', 'HEAD'].includes(req.method) && !/\.(?:js|css|json|png|svg|ico|woff2?)$/.test(url.pathname) && !url.pathname.startsWith('/__studio/') && !url.pathname.startsWith('/recommendations/')) {
    res.writeHead(303, { location: '/editor', 'cache-control': 'no-store' }); res.end(); return true;
  }
  req.resume?.(); res.writeHead(428, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ error: 'اختر متجرًا أولًا من /editor', code: 'STUDIO_SETUP_REQUIRED' })); return true;
}
