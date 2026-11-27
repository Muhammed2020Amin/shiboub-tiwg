// ─────────────────────────────────────────────────────────────────────────────
// ترتيب بالسحب — Pointer Events (فأرة + لمس + قلم) + لوحة مفاتيح + قارئ الشاشة
//
// أفضل من سحب HTML5 الأصلي (draggable) المستخدم سابقًا:
//  • يعمل باللمس (HTML5 DnD لا يعمل على الجوال/التابلت).
//  • ترتيب حي: العنصر يتبع المؤشر والعناصر المجاورة تنزاح بحركة ناعمة لتُظهر موضع الإفلات.
//  • تمرير تلقائي قرب حواف لوحة التمرير أثناء السحب.
//  • لوحة المفاتيح (نمط WAI-ARIA للقوائم القابلة لإعادة الترتيب):
//      Space/Enter على المقبض = التقاط · ↑/↓ = تحريك · Home/End = الأول/الأخير
//      Space/Enter = إفلات · Escape = إلغاء — مع إعلانات aria-live بالعربية.
//  • لا يغيّر DOM أثناء السحب (transform فقط) ⇐ البيانات تبقى مصدر الحقيقة: onMove(from, to)
//    يحدّث الحالة وتُعاد الرسمة كالمعتاد، ثم يعود التركيز لمقبض العنصر في موضعه الجديد.
//  • prefers-reduced-motion يلغي الحركات (CSS).
//  • آمن للاستدعاء عند كل إعادة رسم على الحاوية نفسها (مثل #home-elements الثابتة): المستمعات تُركّب مرة واحدة
//    والإعدادات (onMove/label…) تُحدَّث في كل استدعاء ⇐ لا تكرار للمعالجات ولا إغلاقات قديمة.
// ─────────────────────────────────────────────────────────────────────────────

const DRAG_THRESHOLD = 4; // px قبل بدء السحب (لا يتعارض مع النقر)
const EDGE = 48; // px منطقة التمرير التلقائي
const MAX_SPEED = 16; // px لكل إطار

let live = null; // منطقة الإعلانات المشتركة
function announce(msg) {
  if (!live) {
    live = document.createElement('div');
    live.className = 'sr-only';
    live.setAttribute('aria-live', 'assertive');
    live.setAttribute('aria-atomic', 'true');
    document.body.append(live);
  }
  live.textContent = '';
  // إطار لاحق ليلتقط القارئ التغيير حتى لو تكرر النص نفسه
  requestAnimationFrame(() => { live.textContent = msg; });
}

let help = null; // وصف تعليمات المقبض (aria-describedby) — عنصر واحد للمستند
export function sortHelpId() {
  if (!help) {
    help = document.createElement('p');
    help.id = 'sort-help';
    help.className = 'sr-only';
    help.textContent = 'اضغط مسافة أو Enter لالتقاط العنصر، ثم الأسهم للتحريك، ثم مسافة أو Enter للإفلات، أو Escape للإلغاء. يمكن أيضًا السحب بالفأرة أو باللمس.';
    (document.querySelector('#editor-sidebar') || document.body).append(help); // داخل معلم الشريط الجانبي
  }
  return help.id;
}

/** أقرب حاوية تمرير عمودي. */
function scrollParent(el) {
  for (let n = el.parentElement; n; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n;
  }
  return document.scrollingElement;
}

const pending = new Map(); // group → فهرس ينتظر استعادة التركيز بعد إعادة الرسم
const configs = new WeakMap(); // list → الإعدادات الحية (تُحدَّث عند كل استدعاء)

/**
 * يجعل أبناء list المباشرين (المطابقين لـ item) قابلين لإعادة الترتيب عبر مقبض.
 * @param {HTMLElement} list
 * @param {object} o
 * @param {string} o.group     معرّف ثابت للقائمة (يبقى بعد إعادة الرسم) — لاستعادة التركيز
 * @param {string} o.item      محدد العنصر (ابن مباشر)
 * @param {string} o.handle    محدد المقبض داخل العنصر (يُفضّل <button>)
 * @param {(i:number)=>string} o.label  اسم العنصر للإعلانات
 * @param {(from:number,to:number)=>void} o.onMove
 */
export function makeSortable(list, opts) {
  const known = configs.get(list);
  const cfg = Object.assign(known || {}, { label: (i) => `العنصر ${i + 1}` }, opts);
  const { group, handle } = cfg;
  const label = (i) => cfg.label(i);
  const onMove = (from, to) => cfg.onMove(from, to);
  list.dataset.sortGroup = group;
  list.classList.add('sortable');
  const items = () => [...list.children].filter((c) => c.matches(cfg.item));
  const helpId = sortHelpId();
  items().forEach((el, i) => {
    el.dataset.sortIndex = String(i);
    const hd = el.querySelector(handle);
    if (!hd) return;
    hd.setAttribute('aria-describedby', helpId);
    hd.setAttribute('aria-roledescription', 'مقبض سحب');
  });
  // استعادة التركيز بعد إعادة الرسم (لوحة المفاتيح)
  if (pending.has(group)) {
    const to = pending.get(group);
    pending.delete(group);
    requestAnimationFrame(() => items()[to]?.querySelector(handle)?.focus({ preventScroll: false }));
  }
  if (known) return; // المستمعات مركّبة مسبقًا على هذه الحاوية — تكفي الإعدادات المحدّثة أعلاه
  configs.set(list, cfg);

  // ── حالة السحب المشتركة (فأرة/لمس أو لوحة مفاتيح) ──
  let s = null;

  function begin(el, mode) {
    const els = items();
    const from = els.indexOf(el);
    const rects = els.map((n) => n.getBoundingClientRect());
    const gap = rects.length > 1 ? Math.max(0, rects[1].top - rects[0].bottom) : 0;
    s = { el, els, from, to: from, rects, shift: rects[from].height + gap, mode, scroller: scrollParent(list), scroll0: 0, dy: 0, raf: 0 };
    s.scroll0 = s.scroller.scrollTop;
    list.classList.add('is-sorting');
    el.classList.add('is-sort-active');
    document.documentElement.classList.add('is-sorting-doc');
    els.forEach((n) => n !== el && n.classList.add('is-sort-shifting'));
  }

  /** إزاحة العناصر بين from و to لإظهار موضع الإفلات. */
  function paint() {
    const { els, from, to, shift } = s;
    els.forEach((n, i) => {
      if (n === s.el) return;
      let y = 0;
      if (from < to && i > from && i <= to) y = -shift;
      else if (from > to && i >= to && i < from) y = shift;
      n.style.transform = y ? `translateY(${y}px)` : '';
    });
    if (s.mode === 'keyboard') {
      // بلوحة المفاتيح: العنصر يقفز لموضعه الجديد (يحاذي حافة العنصر الذي حلّ مكانه)
      const y = to > from ? s.rects[to].bottom - s.rects[from].bottom : to < from ? s.rects[to].top - s.rects[from].top : 0;
      s.el.style.transform = y ? `translateY(${y}px)` : '';
    }
  }

  function finish(commit) {
    if (!s) return;
    const { el, els, from, to, mode } = s;
    cancelAnimationFrame(s.raf);
    els.forEach((n) => { n.style.transform = ''; n.classList.remove('is-sort-shifting'); });
    el.classList.remove('is-sort-active', 'is-sort-kbd');
    list.classList.remove('is-sorting');
    document.documentElement.classList.remove('is-sorting-doc');
    const name = label(from);
    s = null;
    if (commit && to !== from) {
      if (mode === 'keyboard') pending.set(cfg.group, to);
      announce(`أُفلت «${name}» في الموضع ${to + 1} من ${els.length}.`);
      onMove(from, to);
    } else if (mode === 'keyboard') {
      announce(commit ? `أُفلت «${name}» في موضعه.` : `أُلغي التحريك. «${name}» عاد للموضع ${from + 1}.`);
    }
  }

  // ── المؤشر (فأرة/لمس/قلم) ──
  list.addEventListener('pointerdown', (e) => {
    const hd = e.target.closest(cfg.handle);
    if (!hd || !list.contains(hd) || e.button !== 0 || s) return;
    const el = hd.closest(cfg.item);
    if (!el || el.parentElement !== list) return;
    e.preventDefault(); // لا تحديد نص ولا تمرير باللمس (touch-action: none على المقبض)
    hd.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    let started = false;
    let lastY = y0;

    const autoScroll = () => {
      if (!s) return;
      const sc = s.scroller;
      const r = sc === document.scrollingElement ? { top: 0, bottom: innerHeight } : sc.getBoundingClientRect();
      let v = 0;
      if (lastY < r.top + EDGE) v = -MAX_SPEED * Math.min(1, (r.top + EDGE - lastY) / EDGE);
      else if (lastY > r.bottom - EDGE) v = MAX_SPEED * Math.min(1, (lastY - (r.bottom - EDGE)) / EDGE);
      if (v) { sc.scrollTop += v; track(lastY); }
      s.raf = requestAnimationFrame(autoScroll);
    };

    const track = (y) => {
      const ds = s.scroller.scrollTop - s.scroll0;
      s.dy = y - y0 + ds;
      s.el.style.transform = `translateY(${s.dy}px)`;
      // الموضع الهدف = عدد العناصر الأخرى التي يقع منتصفها فوق مركز العنصر المسحوب (إحداثيات ما قبل السحب)
      const r = s.rects[s.from];
      const center = r.top + r.height / 2 + s.dy;
      let to = 0;
      s.rects.forEach((q, i) => { if (i !== s.from && q.top + q.height / 2 < center) to++; });
      if (to !== s.to) { s.to = to; paint(); }
    };

    const move = (ev) => {
      lastY = ev.clientY;
      if (!started) {
        if (Math.abs(ev.clientY - y0) < DRAG_THRESHOLD) return;
        started = true;
        begin(el, 'pointer');
        s.raf = requestAnimationFrame(autoScroll);
      }
      track(ev.clientY);
    };
    const end = (ev) => {
      hd.removeEventListener('pointermove', move);
      hd.removeEventListener('pointerup', end);
      hd.removeEventListener('pointercancel', end);
      hd.removeEventListener('lostpointercapture', end);
      if (!started) return;
      // النقرة التي يولّدها المتصفح بعد الإفلات قد تصيب رأس عنصر أُعيد رسمه (فتطويه/توسّعه) — نبتلعها مرة واحدة
      const swallow = (ce) => { ce.stopPropagation(); ce.preventDefault(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
      finish(ev.type === 'pointerup');
    };
    hd.addEventListener('pointermove', move);
    hd.addEventListener('pointerup', end);
    hd.addEventListener('pointercancel', end);
    hd.addEventListener('lostpointercapture', end);
  });

  // ── لوحة المفاتيح ──
  list.addEventListener('keydown', (e) => {
    const hd = e.target.closest?.(cfg.handle);
    if (!hd || !list.contains(hd)) return;
    const el = hd.closest(cfg.item);
    if (!el || el.parentElement !== list) return;
    const key = e.key;
    if (!s) {
      if (key === ' ' || key === 'Enter') {
        e.preventDefault();
        begin(el, 'keyboard');
        el.classList.add('is-sort-kbd');
        hd.setAttribute('aria-pressed', 'true');
        announce(`التُقط «${label(s.from)}». الموضع ${s.from + 1} من ${s.els.length}. الأسهم للتحريك، مسافة أو Enter للإفلات، Escape للإلغاء.`);
      }
      return;
    }
    if (s.el !== el) return;
    const n = s.els.length;
    let to = s.to;
    if (key === 'ArrowUp') to = Math.max(0, to - 1);
    else if (key === 'ArrowDown') to = Math.min(n - 1, to + 1);
    else if (key === 'Home') to = 0;
    else if (key === 'End') to = n - 1;
    else if (key === ' ' || key === 'Enter') { e.preventDefault(); hd.setAttribute('aria-pressed', 'false'); finish(true); return; }
    else if (key === 'Escape') { e.preventDefault(); e.stopPropagation(); hd.setAttribute('aria-pressed', 'false'); finish(false); return; }
    else if (key === 'Tab') { hd.setAttribute('aria-pressed', 'false'); finish(false); return; }
    else return;
    e.preventDefault();
    if (to !== s.to) {
      s.to = to;
      paint();
      announce(`الموضع ${to + 1} من ${n}.`);
    }
  });
  list.addEventListener('focusout', (e) => {
    if (s?.mode === 'keyboard' && e.target.closest?.(cfg.handle) && !list.contains(e.relatedTarget)) finish(false);
  });
}

/** نقل عنصر في مصفوفة (نسخة جديدة). */
export function moveItem(arr, from, to) {
  const next = arr.slice();
  const [m] = next.splice(from, 1);
  next.splice(to, 0, m);
  return next;
}
