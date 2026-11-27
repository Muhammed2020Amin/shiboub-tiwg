// ─────────────────────────────────────────────────────────────────────────────
// أشرطة تمرير تظهر عند الحاجة فقط (overlay-style) — كما في macOS وأدوات التصميم الحديثة
//
// • CSS (editor.src.css) يجعل المقبض شفافًا افتراضيًا ويُظهره عند وجود إحدى الحالات:
//     .is-scrolling      أثناء التمرير وحتى HIDE_DELAY بعد آخر حركة
//     .is-scrollbar-hot  المؤشر فوق مسار الشريط نفسه (ليمكن الإمساك به وسحبه)
// • لا تغيير في التخطيط إطلاقًا: مساحة الشريط محجوزة دائمًا والمقبض فقط يظهر/يختفي.
// • مستمع واحد على المستند (scroll لا ينتشر صعودًا، لذا capture) — passive بلا كلفة.
// • يحترم المستخدم: forced-colors يعيد أشرطة النظام (CSS)، وprefers-reduced-motion يلغي التلاشي.
// ─────────────────────────────────────────────────────────────────────────────

const HIDE_DELAY = 900; // ms — قريب من سلوك macOS
const timers = new WeakMap();
let hot = null; // العنصر الذي يحوم المؤشر فوق مسار شريطه
let dragging = null; // العنصر الذي يُسحب مقبضه الآن

/** عنصر التمرير الحقيقي لحدث scroll (المستند نفسه ← العنصر الجذر). */
const scroller = (target) => (target === document || target === window ? document.scrollingElement : target);

function show(el) {
  if (!(el instanceof Element)) return;
  el.classList.add('is-scrolling');
  clearTimeout(timers.get(el));
  timers.set(el, setTimeout(() => hide(el), HIDE_DELAY));
}
function hide(el) {
  // لا نخفي ما دام المستخدم يمسك المقبض أو يحوم فوق المسار
  if (el === dragging || el === hot) {
    timers.set(el, setTimeout(() => hide(el), HIDE_DELAY));
    return;
  }
  el.classList.remove('is-scrolling');
}

/** هل النقطة فوق شريط تمرير العنصر؟ (داخل الصندوق، خارج منطقة المحتوى) — يعمل مع RTL حيث الشريط يسارًا. */
function onScrollbar(el, x, y) {
  const hasY = el.scrollHeight > el.clientHeight;
  const hasX = el.scrollWidth > el.clientWidth;
  if (!hasY && !hasX) return false;
  const r = el.getBoundingClientRect();
  const left = r.left + el.clientLeft;
  const top = r.top + el.clientTop;
  const inside = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  const inContent = x >= left && x < left + el.clientWidth && y >= top && y < top + el.clientHeight;
  return inside && !inContent;
}

function setHot(el) {
  if (hot === el) return;
  if (hot) {
    hot.classList.remove('is-scrollbar-hot');
    show(hot); // يتلاشى بعد المهلة بدل الاختفاء الفوري
  }
  hot = el;
  if (el) {
    el.classList.add('is-scrollbar-hot');
    // الخروج من العنصر مباشرة (مثلًا إلى إطار المعاينة الذي يبتلع pointermove) يُنهي الحالة
    el.addEventListener('pointerleave', () => { if (hot === el) setHot(null); }, { once: true });
  }
}

let raf = 0;
let last = null;
function onPointerMove(e) {
  if (e.pointerType === 'touch') return; // اللمس: أشرطة النظام العائمة أصلًا
  last = e;
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    const t = last.target;
    // فوق شريط التمرير يكون الهدف هو عنصر التمرير نفسه
    setHot(t instanceof Element && onScrollbar(t, last.clientX, last.clientY) ? t : null);
  });
}

export function wireScrollbars() {
  document.documentElement.classList.add('has-autohide-scrollbars');
  document.addEventListener('scroll', (e) => show(scroller(e.target)), { capture: true, passive: true });
  document.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('pointerdown', (e) => {
    if (e.target instanceof Element && onScrollbar(e.target, e.clientX, e.clientY)) {
      dragging = e.target;
      show(dragging);
    }
  }, { passive: true });
  const release = () => { if (dragging) { const el = dragging; dragging = null; show(el); } };
  document.addEventListener('pointerup', release, { passive: true });
  document.addEventListener('pointercancel', release, { passive: true });
  // مغادرة النافذة: لا يبقى شريط «عالق» ظاهرًا
  document.documentElement.addEventListener('pointerleave', () => setHot(null));
  window.addEventListener('blur', () => { setHot(null); release(); });
}
