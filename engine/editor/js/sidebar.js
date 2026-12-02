// الشريط الجانبي — منقول من محرر shiboub-twig: صفحات فرعية داخل اللوحة (محرر العنصر/المكتبة/الكتالوج)،
// العرض أفقيًا على الكمبيوتر والارتفاع رأسيًا في لوحة الجوال، بالسحب ولوحة المفاتيح، مع الطي والتلميحات.
import { $, $$ } from './core.js';

export const sidebar = { view: 'root', returnFocus: null, returnEntry: null, collapsed: false, width: 420, preferredWidth: 420, height: 0, preferredHeight: null };
const sidebarPages = { component: '#component-editor', library: '#element-library', catalog: '#product-picker-overlay' };
const hooks = { onRoot: [], onCatalogClose: null };
export const onSidebarRoot = (fn) => hooks.onRoot.push(fn);
export const setCatalogCloser = (fn) => { hooks.onCatalogClose = fn; };

export function sidebarPage(view, focusTarget) {
  if (view !== 'root' && sidebar.view === 'root') {
    sidebar.returnFocus = document.activeElement;
    sidebar.returnEntry = sidebar.returnFocus?.closest?.('[data-entry-id]')?.dataset.entryId;
  }
  sidebar.view = view;
  $('.editor-panels').dataset.sidebarView = view;
  for (const [name, selector] of Object.entries(sidebarPages)) {
    const el = $(selector);
    el.classList.toggle('hidden', name !== view);
    el.inert = name !== view;
  }
  $$('.editor-panels > .epanel').forEach((panel) => { panel.inert = view !== 'root'; });
  if (view !== 'root' && sidebar.collapsed) setSidebarCollapsed(false);
  if (focusTarget) requestAnimationFrame(() => $(focusTarget)?.focus({ preventScroll: true }));
  else if (view === 'root') {
    const target = sidebar.returnFocus?.isConnected
      ? sidebar.returnFocus
      : sidebar.returnEntry ? $('[data-entry-id="' + CSS.escape(sidebar.returnEntry) + '"] .el-act--edit') : null;
    target?.focus({ preventScroll: true });
  }
}
export function closeSidebarPage() {
  if (sidebar.view === 'catalog' && hooks.onCatalogClose) { hooks.onCatalogClose(); return; }
  hooks.onRoot.forEach((fn) => fn());
  sidebarPage('root');
}
const isBottomSheet = () => window.innerWidth <= 860;
const SHEET_OVERLAP = 12; // Original -mt-3 sheet overlap; the grip adds no layout space.
function sidebarBounds() {
  return { min: 300, max: Math.min(720, Math.max(300, window.innerWidth - 330)) };
}
export function sidebarHeightBounds() {
  const available = $('.editor-layout').getBoundingClientRect().height;
  const nav = $('#editor-tabs').getBoundingClientRect().height;
  const inset = parseFloat(getComputedStyle($('#editor-sidebar')).paddingBottom) || 0;
  const min = Math.ceil(nav + inset);
  // Keep some preview reachable while resizing the existing bottom sheet.
  const max = Math.max(min, Math.floor(available + SHEET_OVERLAP - Math.min(96, available / 4)));
  return { min, max };
}
function defaultSidebarHeight() {
  return (window.innerHeight <= 640 ? window.innerHeight * 0.5 : Math.min(512, window.innerHeight * 0.46)) + SHEET_OVERLAP;
}
function describeResizer(bounds = null) {
  const mobile = isBottomSheet(), handle = $('#sidebar-resizer');
  bounds ??= mobile ? sidebarHeightBounds() : sidebarBounds();
  const value = mobile ? (sidebar.collapsed ? bounds.min : sidebar.height) : sidebar.width;
  handle.setAttribute('aria-orientation', mobile ? 'horizontal' : 'vertical');
  handle.setAttribute('aria-label', mobile ? 'تغيير ارتفاع لوحة التحرير' : 'تغيير عرض الشريط الجانبي');
  handle.setAttribute('aria-valuemin', bounds.min); handle.setAttribute('aria-valuemax', bounds.max);
  handle.setAttribute('aria-valuenow', Math.round(value)); handle.setAttribute('aria-valuetext', Math.round(value) + ' بكسل');
  handle.title = mobile
    ? 'اسحب لأعلى لتوسيع اللوحة ولأسفل لتصغيرها أو طيّها. لوحة المفاتيح: أعلى، أسفل، Home، End. انقر مرتين للارتفاع الافتراضي.'
    : 'اسحب يمينًا أو يسارًا لتغيير العرض؛ انقر مرتين لاستعادة العرض الافتراضي. لوحة المفاتيح: الأسهم، Home، End.';
  // Keep the folded mobile grip interactive so touch can reopen the sheet.
  const shortLandscape = mobile && window.innerHeight <= 500 && window.innerWidth > window.innerHeight;
  const hidden = shortLandscape || (!mobile && sidebar.collapsed);
  handle.tabIndex = hidden ? -1 : 0;
  handle.setAttribute('aria-hidden', String(hidden));
}
export function setSidebarWidth(value, persist = true) {
  const { min, max } = sidebarBounds();
  sidebar.width = Math.round(Math.min(max, Math.max(min, Number(value) || 420)));
  $('.editor-layout').style.setProperty('--sidebar-w', sidebar.width + 'px');
  $('#sidebar-width-label').textContent = sidebar.width + 'px';
  if (!isBottomSheet()) describeResizer({ min, max });
  if (persist) { sidebar.preferredWidth = sidebar.width; try { localStorage.setItem('ed-sidebar-width', String(sidebar.width)); } catch {} }
}
export function setSidebarHeight(value, persist = true) {
  const { min, max } = sidebarHeightBounds();
  const height = Number(value);
  sidebar.height = Math.round(Math.min(max, Math.max(min, Number.isFinite(height) ? height : defaultSidebarHeight())));
  $('.editor-layout').style.setProperty('--sidebar-h', sidebar.height + 'px');
  if (isBottomSheet()) describeResizer({ min, max });
  if (persist) { sidebar.preferredHeight = sidebar.height; try { localStorage.setItem('ed-sidebar-height', String(sidebar.height)); } catch {} }
}
export function setSidebarCollapsed(collapsed, persist = true) {
  sidebar.collapsed = !!collapsed;
  $('.editor-layout').classList.toggle('is-sidebar-collapsed', sidebar.collapsed);
  const body = $('#sidebar-body');
  if (sidebar.collapsed && body.contains(document.activeElement)) $('#sidebar-toggle').focus();
  body.hidden = sidebar.collapsed; body.inert = sidebar.collapsed;
  const button = $('#sidebar-toggle');
  button.setAttribute('aria-expanded', String(!sidebar.collapsed));
  const label = sidebar.collapsed ? 'توسيع الشريط الجانبي' : 'طي الشريط الجانبي';
  button.setAttribute('aria-label', label); button.dataset.tooltip = label; button.removeAttribute('title');
  button.querySelector('.sidebar-toggle__arrow').setAttribute('d', sidebar.collapsed ? 'm12 9-3 3 3 3' : 'm9 9 3 3-3 3');
  describeResizer();
  if (persist) try { localStorage.setItem('ed-sidebar-collapsed', String(sidebar.collapsed)); } catch {}
}

export function wireSidebar() {
  const panels = $('.editor-panels');
  for (const selector of Object.values(sidebarPages)) { const page = $(selector); page.classList.add('sidebar-page'); panels.appendChild(page); }
  $('#sidebar-toggle').onclick = () => { finish(); setSidebarCollapsed(!sidebar.collapsed); };
  try {
    sidebar.width = Number(localStorage.getItem('ed-sidebar-width')) || 420;
    const height = Number(localStorage.getItem('ed-sidebar-height'));
    sidebar.preferredHeight = height > 0 && Number.isFinite(height) ? height : null;
    sidebar.collapsed = localStorage.getItem('ed-sidebar-collapsed') === 'true';
  } catch {}
  sidebar.preferredWidth = sidebar.width;
  setSidebarWidth(sidebar.width, false);
  setSidebarHeight(sidebar.preferredHeight ?? defaultSidebarHeight(), false);
  setSidebarCollapsed(sidebar.collapsed);
  const handle = $('#sidebar-resizer');
  let drag = null;
  function finish(event) {
    if (!drag) return;
    const previous = drag; drag = null;
    if (handle.hasPointerCapture(previous.id)) handle.releasePointerCapture(previous.id);
    $('.sidebar-resize-shield')?.remove();
    $('.editor-layout').classList.remove('is-resizing'); handle.classList.remove('is-dragging');
    if (previous.mobile) {
      if (event?.type === 'pointercancel') {
        setSidebarHeight(previous.collapsed ? (sidebar.preferredHeight ?? defaultSidebarHeight()) : previous.height, false); setSidebarCollapsed(previous.collapsed);
      } else if (sidebar.height <= sidebarHeightBounds().min + 24) {
        setSidebarCollapsed(true);
        setSidebarHeight(sidebar.preferredHeight ?? defaultSidebarHeight(), false);
      } else {
        setSidebarHeight(sidebar.height); setSidebarCollapsed(false);
      }
    } else setSidebarWidth(sidebar.width);
  }
  handle.addEventListener('pointerdown', (event) => {
    const mobile = isBottomSheet();
    if (event.button !== 0 || event.isPrimary === false || drag || (!mobile && sidebar.collapsed)) return;
    event.preventDefault();
    drag = { id: event.pointerId, mobile, start: mobile ? event.clientY : event.clientX,
      width: $('#editor-sidebar').getBoundingClientRect().width,
      height: $('#editor-sidebar').getBoundingClientRect().height, collapsed: sidebar.collapsed };
    handle.setPointerCapture(event.pointerId);
    const shield = document.createElement('div'); shield.className = 'sidebar-resize-shield'; shield.setAttribute('aria-hidden', 'true'); document.body.appendChild(shield);
    $('.editor-layout').classList.add('is-resizing'); handle.classList.add('is-dragging');
  });
  handle.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    if (drag.mobile) {
      if (sidebar.collapsed) setSidebarCollapsed(false, false);
      setSidebarHeight(drag.height + drag.start - event.clientY, false);
    } else setSidebarWidth(drag.width + drag.start - event.clientX, false);
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(name, finish);
  window.addEventListener('blur', finish);
  handle.addEventListener('dblclick', () => {
    if (isBottomSheet()) { setSidebarCollapsed(false); setSidebarHeight(defaultSidebarHeight()); }
    else setSidebarWidth(420);
  });
  handle.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 48 : 16, mobile = isBottomSheet();
    const bounds = mobile ? sidebarHeightBounds() : sidebarBounds();
    const value = mobile ? (sidebar.collapsed ? bounds.min : sidebar.height) : sidebar.width;
    const next = mobile
      ? { ArrowUp: sidebar.collapsed ? Math.max(value + step, bounds.min + 96) : value + step, ArrowDown: value - step, Home: bounds.min, End: bounds.max }[event.key]
      : { ArrowLeft: value + step, ArrowRight: value - step, Home: bounds.min, End: bounds.max }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    if (mobile) {
      if (next <= bounds.min) setSidebarCollapsed(true);
      else { setSidebarCollapsed(false); setSidebarHeight(next); }
    } else setSidebarWidth(next);
  });
  function resize() {
    finish({ type: 'pointercancel' }); setSidebarWidth(sidebar.preferredWidth, false);
    setSidebarHeight(sidebar.preferredHeight ?? defaultSidebarHeight(), false);
    describeResizer();
  }
  window.addEventListener('resize', resize);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe($('.editor-layout'));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && sidebar.view !== 'root' && !$$('.compat-overlay:not(.sidebar-page):not(.hidden)').length) { event.preventDefault(); closeSidebarPage(); }
  });
}

// تلميح مشترك واحد لشريط الأيقونات — خارج الشريط القابل للتمرير حتى لا يُقص.
export function wireSidebarTooltips() {
  const rail = $('#editor-tabs');
  if (rail.dataset.tooltipsReady) return;
  rail.dataset.tooltipsReady = 'true';
  const tip = document.createElement('div');
  tip.id = 'sidebar-rail-tooltip'; tip.className = 'rail-tooltip';
  tip.setAttribute('role', 'tooltip'); tip.dir = 'rtl'; tip.hidden = true;
  document.body.appendChild(tip);
  const label = (button) => button.getAttribute('aria-label') || button.dataset.tooltip || button.textContent.trim();
  const buttonAt = (node) => (node instanceof Element ? node.closest('#editor-tabs button') : null);
  let owner = null, hovered = null, overTip = false, suppressed = null;
  let showTimer, hideTimer, touchTimer, touchDismissTimer, frame;
  let touch = null, touchMode = false, touchVisible = false, blockClick = null;
  function configure() {
    rail.querySelectorAll('button').forEach((button) => {
      const text = button.getAttribute('aria-label') || button.getAttribute('title') || button.textContent.trim();
      if (!button.hasAttribute('aria-label')) button.setAttribute('aria-label', text);
      if (button.dataset.tooltip !== text) button.dataset.tooltip = text;
      button.removeAttribute('title');
    });
  }
  function unlink(button) {
    if (!button) return;
    const ids = (button.getAttribute('aria-describedby') || '').split(/\s+/).filter((id) => id && id !== tip.id);
    if (ids.length) button.setAttribute('aria-describedby', ids.join(' '));
    else button.removeAttribute('aria-describedby');
  }
  function hide() {
    clearTimeout(showTimer); clearTimeout(hideTimer); clearTimeout(touchDismissTimer);
    unlink(owner); owner = null; overTip = false; touchVisible = false;
    tip.hidden = true; tip.textContent = '';
  }
  function cancelTouch() { clearTimeout(touchTimer); touch = null; }
  function keyboardTarget() {
    const button = buttonAt(document.activeElement);
    return !touchMode && button?.matches(':focus-visible') ? button : null;
  }
  function place() {
    if (!owner || tip.hidden) return;
    const rect = owner.getBoundingClientRect(), view = window.visualViewport;
    const width = view?.width || innerWidth, height = view?.height || innerHeight;
    const leftEdge = (view?.offsetLeft || 0) + 8, topEdge = (view?.offsetTop || 0) + 8;
    const rightEdge = leftEdge + width - 16, bottomEdge = topEdge + height - 16;
    const clip = rail.getBoundingClientRect();
    if (rect.bottom <= clip.top || rect.top >= clip.bottom || rect.right <= clip.left || rect.left >= clip.right) { hide(); return; }
    if (!owner.isConnected || owner.disabled || !rect.width || !rect.height || rect.bottom <= topEdge || rect.top >= bottomEdge || rect.right <= leftEdge || rect.left >= rightEdge) { hide(); return; }
    tip.style.maxWidth = Math.max(1, Math.min(260, width - 16)) + 'px';
    const bounds = tip.getBoundingClientRect(), gap = 10;
    let x, y, side;
    if (innerWidth > 860) {
      side = 'left'; x = rect.left - bounds.width - gap; y = rect.top + (rect.height - bounds.height) / 2;
      if (x < leftEdge && rect.right + gap + bounds.width <= rightEdge) { side = 'right'; x = rect.right + gap; }
    } else {
      side = 'top'; x = rect.left + (rect.width - bounds.width) / 2; y = rect.top - bounds.height - gap;
      if (y < topEdge && rect.bottom + gap + bounds.height <= bottomEdge) { side = 'bottom'; y = rect.bottom + gap; }
    }
    x = Math.max(leftEdge, Math.min(x, rightEdge - bounds.width));
    y = Math.max(topEdge, Math.min(y, bottomEdge - bounds.height));
    tip.dataset.side = side; tip.style.left = Math.round(x) + 'px'; tip.style.top = Math.round(y) + 'px';
    tip.style.setProperty('--tip-arrow-x', Math.max(12, Math.min(bounds.width - 12, rect.left + rect.width / 2 - x)) + 'px');
    tip.style.setProperty('--tip-arrow-y', Math.max(10, Math.min(bounds.height - 10, rect.top + rect.height / 2 - y)) + 'px');
  }
  function reposition() { cancelAnimationFrame(frame); frame = requestAnimationFrame(place); }
  function show(button) {
    if (!button?.isConnected || button.disabled || suppressed === button || !label(button)) return;
    if (owner !== button) unlink(owner);
    owner = button; tip.textContent = label(button); tip.hidden = false;
    const ids = new Set((button.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean));
    ids.add(tip.id); button.setAttribute('aria-describedby', [...ids].join(' ')); place();
  }
  function schedule(button, delay = 280) {
    clearTimeout(showTimer); clearTimeout(hideTimer);
    if (owner === button && !tip.hidden) { place(); return; }
    if (owner !== button) hide();
    showTimer = setTimeout(() => {
      if (hovered === button || keyboardTarget() === button || touch?.button === button) show(button);
    }, delay);
  }
  function leave() {
    clearTimeout(showTimer); clearTimeout(hideTimer);
    if (overTip || touchVisible) return;
    const focused = keyboardTarget();
    if (focused && focused !== suppressed) { schedule(focused, 0); return; }
    hideTimer = setTimeout(() => { if (!overTip && !hovered && !keyboardTarget() && !touchVisible) hide(); }, 180);
  }
  configure();
  new MutationObserver(() => {
    configure();
    if (owner) { if (!label(owner)) hide(); else { tip.textContent = label(owner); reposition(); } }
  }).observe(rail, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-label', 'data-tooltip', 'title', 'disabled'] });
  rail.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch') return;
    const button = buttonAt(event.target);
    if (!button || button.contains(event.relatedTarget)) return;
    touchMode = false; hovered = button; suppressed = null; schedule(button);
  });
  rail.addEventListener('pointerout', (event) => {
    if (event.pointerType === 'touch') return;
    const button = buttonAt(event.target);
    if (!button || button.contains(event.relatedTarget)) return;
    if (hovered === button) hovered = null;
    if (suppressed === button) suppressed = null;
    if (tip.contains(event.relatedTarget)) { overTip = true; clearTimeout(hideTimer); return; }
    leave();
  });
  tip.addEventListener('pointerenter', () => { overTip = true; clearTimeout(hideTimer); });
  tip.addEventListener('pointerleave', (event) => {
    overTip = false;
    if (owner?.contains(event.relatedTarget)) return;
    leave();
  });
  rail.addEventListener('focusin', (event) => {
    const button = buttonAt(event.target);
    if (button && !touchMode && button.matches(':focus-visible') && suppressed !== button) schedule(button, 0);
  });
  rail.addEventListener('focusout', (event) => {
    const button = buttonAt(event.target);
    if (suppressed === button) suppressed = null;
    leave();
  });
  document.addEventListener('keydown', (event) => {
    touchMode = false;
    if (event.key !== 'Escape') return;
    const visible = !tip.hidden, target = owner || hovered || keyboardTarget();
    cancelTouch(); hide(); suppressed = target;
    if (visible) { event.preventDefault(); event.stopPropagation(); }
  }, true);
  rail.addEventListener('pointerdown', (event) => {
    const button = buttonAt(event.target);
    if (!button) return;
    cancelTouch(); hide(); blockClick = null;
    touchMode = event.pointerType === 'touch'; suppressed = touchMode ? null : button;
    if (!touchMode || !event.isPrimary) return;
    touch = { button, id: event.pointerId, x: event.clientX, y: event.clientY, shown: false };
    touchTimer = setTimeout(() => {
      if (!touch || touch.button !== button) return;
      show(button); touch.shown = !tip.hidden; touchVisible = touch.shown;
    }, 550);
  });
  rail.addEventListener('pointermove', (event) => {
    if (touch?.id === event.pointerId && Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > 10) { cancelTouch(); hide(); }
  });
  document.addEventListener('pointerup', (event) => {
    if (!touch || touch.id !== event.pointerId) return;
    if (touch.shown) {
      blockClick = { button: touch.button, until: performance.now() + 900 };
      touchDismissTimer = setTimeout(hide, 2400);
    }
    cancelTouch();
  });
  document.addEventListener('pointercancel', () => { cancelTouch(); hide(); });
  rail.addEventListener('click', (event) => {
    const button = buttonAt(event.target);
    if (blockClick?.button === button && performance.now() < blockClick.until && event.detail !== 0) {
      blockClick = null; event.preventDefault(); event.stopImmediatePropagation(); return;
    }
    hide(); suppressed = button;
  }, true);
  rail.addEventListener('contextmenu', (event) => { if (touchMode && (touch || touchVisible)) event.preventDefault(); });
  document.addEventListener('pointerdown', (event) => {
    if (!rail.contains(event.target) && !tip.contains(event.target)) { cancelTouch(); hide(); suppressed = null; }
  }, true);
  new ResizeObserver(reposition).observe(rail);
  rail.addEventListener('scroll', reposition, { passive: true });
  window.addEventListener('scroll', reposition, { passive: true, capture: true });
  window.addEventListener('resize', () => { cancelTouch(); reposition(); });
  window.visualViewport?.addEventListener('resize', reposition);
  window.visualViewport?.addEventListener('scroll', reposition);
  for (const event of ['blur', 'pagehide']) window.addEventListener(event, () => { cancelTouch(); hide(); hovered = null; suppressed = null; });
}
