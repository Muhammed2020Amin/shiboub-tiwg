import './support/editor-imports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

let serial = 0;
async function fixture(t, { width = 390, height = 844, storage = {} } = {}) {
  const html = fs.readFileSync(new URL('../editor/index.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html, { url: 'http://localhost/editor/' });
  const globals = ['window', 'document', 'localStorage', 'getComputedStyle'];
  const previous = Object.fromEntries(globals.map(k => [k, globalThis[k]]));
  Object.assign(globalThis, { window: dom.window, document: dom.window.document,
    localStorage: dom.window.localStorage, getComputedStyle: dom.window.getComputedStyle.bind(dom.window) });
  dom.window.innerWidth = width; dom.window.innerHeight = height;
  for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, String(value));
  const $ = selector => document.querySelector(selector);
  let available = 700;
  const rect = (w, h) => ({ x: 0, y: 0, width: w, height: h, top: 0, right: w, bottom: h, left: 0 });
  $('.editor-layout').getBoundingClientRect = () => rect(dom.window.innerWidth, available);
  $('#editor-tabs').getBoundingClientRect = () => rect(390, 52);
  $('#editor-sidebar').getBoundingClientRect = () => rect(
    parseFloat($('.editor-layout').style.getPropertyValue('--sidebar-w')) || 420,
    $('.editor-layout').classList.contains('is-sidebar-collapsed') ? 52 : parseFloat($('.editor-layout').style.getPropertyValue('--sidebar-h')) || 388);
  const handle = $('#sidebar-resizer'), captures = new Set();
  handle.setPointerCapture = id => captures.add(id);
  handle.hasPointerCapture = id => captures.has(id);
  handle.releasePointerCapture = id => captures.delete(id);
  const module = await import(`../editor/js/sidebar.js?fixture=${++serial}`);
  module.wireSidebar();
  t.after(() => { Object.assign(globalThis, previous); dom.window.close(); });
  return { ...module, $, handle, captures, storage: localStorage,
    pointer(type, { x = 100, y = 450, id = 1, button = 0, primary = true } = {}) {
      const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { clientX: x, clientY: y, pointerId: id, button, isPrimary: primary });
      handle.dispatchEvent(event);
    },
    key(key, shiftKey = false) { handle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })); },
    resize(w, h = height, area = 700) { dom.window.innerWidth = w; dom.window.innerHeight = h; available = area; dom.window.dispatchEvent(new dom.window.Event('resize')); },
  };
}

test('mobile sheet exposes an accessible horizontal separator with height bounds', async t => {
  const f = await fixture(t);
  assert.equal(f.handle.getAttribute('aria-orientation'), 'horizontal');
  assert.equal(f.handle.getAttribute('aria-hidden'), 'false');
  assert.equal(f.handle.tabIndex, 0);
  assert.equal(f.sidebar.height, 388);
  assert.deepEqual(f.sidebarHeightBounds(), { min: 52, max: 572 });
});

test('vertical pointer drag expands and shrinks mobile height without changing desktop preference', async t => {
  const f = await fixture(t, { storage: { 'ed-sidebar-width': 480 } });
  f.pointer('pointerdown'); f.pointer('pointermove', { y: 350 });
  assert.equal(f.sidebar.height, 488); assert.equal(f.captures.has(1), true);
  f.pointer('pointerup', { y: 350 });
  assert.equal(f.storage.getItem('ed-sidebar-height'), '488');
  assert.equal(f.storage.getItem('ed-sidebar-width'), '480');
  assert.equal(f.$('.sidebar-resize-shield'), null); assert.equal(f.captures.size, 0);
  f.pointer('pointerdown'); f.pointer('pointermove', { y: 520 }); f.pointer('pointerup');
  assert.equal(f.sidebar.height, 418);
});

test('drag down folds the mobile sheet, but its grip stays accessible and drag up reopens it', async t => {
  const f = await fixture(t);
  f.setSidebarHeight(350);
  f.pointer('pointerdown'); f.pointer('pointermove', { y: 900 }); f.pointer('pointerup');
  assert.equal(f.sidebar.collapsed, true); assert.equal(f.$('#sidebar-body').hidden, true);
  assert.equal(f.storage.getItem('ed-sidebar-height'), '350');
  assert.equal(f.handle.tabIndex, 0); assert.equal(f.handle.getAttribute('aria-valuenow'), '52');
  f.pointer('pointerdown'); f.pointer('pointermove', { y: 250 }); f.pointer('pointerup');
  assert.equal(f.sidebar.collapsed, false); assert.equal(f.sidebar.height, 252);
  assert.equal(f.$('#sidebar-body').hidden, false);
});

test('pointer cancellation restores mobile state, releases capture/shield and preserves reopen height', async t => {
  const f = await fixture(t);
  f.setSidebarHeight(350); f.setSidebarCollapsed(true);
  f.pointer('pointerdown'); f.pointer('pointermove', { y: 300 }); f.pointer('pointercancel');
  assert.equal(f.sidebar.collapsed, true); assert.equal(f.sidebar.height, 350);
  assert.equal(f.$('.is-resizing'), null); assert.equal(f.$('.sidebar-resize-shield'), null);
  assert.equal(f.captures.size, 0);
  f.setSidebarCollapsed(false); assert.equal(f.sidebar.height, 350);
});

test('mobile keyboard uses Up/Down/Home/End and leaves horizontal arrows untouched', async t => {
  const f = await fixture(t);
  f.key('Home'); assert.equal(f.sidebar.collapsed, true);
  f.key('ArrowUp'); assert.equal(f.sidebar.collapsed, false); assert.ok(f.sidebar.height >= 148);
  f.key('End'); assert.equal(f.sidebar.height, 572);
  f.key('ArrowDown', true); assert.equal(f.sidebar.height, 524);
  f.key('ArrowLeft'); assert.equal(f.sidebar.height, 524);
});

test('rotation/viewport clamps height without losing the preferred expanded height or desktop width', async t => {
  const f = await fixture(t, { storage: { 'ed-sidebar-height': 500, 'ed-sidebar-width': 490 } });
  f.resize(844, 390, 300); assert.equal(f.sidebar.height, 193);
  assert.equal(f.storage.getItem('ed-sidebar-height'), '500');
  f.resize(390, 844); assert.equal(f.sidebar.height, 500);
  f.resize(1440, 900); assert.equal(f.sidebar.width, 490);
  assert.equal(f.handle.getAttribute('aria-orientation'), 'vertical');
  f.resize(390, 844); assert.equal(f.sidebar.height, 500);
});

test('desktop retains horizontal width drag, keyboard and hidden folded resizer', async t => {
  const f = await fixture(t, { width: 1440 });
  f.pointer('pointerdown', { x: 500 }); f.pointer('pointermove', { x: 400, y: 100 }); f.pointer('pointerup');
  assert.equal(f.sidebar.width, 520); assert.equal(f.storage.getItem('ed-sidebar-width'), '520');
  f.key('ArrowRight'); assert.equal(f.sidebar.width, 504);
  f.setSidebarCollapsed(true); assert.equal(f.handle.tabIndex, -1);
  assert.equal(f.handle.getAttribute('aria-hidden'), 'true');
});

test('secondary pointers and right clicks do not start or replace an active sheet gesture', async t => {
  const f = await fixture(t);
  f.pointer('pointerdown', { button: 2 }); assert.equal(f.captures.size, 0);
  f.pointer('pointerdown'); f.pointer('pointerdown', { id: 2, primary: false });
  f.pointer('pointermove', { id: 2, y: 100 }); assert.equal(f.sidebar.height, 388);
  f.pointer('pointermove', { y: 350 }); assert.equal(f.sidebar.height, 488);
  f.pointer('pointerup'); assert.equal(f.captures.size, 0);
});


test('rotating across the breakpoint during a touch gesture cancels cleanly without persisting a wrong height', async t => {
  const f = await fixture(t, { storage: { 'ed-sidebar-height': 350 } });
  f.pointer('pointerdown'); f.pointer('pointermove', { y: 300 });
  f.resize(1440, 900);
  assert.equal(f.sidebar.collapsed, false); assert.equal(f.captures.size, 0);
  assert.equal(f.$('.sidebar-resize-shield'), null);
  assert.equal(f.storage.getItem('ed-sidebar-height'), '350');
  f.resize(390, 844); assert.equal(f.sidebar.height, 350);
});
