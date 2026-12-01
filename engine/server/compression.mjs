// ضغط HTTP للردود النصية حسب أوزان Accept-Encoding (brotli ثم gzip عند التعادل).
//
// يُثبَّت قبل installHtmlRewrite: الضغط طبقة داخلية وإعادة كتابة HTML طبقة خارجية،
// فترى إعادة الكتابة النص النهائي أولًا ثم يُضغط (وإلا كُتب ضغط ثم حُوِّل نص بعده).
// القرارات تُتخذ عند writeHead أو مبكّرًا عند أول write/end إن كان النوع معروفًا:
//   · content-type نصي فقط (html/js/json/svg…) مع استثناء text/event-stream (SSE).
//   · تُتجاهل 204/304/206 وما دون 200 وفوق 299 والردود المُرمَّزة مسبقًا.
//   · إزالة content-length عند الضغط + Vary: Accept-Encoding للأنواع القابلة للضغط.
//   · بلا Accept-Encoding (أمثلة QA) ← بلا ضغط: الرد يبقى نصًا خامًا كما هو.

import zlib from 'node:zlib';
import { negotiateEncoding } from './accept-encoding.mjs';

const COMPRESSIBLE = /^(text\/|application\/(javascript|json|xml|svg|xhtml|rss|atom|ld\+json|manifest\+json)|image\/svg)/i;
const EVENT_STREAM = /event-stream/i;

/** يضيف Accept-Encoding إلى قيمة Vary قيّمة (في headers أو عبر setHeader). */
function applyVary(res, headers) {
  const has = (obj, name) => obj && Object.keys(obj).some((k) => k.toLowerCase() === name);
  const contains = (value) => String(Array.isArray(value) ? value.join(',') : value || '')
    .split(',').map((s) => s.trim().toLowerCase()).includes('accept-encoding');
  if (headers && has(headers, 'vary')) {
    const key = Object.keys(headers).find((k) => k.toLowerCase() === 'vary');
    if (!contains(headers[key])) {
      headers[key] = Array.isArray(headers[key])
        ? [...headers[key], 'Accept-Encoding']
        : `${headers[key]}, Accept-Encoding`;
    }
    return;
  }
  const current = res.getHeader('vary');
  if (!contains(current)) {
    res.setHeader('vary', current ? `${current}, Accept-Encoding` : 'Accept-Encoding');
  }
}

/**
 * يغلّف res.write/end/writeHead بضغط متوافق مع التدفّق (backpressure عبر zlib
 * وحدث drain). لا يغيّر الواجهة المُشاهَدة للمُستدعي.
 */
export function installCompression(res) {
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  const origWriteHead = res.writeHead.bind(res);

  const requested = negotiateEncoding(res.req?.headers?.['accept-encoding']);

  let enc = null; // 'br' | 'gzip' | null — قرار هذه الردّة
  let decided = false;
  let unacceptable = false;
  let stream = null;
  let finished = false;
  let pendingEndCb = null;

  const pick = (status, ctype) => {
    if (status !== undefined && (status === 204 || status === 304 || status === 206 || status < 200 || status >= 300)) return null;
    if (res.getHeader('content-encoding')) return null;
    if (!ctype || !COMPRESSIBLE.test(ctype) || EVENT_STREAM.test(ctype)) return null;
    unacceptable = requested === null;
    return requested === 'identity' ? null : requested;
  };

  // قرار مبكّر عند أول كتابة إن كان النوع معروفًا عبر setHeader؛ وإلا الحسم إلى
  // writeHead (الذي يجب أن يسبق الجسم قانونيًا حين يمرّ بهم صراحةً).
  const decideNow = () => {
    if (decided) return;
    const ctype = String(res.getHeader('content-type') || '');
    if (!ctype) return;
    decided = true;
    enc = pick(res.statusCode, ctype);
    if (unacceptable) {
      res.statusCode = 406;
      res.statusMessage = 'Not Acceptable';
      res.removeHeader('transfer-encoding');
      res.removeHeader('trailer');
      res.setHeader('content-length', '0');
    }
    if (enc) {
      res.setHeader('content-encoding', enc);
      res.removeHeader('content-length');
      applyVary(res);
    } else if (COMPRESSIBLE.test(ctype) && !EVENT_STREAM.test(ctype)) {
      applyVary(res);
    }
  };

  res.writeHead = (status, ...rest) => {
    if (!decided) {
      decided = true;
      const headers = rest.find((r) => r && typeof r === 'object');
      const headerValue = (name) => {
        const key = headers && Object.keys(headers).find((k) => k.toLowerCase() === name);
        return key ? headers[key] : undefined;
      };
      const ctype = String(headerValue('content-type') || res.getHeader('content-type') || '');
      // رد مُرمَّز مسبقًا (proxy يمرّر ترميز المُصدِّر) — لا نُرمِّزه مرة ثانية.
      const preEncoded = headerValue('content-encoding') || res.getHeader('content-encoding');
      enc = preEncoded ? null : pick(status, ctype);
      if (unacceptable) {
        status = 406;
        // Avoid a caller-supplied success reason phrase on the rejection.
        if (typeof rest[0] === 'string') rest[0] = 'Not Acceptable';
        res.removeHeader('transfer-encoding');
        res.removeHeader('trailer');
        res.setHeader('content-length', '0');
        if (headers) {
          for (const key of Object.keys(headers)) {
            if (['content-length', 'transfer-encoding', 'trailer'].includes(key.toLowerCase())) delete headers[key];
          }
          headers['content-length'] = '0';
        }
      }
      if (enc) {
        res.setHeader('content-encoding', enc);
        res.removeHeader('content-length');
        if (headers) {
          headers['content-encoding'] = enc;
          for (const key of Object.keys(headers)) {
            if (key.toLowerCase() === 'content-length') delete headers[key];
          }
        }
      }
      if (ctype && COMPRESSIBLE.test(ctype) && !EVENT_STREAM.test(ctype)) applyVary(res, headers);
    }
    return origWriteHead(status, ...rest);
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    origEnd();
    if (pendingEndCb) { const cb = pendingEndCb; pendingEndCb = null; cb(); }
  };

  const ensureStream = () => {
    if (stream) return stream;
    stream = enc === 'br'
      ? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } })
      : zlib.createGzip({ level: 6 });
    stream.on('data', (chunk) => { if (origWrite(chunk) === false) stream.pause(); });
    stream.on('error', () => finish());
    stream.on('end', () => finish());
    res.on('drain', () => { if (stream) stream.resume(); });
    return stream;
  };

  res.write = (chunk, encoding, cb) => {
    if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
    decideNow();
    // Keep write callbacks/drain semantics but never leak a rejected body's bytes.
    if (unacceptable) return origWrite('', encoding, cb);
    if (!enc) return origWrite(chunk, encoding, cb);
    if (typeof chunk === 'string') chunk = Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8');
    const s = ensureStream();
    // عقدة Node: إذا أعاد write() false فيجب أن يليها حدث drain على res. نُعيد
    // ناتج zlib (ضغط الوارد) ونُطلق drain مُصطنعًا عند استهلاك zlib للمدخل،
    // وإلا ينتظر المُرسِل drain لا يأتي أبدًا (تعليق تدفّق SSR).
    let ok = false;
    ok = s.write(chunk, () => {
      if (typeof cb === 'function') cb();
      if (!ok) res.emit('drain');
    });
    return ok;
  };

  res.end = (chunk, encoding, cb) => {
    if (typeof chunk === 'function') { cb = chunk; chunk = undefined; encoding = undefined; }
    else if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
    decideNow();
    if (unacceptable) return origEnd(undefined, undefined, cb);
    if (!enc) return origEnd(chunk, encoding, cb);
    pendingEndCb = typeof cb === 'function' ? cb : null;
    if (chunk != null) {
      if (typeof chunk === 'string') chunk = Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8');
      ensureStream().end(chunk);
    } else {
      ensureStream().end();
    }
    return res;
  };
}
