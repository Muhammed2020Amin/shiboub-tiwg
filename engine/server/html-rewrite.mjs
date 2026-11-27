// إعادة كتابة HTML المتدفق من SSR دون كسر البث (streaming):
// المحرك يحسب apiBase مرة على الخادم (http://127.0.0.1:PORT/store/v1) وينشره للمتصفح في
// window.__SALLA_RUNTIME_ENV__ — نستبدله بـ origin الزائر العام، ونحقن عميل الاستوديو قبل </body>.
// الاستبدال يتم على مستوى الأجزاء مع الاحتفاظ بذيل قصير يغطي النص المقسوم بين جزأين.

import { StringDecoder } from 'node:string_decoder';

export function installHtmlRewrite(res, replacements) {
  const pairs = replacements.filter(([from]) => from);
  if (!pairs.length) return;
  const keep = Math.max(...pairs.map(([from]) => from.length)) - 1;
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  let active = null; // يُحسم عند أول كتابة حسب content-type
  let carry = '';

  const isHtml = () => {
    if (active === null) active = /text\/html/i.test(String(res.getHeader('content-type') || ''));
    return active;
  };
  const apply = (s) => pairs.reduce((acc, [from, to]) => acc.split(from).join(to), s);
  // فك ترميز متدفق: حرف عربي (بايتان) أو رمز (4 بايتات) قد ينقسم بين جزأين من البث —
  // StringDecoder يحتفظ بالبايتات الناقصة للجزء التالي بدل إنتاج «�».
  const decoder = new StringDecoder('utf8');
  const toStr = (chunk, enc) =>
    typeof chunk === 'string' ? chunk : decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));

  // إزالة content-length لأن الطول قد يتغير
  const origWriteHead = res.writeHead.bind(res);
  res.writeHead = (status, ...rest) => {
    const headers = rest.find((r) => r && typeof r === 'object');
    if (headers) {
      for (const k of Object.keys(headers)) if (k.toLowerCase() === 'content-length') delete headers[k];
      const ct = Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type');
      if (ct) active = /text\/html/i.test(String(ct[1]));
    }
    if (isHtml()) res.removeHeader('content-length');
    return origWriteHead(status, ...rest);
  };

  // الذيل المحمول يبقى نصًا خامًا (قبل الاستبدال) — وإلا أُعيد استبدال ناتج سبق استبداله
  // (مثل حقن الوسم قبل </body> مرتين). نقطة القطع تُرجَع للخلف إن كانت تشطر نمطًا.
  const safeCut = (buf) => {
    let cut = Math.max(0, buf.length - keep);
    for (const [from] of pairs) {
      for (let i = buf.indexOf(from, Math.max(0, cut - from.length + 1)); i !== -1 && i < cut; i = buf.indexOf(from, i + 1)) {
        if (i + from.length > cut) cut = i;
      }
    }
    return cut;
  };
  res.write = (chunk, enc, cb) => {
    if (!isHtml() || chunk == null) return origWrite(chunk, enc, cb);
    const buf = carry + toStr(chunk, enc);
    const cut = safeCut(buf);
    carry = buf.slice(cut);
    const out = apply(buf.slice(0, cut));
    const done = typeof enc === 'function' ? enc : cb;
    if (out) return origWrite(out, 'utf8', done);
    if (typeof done === 'function') process.nextTick(done); // لا شيء يُكتب الآن — لا نُسقط ردّ النداء
    return true;
  };
  res.end = (chunk, enc, cb) => {
    if (!isHtml()) return origEnd(chunk, enc, cb);
    const tail = apply(carry + (chunk != null && typeof chunk !== 'function' ? toStr(chunk, enc) : '') + decoder.end());
    carry = '';
    return origEnd(tail, 'utf8', typeof chunk === 'function' ? chunk : typeof enc === 'function' ? enc : cb);
  };
}
