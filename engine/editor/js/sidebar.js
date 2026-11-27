// الشريط الجانبي — منقول من محرر shiboub-twig: صفحات فرعية داخل اللوحة (محرر العنصر/المكتبة/الكتالوج)،
// تغيير العرض بالسحب ولوحة المفاتيح، الطي، وتلميحات شريط الأيقونات (تلميح واحد مثبت على body).
import { $, $$ } from './core.js';

export const sidebar = { view: 'root', returnFocus: null, returnEntry: null, collapsed: false, width: 420, preferredWidth: 420 };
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
function sidebarBounds() {
  const max = window.innerWidth <= 860 ? 720 : Math.min(720, Math.max(300, window.innerWidth - 330));
  return { min: 300, max };
}
export function setSidebarWidth(value, persist = true) {
  const { min, max } = sidebarBounds();
  sidebar.width = Math.round(Math.min(max, Math.max(min, Number(value) || 420)));
  $('.editor-layout').style.setProperty('--sidebar-w', sidebar.width + 'px');
  const handle = $('#sidebar-resizer');
  handle.setAttribute('aria-valuemin', min); handle.setAttribute('aria-valuemax', max); handle.setAttribute('aria-valuenow', sidebar.width);
  handle.setAttribute('aria-valuetext', sidebar.width + ' بكسل');
  $('#sidebar-width-label').textContent = sidebar.width + 'px';
  if (persist) { sidebar.preferredWidth = sidebar.width; try { localStorage.setItem('ed-sidebar-width', String(sidebar.width)); } catch {} }
}
export function setSidebarCollapsed(collapsed) {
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
  const resizer = $('#sidebar-resizer');
  resizer.tabIndex = sidebar.collapsed ? -1 : 0;
  resizer.setAttribute('aria-hidden', String(sidebar.collapsed));
  try { localStorage.setItem('ed-sidebar-collapsed', String(sidebar.collapsed)); } catch {}
}

export function wireSidebar() {
  const panels = $('.editor-panels');
  for (const selector of Object.values(sidebarPages)) { const page = $(selector); page.classList.add('sidebar-page'); panels.appendChild(page); }
  $('#sidebar-toggle').onclick = () => { finish(); setSidebarCollapsed(!sidebar.collapsed); };
  try { sidebar.width = Number(localStorage.getItem('ed-sidebar-width')) || 420; sidebar.collapsed = localStorage.getItem('ed-sidebar-collapsed') === 'true'; } catch {}
  sidebar.preferredWidth = sidebar.width; setSidebarWidth(sidebar.width, false); setSidebarCollapsed(sidebar.collapsed);
  const handle = $('#sidebar-resizer');
  let drag = null;
  function finish() {
    if (!drag) return;
    const id = drag.id; drag = null;
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    $('.sidebar-resize-shield')?.remove();
    $('.editor-layout').classList.remove('is-resizing'); handle.classList.remove('is-dragging');
    setSidebarWidth(sidebar.width);
  }
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || sidebar.collapsed || window.innerWidth <= 860) return;
    event.preventDefault();
    drag = { id: event.pointerId, start: event.clientX, width: $('#editor-sidebar').getBoundingClientRect().width };
    handle.setPointerCapture(event.pointerId);
    // درع فوق الإطار: بدونه يبتلع الـiframe أحداث المؤشر أثناء السحب
    const shield = document.createElement('div'); shield.className = 'sidebar-resize-shield'; shield.setAttribute('aria-hidden', 'true'); document.body.appendChild(shield);
    $('.editor-layout').classList.add('is-resizing'); handle.classList.add('is-dragging');
  });
  handle.addEventListener('pointermove', (event) => { if (drag?.id === event.pointerId) setSidebarWidth(drag.width + drag.start - event.clientX, false); });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(name, finish);
  window.addEventListener('blur', finish);
  handle.addEventListener('dblclick', () => setSidebarWidth(420));
  handle.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 48 : 16;
    const bounds = sidebarBounds();
    const next = { ArrowLeft: sidebar.width + step, ArrowRight: sidebar.width - step, Home: bounds.min, End: bounds.max }[event.key];
    if (next !== undefined) { event.preventDefault(); setSidebarWidth(next); }
  });
  window.addEventListener('resize', () => { finish(); setSidebarWidth(sidebar.preferredWidth, false); });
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
