// ‎/api-editor/*‎ — واجهة محرر الاستوديو (نظير ‎/api-editor/*‎ في shiboub-twig server.mjs)
// + ‎/editor‎ (ملفات المحرر الثابتة) + ‎/__studio/uploads/*‎ (الصور المرفوعة).
//
//   GET  schema               المخطط الرسمي (buildTwilightSchema) + بيانات الثيم
//   GET  state?draft=         المحفوظ + المسودة (إن وجدت) + المراجعة
//   POST preview-state        { draftId, revision, state }  تحديث مسودة الجلسة (لا يُكتب على القرص)
//   POST discard              { draftId }                    إسقاط المسودة
//   POST save                 { state, draftId? }            حفظ دائم
//   POST reset                { settings?, layout? }         العودة لقيم المتجر/twilight.json
//   GET  export / POST import نسخ احتياطي للحالة
//   POST upload?name=         جسم الطلب = ملف الصورة ← { url }
//   GET  store-blocks?lang=[&hooks=&product_id=…]  عناصر الرئيسية/موضع صفحة كما يرسلها المتجر (شكل React) — نقطة بدء «تخصيص»
//   GET  pages                قائمة الصفحات المجمّعة (+ hooks الأقسام) — editor-extras.mjs
//   GET  store-menus?lang=    القوائم الأصلية · store-info?lang= الهوية الأصلية
//   GET  gallery · icons      معرض الصور · أيقونات sicon-*
//   GET  compat               فحص التوافق (المحرك الرسمي + تسجيل المكوّنات + الإعدادات + الحالة)
//   GET  events               SSE: theme-change / hot / hello / ping
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, DEV_ROOT, INTERNAL_API_BASE } from './config.mjs';
import {
  DRAFT_HEADER,
  discardDraft,
  draftInfo,
  effectiveState,
  getTwilightRaw,
  loadSaved,
  refreshSchema,
  resetState,
  saveState,
  savedMeta,
  themeEvents,
  updateDraft,
  validateState,
} from './theme-state.mjs';
import { ENGINE_HEADERS } from './store-api/upstream.mjs';
import { PAGE_GROUPS, compat, gallery, icons, storeInfo, storeMenus } from './editor-extras.mjs';

const EDITOR_DIR = path.join(DEV_ROOT, 'editor');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const MAX_UPLOAD = 5 * 1024 * 1024;
const IMAGE_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
};
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

export const isEditorApiRequest = (p) => p.startsWith('/api-editor/');

function sendJson(res, status, body) {
  // 413: لم نقرأ بقية الجسم — نغلق الاتصال بعد الرد بدل قطع المقبس قبله (كان العميل يرى ECONNRESET)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(status === 413 && { connection: 'close' }) });
  res.end(JSON.stringify(body));
}

export function readBody(req, limit = 3 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.removeAllListeners('data');
        req.pause();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
export async function readJsonBody(req, limit) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { statusCode: 400 });
  }
}

// ── حماية الطلبات المعدِّلة (R8 في تقرير Twig: لا مصادقة/‏DNS rebinding) ──
// 1) Origin (إن أُرسل) يجب أن يطابق المضيف — يمنع CSRF من مواقع أخرى.
// 2) المضيف من قائمة مسموحة (loopback/شبكة خاصة/‏*.e2b.app/‏*.onrender.com/‏.test/‏.local + STUDIO_ALLOWED_HOSTS) — يحد DNS rebinding.
const EXTRA_HOSTS = String(process.env.STUDIO_ALLOWED_HOSTS || '')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);
function hostAllowed(hostHeader) {
  const host = String(hostHeader || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (EXTRA_HOSTS.some((h) => host === h || host.endsWith(`.${h.replace(/^\./, '')}`))) return true;
  return (
    host === 'localhost' ||
    host === '::1' ||
    (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) && host.split('.').every((n) => Number(n) <= 255) &&
      /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)) ||
    /\.(e2b\.app|onrender\.com|test|local|localhost)$/.test(host)
  );
}
export function assertMutationAllowed(req) {
  // Forwarded headers are not authority to bypass validation of the actual Host.
  if (!hostAllowed(req.headers.host)) throw Object.assign(new Error('Host not allowed'), { statusCode: 403 });
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (!hostAllowed(host)) throw Object.assign(new Error(`Host not allowed: ${host}`), { statusCode: 403 });
  // متصفح يصرّح بأن الطلب من موقع آخر (Sec-Fetch-Site) — يُرفض حتى لو غاب Origin
  if (req.headers['sec-fetch-site'] === 'cross-site') {
    throw Object.assign(new Error('Cross-site editor request rejected'), { statusCode: 403 });
  }
  const origin = req.headers.origin;
  // Origin: null = إطار معزول (sandbox) أو مستند data: — كان يمر سابقًا؛ لا مصدر مشروع له هنا.
  // غياب Origin كليًا مسموح (أدوات سطر الأوامر والسكربتات)؛ المتصفحات ترسله دائمًا مع POST.
  if (origin === 'null') throw Object.assign(new Error('Opaque origin rejected'), { statusCode: 403 });
  if (origin) {
    let oHost = '';
    try {
      oHost = new URL(origin).host;
    } catch {}
    if (oHost.toLowerCase() !== String(host).toLowerCase()) {
      throw Object.assign(new Error('Cross-origin editor request rejected'), { statusCode: 403 });
    }
  }
}

// ── SSE ──
const sseClients = new Set();
themeEvents.on('change', (evt) => broadcast('theme-change', evt));
// تغيّر ملفات الثيم نفسها (app/ و locales/) — مؤشر HMR في شريط المحرر.
themeEvents.on('hot', (evt) => broadcast('hot', evt));
export function broadcast(event, data) {
  if (!sseClients.size) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    // عميل مات مقبسه بين حدثين: الكتابة ترمي أو تُصدر خطأ — لا يُسقط بثّ بقية العملاء ولا الطلب الحالي.
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}
setInterval(() => {
  for (const res of sseClients) res.write(': ping\n\n');
}, 25000).unref();

function openEvents(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write(`retry: 2000\nevent: hello\ndata: ${JSON.stringify({ revision: savedMeta().revision, clients: sseClients.size + 1 })}\n\n`);
  sseClients.add(res);
  // انقطاع العميل (إغلاق تبويب، إعادة تحميل، شبكة) — بلا معالج خطأ يُصبح استثناءً غير معالَج يُسقط الاستوديو.
  const drop = () => sseClients.delete(res);
  req.on('close', drop);
  res.on('close', drop);
  req.on('error', drop);
  res.on('error', drop);
}

export function editorStats() {
  return { sseClients: sseClients.size };
}

// نفس include[] التي يطلبها المحرك (api/store) — التجهيزات مفهرسة بالاستعلام، والرد بدونها ناقص (بلا theme.settings/font).
const SETTINGS_INCLUDE = ['currencies', 'external_services', 'languages', 'payments', 'product_widgets', 'rating', 'ratings', 'settings', 'store', 'theme', 'theme_settings', 'user']
  .map((x) => `include%5B%5D=${x}`)
  .join('&');

// ── الواجهة ──
export async function handleEditorApi(req, res, url) {
  const p = url.pathname.slice('/api-editor'.length);
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') assertMutationAllowed(req);

    if (p === '/events' && req.method === 'GET') return openEvents(req, res);

    if (p === '/schema' && req.method === 'GET') {
      const schema = await refreshSchema();
      const raw = getTwilightRaw();
      return sendJson(res, 200, {
        schema,
        theme: {
          name: raw.name,
          description: raw.description,
          type: raw.type,
          features: raw.features || [],
          repository: raw.repository,
        },
        // twilight.json الخام للحقول التي لا ينقلها المخطط الرسمي (العناوين الكاملة/الأيقونات/static).
        settingsRaw: raw.settings || [],
        componentsRaw: raw.components || [],
      });
    }

    if (p === '/state' && req.method === 'GET') {
      const draftId = url.searchParams.get('draft');
      return sendJson(res, 200, {
        saved: loadSaved(),
        revision: savedMeta().revision,
        draft: draftId ? draftInfo(draftId) : null,
        effective: effectiveState(draftId),
      });
    }

    if (p === '/preview-state' && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, updateDraft(body));
    }

    if (p === '/discard' && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, discardDraft(String(body.draftId || '')));
    }

    if (p === '/save' && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, saveState(body.state || {}, { draftId: body.draftId }));
    }

    if (p === '/reset' && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, resetState({ settings: body.settings !== false, layout: body.layout !== false, store: body.store === true }));
    }

    if (p === '/export' && req.method === 'GET') {
      res.setHeader('content-disposition', 'attachment; filename="studio-theme-state.json"');
      return sendJson(res, 200, { version: 1, exportedAt: new Date().toISOString(), state: loadSaved() });
    }

    if (p === '/import' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const state = body.state || body;
      validateState(state);
      return sendJson(res, 200, saveState(state));
    }

    if (p === '/upload' && req.method === 'POST') {
      const name = String(url.searchParams.get('name') || 'image.png');
      const ext = path.extname(name).toLowerCase();
      if (!IMAGE_TYPES[ext]) return sendJson(res, 415, { error: `Unsupported image type ${ext}` });
      const data = await readBody(req, MAX_UPLOAD);
      if (!data.length) return sendJson(res, 400, { error: 'Empty upload' });
      if (ext === '.svg' && /<script|on\w+\s*=|javascript:/i.test(data.toString('utf8'))) {
        // R8 (SVG XSS في Twig): نرفض SVG الحاوي سكربتات.
        return sendJson(res, 415, { error: 'SVG with scripts is not allowed' });
      }
      await fs.promises.mkdir(UPLOADS_DIR, { recursive: true });
      const file = `${crypto.createHash('sha1').update(data).digest('hex').slice(0, 16)}${ext}`;
      await fs.promises.writeFile(path.join(UPLOADS_DIR, file), data);
      return sendJson(res, 200, { ok: true, url: `/__studio/uploads/${file}`, bytes: data.length });
    }

    if (p === '/uploads' && req.method === 'GET') {
      let files = [];
      try {
        files = (await fs.promises.readdir(UPLOADS_DIR)).filter((f) => IMAGE_TYPES[path.extname(f).toLowerCase()]);
      } catch {
        files = []; // المجلد غائب بعد — نفس سلوك existsSync السابق
      }
      return sendJson(res, 200, { files: files.map((f) => `/__studio/uploads/${f}`) });
    }

    if (p === '/store-theme' && req.method === 'GET') {
      // قيم المتجر قبل طبقة المحرر: لعرض «قيمة المتجر» بجانب كل إعداد وزر «استرجاع».
      const lang = url.searchParams.get('lang') === 'en' ? 'en' : 'ar';
      const r = await fetch(`${INTERNAL_API_BASE}/store/settings?${SETTINGS_INCLUDE}`, { headers: { 'x-studio-raw': '1', 'accept-language': lang, lang } });
      const json = await r.json().catch(() => ({}));
      const t = json?.data?.theme || {};
      return sendJson(res, r.ok ? 200 : r.status, {
        settings: t.settings || {},
        color: t.color || {},
        font: t.font || null,
        customization: t.customization || null,
        store: { name: json?.data?.store?.name, logo: json?.data?.store?.logo, id: json?.data?.store?.id },
      });
    }

    if (p === '/store-blocks' && req.method === 'GET') {
      const lang = url.searchParams.get('lang') === 'en' ? 'en' : 'ar';
      // ترويسات المحرك كاملة (ENGINE_HEADERS) — سلة تعيد شكل React (حقول المكوّن مسطّحة، features…) لا شكل Twig ({component:{…}}).
      const hook = url.searchParams.get('hooks');
      const qs = new URLSearchParams();
      if (hook) {
        qs.set('hooks', hook);
        for (const k of ['product_id', 'category_id', 'page_id']) if (url.searchParams.get(k)) qs.set(k, url.searchParams.get(k));
      }
      const r = await fetch(`${INTERNAL_API_BASE}/component/list${hook ? `?${qs}` : ''}`, {
        headers: { ...ENGINE_HEADERS, 'x-studio-raw': '1', 'accept-language': lang, lang },
      });
      const json = await r.json().catch(() => ({}));
      return sendJson(res, r.ok ? 200 : r.status, { blocks: Array.isArray(json.data) ? json.data : [] });
    }

    if (p === '/pages' && req.method === 'GET') return sendJson(res, 200, { groups: PAGE_GROUPS });
    if (p === '/store-menus' && req.method === 'GET') {
      return sendJson(res, 200, await storeMenus(url.searchParams.get('lang') === 'en' ? 'en' : 'ar'));
    }
    if (p === '/store-info' && req.method === 'GET') {
      return sendJson(res, 200, await storeInfo(url.searchParams.get('lang') === 'en' ? 'en' : 'ar'));
    }
    if (p === '/gallery' && req.method === 'GET') return sendJson(res, 200, { items: gallery(UPLOADS_DIR) });
    if (p === '/icons' && req.method === 'GET') return sendJson(res, 200, { icons: icons() });
    if (p === '/compat' && req.method === 'GET') return sendJson(res, 200, await compat());

    return sendJson(res, 404, { error: `Unknown editor endpoint ${p}` });
  } catch (err) {
    const status = err.statusCode || 500;
    if (status >= 500) console.error('[api-editor]', err);
    if (!res.headersSent) return sendJson(res, status, { error: String(err.message || err) });
    res.end();
  }
}

/** ‎/editor‎ و ‎/__studio/uploads/*‎ — يعيد true إن خدم الطلب. غير متزامن: القراءة
 *  عبر fs.promises حتى لا يُحجز event loop بملفات ثابتة على مسار الطلب. */
export async function serveEditorStatic(req, res, url) {
  if (url.pathname.startsWith('/__studio/uploads/')) {
    const file = path.join(UPLOADS_DIR, path.basename(url.pathname));
    const type = IMAGE_TYPES[path.extname(file).toLowerCase()];
    let stat = null;
    try {
      stat = await fs.promises.stat(file);
    } catch {
      stat = null;
    }
    if (!type || !stat || stat.isDirectory()) {
      res.writeHead(404);
      res.end();
      return true;
    }
    res.writeHead(200, {
      'content-type': type,
      'cache-control': 'public, max-age=31536000, immutable',
      // SVG المرفوع يُعرض كصورة فقط، لا كمستند قادر على تشغيل سكربت.
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'x-content-type-options': 'nosniff',
    });
    res.end(await fs.promises.readFile(file));
    return true;
  }
  if (url.pathname === '/editor' || url.pathname.startsWith('/editor/')) {
    const rel = url.pathname === '/editor' || url.pathname === '/editor/' ? 'index.html' : url.pathname.slice('/editor/'.length);
    const file = path.normalize(path.join(EDITOR_DIR, rel));
    if (!file.startsWith(EDITOR_DIR + path.sep)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('المحرر غير موجود');
      return true;
    }
    let stat = null;
    try {
      stat = await fs.promises.stat(file);
    } catch {
      stat = null;
    }
    if (!stat || stat.isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('المحرر غير موجود');
      return true;
    }
    res.writeHead(200, {
      'content-type': STATIC_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(await fs.promises.readFile(file));
    return true;
  }
  return false;
}

export { DRAFT_HEADER };
