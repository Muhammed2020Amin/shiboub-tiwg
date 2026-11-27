// ─────────────────────────────────────────────────────────────────────────────
// إطار المعاينة للجوال والتابلت — مقاسات قياسية حقيقية + تحجيم بصري للملاءمة
//
// الإطار (iframe) يُعرض دائمًا بمقاس الجهاز القياسي الحقيقي (CSS px) فيرى الثيم نفس
// viewport الجهاز (نقاط التوقف، وحدات vh/dvh، innerWidth) — ثم يُصغَّر بصريًا فقط
// عبر transform: scale ليتسع داخل المساحة المتاحة (كما في Chrome DevTools ومحرر Shopify).
// لا يُضغط الارتفاع أبدًا: 390×844 يبقى 390×844 مهما صغرت النافذة.
//
// يراقب data-device / data-bezel / data-toolbar على #preview-frame-wrap (MutationObserver)، فيبقى منطق
// أزرار الأجهزة في chrome.js وتفضيل الإطار في panels.js كما هو دون تعديل.
// ─────────────────────────────────────────────────────────────────────────────
import { $, $$ } from './core.js';

/** مقاسات CSS القياسية (viewport) — المرجع: إعدادات أجهزة Chrome DevTools. */
export const DEVICES = {
  mobile: { w: 390, h: 844, label: 'جوال', ref: 'iPhone 15 / 14 / 13' },
  tablet: { w: 820, h: 1180, label: 'تابلت', ref: 'iPad Air / iPad 10' },
};
const ORIENT_KEY = 'ed-device-orient';
const ZOOM_KEY = 'ed-device-zoom';
/** أصغر تحجيم مقبول عند «الملاءمة» قبل التحول لملاءمة العرض مع تمرير عمودي (الشاشات الضيقة جدًا). */
const MIN_FIT_SCALE = 0.45;

const state = {
  orient: read(ORIENT_KEY, 'portrait', ['portrait', 'landscape']),
  zoom: read(ZOOM_KEY, 'fit', ['fit', '100']),
  scale: 1,
};

function read(key, fallback, allowed) {
  try { const v = localStorage.getItem(key); return allowed.includes(v) ? v : fallback; } catch { return fallback; }
}
function persist(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}
const px = (value) => parseFloat(value) || 0;

/** المقاس الفعلي للجهاز الحالي مع الاتجاه، أو null لسطح المكتب. */
export function currentDevice() {
  const wrap = $('#preview-frame-wrap');
  const spec = DEVICES[wrap?.dataset.device];
  if (!spec) return null;
  const land = state.orient === 'landscape';
  return { ...spec, key: wrap.dataset.device, w: land ? spec.h : spec.w, h: land ? spec.w : spec.h, landscape: land };
}

function layout() {
  const wrap = $('#preview-frame-wrap');
  const stage = $('#device-stage');
  const dev = currentDevice();
  wrap.dataset.orient = state.orient;
  wrap.dataset.zoom = state.zoom;
  if (!dev) {
    stage.style.removeProperty('width');
    stage.style.removeProperty('height');
    wrap.style.removeProperty('--dev-s');
    state.scale = 1;
    return;
  }
  const frameEl = $('#preview-frame');
  // سُمك الإطار من CSS نفسه (متغيرات التصميم) — 0 عند إخفاء الإطار
  const bezel = px(getComputedStyle(frameEl).borderTopWidth);
  const outerW = dev.w + bezel * 2;
  const outerH = dev.h + bezel * 2;
  // المساحة المتاحة = منطقة المحتوى في الغلاف ناقص شريط الأدوات والفجوة
  const cs = getComputedStyle(wrap);
  const toolbar = $('#device-toolbar');
  // الشريط قد يكون مخفيًا من الإعدادات (offsetHeight = 0) ⇐ لا نحجز له ولا للفجوة
  const used = toolbar.offsetHeight ? toolbar.offsetHeight + px(cs.rowGap) : 0;
  const availW = wrap.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight);
  const availH = wrap.clientHeight - px(cs.paddingTop) - px(cs.paddingBottom) - used;
  let scale = 1;
  if (state.zoom === 'fit') {
    scale = Math.min(1, availW / outerW, availH / outerH);
    // شاشة ضيقة جدًا: ملاءمة العرض فقط والتمرير عموديًا أوضح من جهاز مجهري
    if (scale < MIN_FIT_SCALE) scale = Math.min(1, availW / outerW);
  }
  scale = Math.max(0.1, Math.floor(scale * 1000) / 1000);
  state.scale = scale;
  wrap.style.setProperty('--dev-w', dev.w + 'px');
  wrap.style.setProperty('--dev-h', dev.h + 'px');
  wrap.style.setProperty('--dev-s', String(scale));
  stage.style.width = Math.round(outerW * scale) + 'px';
  stage.style.height = Math.round(outerH * scale) + 'px';
  paintToolbar(dev, scale);
}

function paintToolbar(dev, scale) {
  $('#device-icon').className = dev.key === 'tablet' ? 'sicon-ipad' : 'sicon-iphone';
  $('#device-name').textContent = dev.label;
  $('#device-dims').textContent = `${dev.w} × ${dev.h}`;
  $('#device-dims').title = `مقاس قياسي (${dev.ref})${dev.landscape ? ' — أفقي' : ''}`;
  const pct = Math.round(scale * 100);
  $('#device-zoom-value').textContent = `${pct}%`;
  $$('#device-zoom-seg [data-zoom]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.zoom === state.zoom)));
  const rot = $('#btn-device-rotate');
  rot.setAttribute('aria-pressed', String(dev.landscape));
  rot.title = dev.landscape ? 'تدوير إلى الوضع الطولي' : 'تدوير إلى الوضع الأفقي';
  rot.setAttribute('aria-label', rot.title);
}

let raf = 0;
function schedule() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(layout);
}

export function setOrientation(orient) {
  state.orient = orient === 'landscape' ? 'landscape' : 'portrait';
  persist(ORIENT_KEY, state.orient);
  layout();
}
export function setZoom(zoom) {
  state.zoom = zoom === '100' ? '100' : 'fit';
  persist(ZOOM_KEY, state.zoom);
  layout();
}

export function wireDevice() {
  const wrap = $('#preview-frame-wrap');
  $('#btn-device-rotate').onclick = () => setOrientation(state.orient === 'landscape' ? 'portrait' : 'landscape');
  $$('#device-zoom-seg [data-zoom]').forEach((b) => { b.onclick = () => setZoom(b.dataset.zoom); });
  new MutationObserver(schedule).observe(wrap, { attributes: true, attributeFilter: ['data-device', 'data-bezel', 'data-toolbar'] });
  new ResizeObserver(schedule).observe(wrap);
  // تبديل السمة يغيّر متغيرات الإطار (سُمك/لون) — إعادة حساب احتياطًا
  new MutationObserver(schedule).observe(document.documentElement, { attributes: true, attributeFilter: ['data-ed-theme'] });
  layout();
}
