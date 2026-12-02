import './support/editor-imports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const empty = () => ({ settings: {}, color: {}, customization: {}, home: { enabled: false, layout: null }, hooks: {}, menus: { header: {}, footer: {} }, store: {} });
async function editor(t) {
  const dom = new JSDOM('<iframe id="preview-frame"></iframe><button id="btn-save"></button><button id="btn-undo"></button><button id="btn-redo"></button><span id="status-saved"></span><span id="status-message"></span><div id="toast"></div>', { url: 'http://localhost' });
  const old = Object.fromEntries(['fetch', 'document', 'sessionStorage', 'location'].map(k => [k, globalThis[k]]));
  Object.assign(globalThis, { document: dom.window.document, sessionStorage: dom.window.sessionStorage, location: dom.window.location });
  const core = await import('../editor/js/core.js');
  Object.assign(core.ED, { storeId: '111', draftId: 'bridge_draft_12345678', state: empty(), saved: empty(), savedRevision: 0, revision: 0, history: [], future: [], conflict: null, error: null, previewError: null });
  core.ED.savedJson = core.ED.lastSentJson = JSON.stringify(core.ED.saved);
  const messages = [];
  document.querySelector('iframe').contentWindow.postMessage = (data, origin) => messages.push({ data, origin });
  t.after(async () => {
    globalThis.fetch = async () => Response.json({ ok: true });
    await core.flush(); clearTimeout(core.toast.t);
    Object.assign(globalThis, old); dom.window.close();
  });
  return { ...core, messages };
}
function expectedMessage() { return { data: { type: 'studio:editor', message: { kind: 'refresh', store_id: '111', draftId: 'bridge_draft_12345678' } }, origin: 'http://localhost' }; }

test('accepted draft requests a scoped iframe refresh only AFTER the server acknowledges it', async t => {
  const c = await editor(t), entered = deferred(), gate = deferred();
  globalThis.fetch = async () => { entered.resolve(); await gate.promise; return Response.json({ ok: true }); };
  c.commit(s => { s.settings.marker = 'new'; }); const push = c.push(); await entered.promise;
  assert.equal(c.messages.length, 0);
  gate.resolve(); await push;
  assert.deepEqual(c.messages, [expectedMessage()]);
});

test('rejected draft does not notify the iframe; retry notifies only the accepted state', async t => {
  const c = await editor(t);
  globalThis.fetch = async () => Response.json({ error: 'unavailable' }, { status: 503 });
  c.commit(s => { s.settings.marker = 'new'; }); await c.push();
  assert.equal(c.messages.length, 0); assert.equal(c.ED.error, 'unavailable');
  globalThis.fetch = async () => Response.json({ ok: true }); await c.flush();
  assert.deepEqual(c.messages, [expectedMessage()]);
});

test('save and discard each notify after acknowledgement, including an idle discard with no subsequent push', async t => {
  const c = await editor(t), entered = deferred(), gate = deferred();
  c.commit(s => { s.settings.marker = 'saved'; });
  globalThis.fetch = async (url, init) => { entered.resolve(); await gate.promise; return Response.json({ saved: JSON.parse(init.body).state, revision: 1 }); };
  const save = c.save(); await entered.promise; assert.equal(c.messages.length, 0); gate.resolve(); await save;
  assert.deepEqual(c.messages, [expectedMessage()]);
  const discardEntered = deferred(), discardGate = deferred();
  globalThis.fetch = async () => { discardEntered.resolve(); await discardGate.promise; return Response.json({ saved: empty(), revision: 2 }); };
  const discard = c.discard(); await discardEntered.promise; assert.equal(c.messages.length, 1);
  discardGate.resolve(); await discard; await c.flush();
  assert.deepEqual(c.messages, [expectedMessage(), expectedMessage()]);
  assert.deepEqual(c.ED.state, empty());
});

test('rejected save and discard never notify the iframe or advance the saved base', async t => {
  const c = await editor(t);
  c.commit(s => { s.settings.marker = 'keep'; });
  globalThis.fetch = async () => Response.json({ error: 'rejected' }, { status: 409 });
  await c.save(); await c.discard();
  assert.equal(c.messages.length, 0); assert.equal(c.ED.savedRevision, 0);
  assert.equal(c.ED.state.settings.marker, 'keep');
});

test('a delayed acknowledgement is never retagged for a newly selected store or draft', async t => {
  const c = await editor(t), entered = deferred(), gate = deferred();
  globalThis.fetch = async () => { entered.resolve(); await gate.promise; return Response.json({ ok: true }); };
  c.commit(s => { s.settings.marker = 'old-store'; }); const push = c.push(); await entered.promise;
  c.ED.storeId = '222'; c.ED.draftId = 'other_draft_12345678'; gate.resolve(); await push;
  assert.equal(c.messages.length, 0);
});

const chrome = fs.readFileSync(new URL('../editor/js/chrome.js', import.meta.url), 'utf8');
function chromeHarness() {
  const listeners = {}, messages = [], toasts = [], preferences = [], locations = [];
  const contentWindow = {}, nodes = { '#status-message': { textContent: '' }, '#frame-loading': { hidden: false } };
  const ED = { storeId: '111', draftId: 'draft-own', previewError: null, error: null };
  let statusUpdates = 0;
  const ctx = vm.createContext({ ED, MSG: 'studio:editor', applyingApiConfig: false,
    window: { addEventListener: (name, fn) => { listeners[name] = fn; } }, location: { origin: 'http://localhost' },
    frame: () => ({ contentWindow, addEventListener() {} }), $: id => nodes[id],
    postToFrame: m => messages.push(m), syncPreviewPreferences: () => preferences.push(true),
    onFrameLocation: (...args) => locations.push(args), updateStatus: () => { statusUpdates++; },
    toast: (...args) => toasts.push(args), paintDarkBtn() {},
  });
  vm.runInContext(chrome.slice(chrome.indexOf('function wireFrameMessages()'), chrome.indexOf('// ───────────────────────── سمة المحرر')) + '\nwireFrameMessages();', ctx);
  return { ED, messages, toasts, nodes, preferences, locations, get statusUpdates() { return statusUpdates; },
    emit(message, options = {}) { listeners.message({ origin: 'http://localhost', source: contentWindow, data: { type: 'studio:editor', message }, ...options }); },
  };
}

test('iframe ready reconciles acknowledged changes lost during loading; stale identity/source cannot trigger it', () => {
  const h = chromeHarness();
  h.emit({ kind: 'ready', store_id: '222', draftId: 'draft-own' });
  h.emit({ kind: 'ready', store_id: '111', draftId: 'draft-other' });
  h.emit({ kind: 'ready' }, { origin: 'https://other.invalid' });
  h.emit({ kind: 'ready' }, { source: {} });
  assert.equal(h.messages.length, 0);
  h.emit({ kind: 'ready', store_id: '111', draftId: 'draft-own', path: '/ar' });
  assert.equal(h.messages.length, 1);
  assert.equal(JSON.stringify(h.messages[0]), JSON.stringify({ kind: 'refresh', store_id: '111', draftId: 'draft-own' }));
  assert.equal(h.preferences.length, 1);
});

test('iframe refresh errors are visible and success clears only the rendering error, not a rejected write', () => {
  const h = chromeHarness();
  h.emit({ kind: 'refresh-error', store_id: '222' }); assert.equal(h.ED.previewError, null);
  h.emit({ kind: 'refresh-error', store_id: '111', draftId: 'draft-own', error: 'network' });
  assert.match(h.ED.previewError, /تعذر تحديث المعاينة/);
  assert.equal(h.toasts[0][1], 'error'); assert.equal(h.statusUpdates, 1);
  h.ED.error = 'write rejected';
  h.emit({ kind: 'refreshed', store_id: '111', draftId: 'draft-own', ms: 12 });
  assert.equal(h.ED.previewError, null); assert.equal(h.ED.error, 'write rejected');
  assert.match(h.nodes['#status-message'].textContent, /12ms/);
});

test('preview bridge rejects foreign store/draft/origin/source; scoped and legacy valid requests still work', () => {
  const source = fs.readFileSync(new URL('../client/studio-client.js', import.meta.url), 'utf8');
  let listener; const calls = [], parent = {};
  const ctx = vm.createContext({ window: { parent, addEventListener: (name, fn) => { listener = fn; } },
    ORIGIN: 'http://localhost', MSG: 'studio:editor', runtime: { storeId: '111' }, myDraft: () => 'own',
    scheduleRefresh: reason => calls.push(reason),
  });
  vm.runInContext(source.slice(source.indexOf("window.addEventListener('message'"), source.indexOf('function focusBlock')), ctx);
  function emit(message, options = {}) { listener({ origin: 'http://localhost', source: parent, data: { type: 'studio:editor', message }, ...options }); }
  emit({ kind: 'refresh', store_id: '222', draftId: 'own' }); emit({ kind: 'refresh', store_id: '111', draftId: 'other' });
  emit({ kind: 'refresh' }, { origin: 'https://other.invalid' }); emit({ kind: 'refresh' }, { source: {} });
  assert.deepEqual(calls, []);
  emit({ kind: 'refresh', store_id: '111', draftId: 'own' }); emit({ kind: 'refresh' });
  assert.deepEqual(calls, ['editor', 'editor']);
});
