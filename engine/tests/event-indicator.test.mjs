import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const panels = fs.readFileSync(new URL('../editor/js/panels.js', import.meta.url), 'utf8');
const source = panels.slice(panels.indexOf('export function setHotState('), panels.indexOf('// ───────────────────────── الإحصاءات'))
  .replace('export function', 'function');

test('editor markup never declares live monitoring before protocol readiness', () => {
  const html = fs.readFileSync(new URL('../editor/index.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html), doc = dom.window.document;
  assert.equal(doc.querySelector('#hot-indicator').dataset.connection, 'connecting');
  assert.equal(doc.querySelector('#hot-indicator').classList.contains('is-off'), true);
  assert.match(doc.querySelector('#status-hot').textContent, /جارٍ الاتصال/);
  assert.doesNotMatch(doc.querySelector('#hot-status').textContent, /يعمل/);
  dom.window.close();
});
test('actual indicator distinguishes pending, SSE, finite polling and failed reads', () => {
  const dom = new JSDOM('<span id="hot-indicator"></span><span id="hot-status"></span><span id="status-hot"></span>');
  const doc = dom.window.document, ctx = vm.createContext({ $: selector => doc.querySelector(selector) });
  vm.runInContext(source + ';this.paint = setHotState', ctx);
  ctx.paint('connecting'); assert.match(doc.querySelector('#status-hot').textContent, /جارٍ الاتصال/);
  ctx.paint('live'); assert.equal(doc.querySelector('#hot-indicator').classList.contains('is-off'), false);
  assert.match(doc.querySelector('#status-hot').textContent, /بث حي/);
  ctx.paint('polling'); assert.match(doc.querySelector('#hot-status').textContent, /SSE غير متاح/);
  assert.equal(doc.querySelector('#hot-indicator').classList.contains('is-off'), true);
  ctx.paint('disconnected'); assert.match(doc.querySelector('#status-hot').textContent, /منقطع/);
  dom.window.close();
});

test('live account panel does not equate a hostname heuristic with successful authentication', () => {
  assert.doesNotMatch(panels, /loginOk|لا تعمل — افتح localhost|نافذة الدخول على هذا المضيف.*تعمل ✓/);
  assert.match(panels, /تتطلب قبول النطاق لدى سلة/);
  assert.match(panels, /جاهزية SDK ليست إثباتًا لنجاح الدخول/);
});
