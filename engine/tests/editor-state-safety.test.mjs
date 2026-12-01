import './support/editor-imports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const empty = () => ({ settings: {}, color: {}, customization: {}, home: { enabled: false, layout: null }, hooks: {}, menus: { header: {}, footer: {} }, store: {} });
async function editor(t) {
  const dom = new JSDOM('<button id="btn-save"></button><button id="btn-undo"></button><button id="btn-redo"></button><span id="status-saved"></span><span id="status-message"></span><div id="toast"></div>', { url: 'http://localhost' });
  const original = Object.fromEntries(['fetch', 'document', 'sessionStorage'].map((k) => [k, globalThis[k]]));
  globalThis.document = dom.window.document; globalThis.sessionStorage = dom.window.sessionStorage;
  const core = await import('../editor/js/core.js');
  Object.assign(core.ED, { storeId: '111', draftId: 'editor_safety_draft_123456', state: empty(), saved: empty(), savedRevision: 0,
    revision: 0, history: [], future: [], conflict: null, error: null, storeBlocks: {}, lang: 'ar' });
  core.ED.savedJson = JSON.stringify(core.ED.saved); core.ED.lastSentJson = core.ED.savedJson;
  t.after(async () => {
    // Drain timers before restoring globals; cleanup never calls a real network.
    globalThis.fetch = async () => Response.json({ ok: true });
    await core.flush(); clearTimeout(core.toast.t);
    Object.assign(globalThis, original); dom.window.close();
  });
  return core;
}

test('automatic preview drains edits whose debounce fires during a slow request, without flush', async (t) => {
  const core = await editor(t), entered = deferred(), gate = deferred(), sent = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body); sent.push(body);
    if (sent.length === 1) { entered.resolve(); await gate.promise; }
    return Response.json({ ok: true });
  };
  core.commit((s) => { s.settings.marker = 'first'; }); const pushing = core.push(); await entered.promise;
  core.commit((s) => { s.settings.marker = 'last'; }); await sleep(210);
  gate.resolve(); await pushing;
  assert.equal(sent.length, 2); assert.equal(sent[1].state.settings.marker, 'last');
  assert.equal(sent[1].baseRevision, 0); assert.equal(core.ED.lastSentJson, JSON.stringify(core.ED.state));
});

test('preview errors stop draining, remain recoverable, and a later explicit retry succeeds', async (t) => {
  const core = await editor(t); let count = 0;
  globalThis.fetch = async () => { count++; return Response.json({ error: 'offline' }, { status: 503 }); };
  core.commit((s) => { s.settings.marker = 'keep'; }); await core.push();
  assert.equal(count, 1); assert.equal(core.ED.error, 'offline');
  assert.equal(JSON.parse(sessionStorage.getItem('studio:recovery:111')).state.settings.marker, 'keep');
  globalThis.fetch = async () => Response.json({ ok: true }); await core.flush();
  assert.equal(core.ED.error, null); assert.equal(JSON.parse(core.ED.lastSentJson).settings.marker, 'keep');
});

test('discard preserves edits AND undo history made while waiting for its response', async (t) => {
  const core = await editor(t), entered = deferred(), gate = deferred();
  core.ED.state.settings.marker = 'old dirty';
  globalThis.fetch = async (url) => {
    if (url.endsWith('/discard')) { entered.resolve(); await gate.promise; return Response.json({ saved: empty(), revision: 0 }); }
    return Response.json({ ok: true });
  };
  const dropping = core.discard(); await entered.promise;
  core.commit((s) => { s.settings.marker = 'new typing'; }); const history = [...core.ED.history];
  gate.resolve(); await dropping; await core.flush();
  assert.equal(core.ED.state.settings.marker, 'new typing'); assert.deepEqual(core.ED.history, history);
  assert.equal(JSON.parse(core.ED.lastSentJson).settings.marker, 'new typing');
});

test('discard protects edits made while queued, and an idle discard adopts latest saved revision', async (t) => {
  const core = await editor(t), entered = deferred(), gate = deferred();
  let first = true;
  const latest = empty(); latest.settings.server = 'latest';
  globalThis.fetch = async (url) => {
    if (url.endsWith('/discard')) return Response.json({ saved: latest, revision: 2 });
    if (first) { first = false; entered.resolve(); await gate.promise; }
    return Response.json({ ok: true });
  };
  core.commit((s) => { s.settings.marker = 'before'; }); const pushing = core.push(); await entered.promise;
  const dropping = core.discard();
  core.commit((s) => { s.settings.marker = 'after click while queued'; }); gate.resolve();
  await Promise.all([pushing, dropping]); await core.flush();
  assert.equal(core.ED.state.settings.marker, 'after click while queued');
  assert.equal(core.ED.savedRevision, 0, 'new edits must not be silently rebased onto external revision 2');
  await core.discard(); await core.flush();
  assert.deepEqual(core.ED.state, latest); assert.equal(core.ED.savedRevision, 2); assert.equal(core.ED.history.length, 0);
});

test('external saved events never rebase dirty edits or roll back a newer clean revision', async (t) => {
  const core = await editor(t), latest = empty(); latest.settings.external = true;
  core.ED.state.settings.local = true;
  assert.equal(core.adoptExternalSaved({ store_id: '111', revision: 1, saved: latest }), false);
  assert.equal(core.ED.savedRevision, 0); assert.equal(core.ED.saved.settings.external, undefined);
  assert.equal(core.ED.state.settings.local, true); assert.equal(core.ED.conflict.revision, 1);
  core.ED.state = structuredClone(core.ED.saved);
  assert.equal(core.adoptExternalSaved({ store_id: '111', revision: 3, saved: latest }), true);
  assert.equal(core.adoptExternalSaved({ store_id: '111', revision: 2, saved: empty() }), false);
  assert.equal(core.adoptExternalSaved({ store_id: '222', revision: 99, saved: empty() }), false);
  assert.equal(core.ED.savedRevision, 3); assert.equal(core.ED.state.settings.external, true);
});

test('late blocks success/failure cannot contaminate A -> B -> A, even with identical scope and language', async (t) => {
  const core = await editor(t), home = await import('../editor/js/home.js');
  const render = core.renderers.home; delete core.renderers.home;
  t.after(() => { if (render) core.renderers.home = render; home.invalidateStoreBlocks(); });
  const calls = [];
  globalThis.fetch = async (url, init) => { const gate = deferred(); calls.push({ gate, headers: init.headers }); return gate.promise; };
  const target = { kind: 'home' };
  home.invalidateStoreBlocks(); home.effective(target); // Old A
  core.ED.storeId = '222'; home.invalidateStoreBlocks(); home.effective(target); // B
  core.ED.storeId = '111'; home.invalidateStoreBlocks(); home.effective(target); // New A
  assert.equal(calls.length, 3, 'old loading request must not suppress new-store/new-generation request');
  assert.equal(calls[0].headers['x-studio-store'], '111'); assert.equal(calls[1].headers['x-studio-store'], '222');
  calls[0].gate.resolve(Response.json({ store_id: '111', blocks: [{ path: 'home.fixed-banner', title: 'OLD_A' }] }));
  calls[1].gate.reject(new Error('late B error')); await sleep(0);
  assert.equal(home.effective(target).source, 'loading'); assert.equal(core.ED.error, null);
  calls[2].gate.resolve(Response.json({ store_id: '111', blocks: [{ path: 'home.fixed-banner', title: 'NEW_A' }] })); await sleep(0);
  assert.equal(home.effective(target).blocks[0].fields.title, 'NEW_A');
});

test('blocks language changes cannot repaint the active language from a late request', async (t) => {
  const core = await editor(t), home = await import('../editor/js/home.js');
  const render = core.renderers.home; delete core.renderers.home;
  t.after(() => { if (render) core.renderers.home = render; home.invalidateStoreBlocks(); });
  const calls = []; globalThis.fetch = async () => { const gate = deferred(); calls.push(gate); return gate.promise; };
  const target = { kind: 'home' }; home.invalidateStoreBlocks(); home.effective(target);
  core.ED.lang = 'en'; home.effective(target);
  calls[0].resolve(Response.json({ store_id: '111', blocks: [{ path: 'home.fixed-banner', title: 'AR' }] })); await sleep(0);
  assert.equal(home.effective(target).source, 'loading');
  calls[1].resolve(Response.json({ store_id: '111', blocks: [{ path: 'home.fixed-banner', title: 'EN' }] })); await sleep(0);
  assert.equal(home.effective(target).blocks[0].fields.title, 'EN');
});

async function isolated(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-safety-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ['server', 'client']) fs.cpSync(new URL('../' + name, import.meta.url), path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  const load = (name) => import(pathToFileURL(path.join(root, name)).href);
  const config = await load('server/config.mjs'); config.saveStudioConfig({ store_id: '111', mode: 'mock' });
  const state = await load('server/theme-state.mjs');
  const { handleEditorApi } = await load('server/editor-api.mjs');
  const server = http.createServer((req, res) => handleEditorApi(req, res, new URL(req.url, 'http://localhost')));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (route, body) => fetch(origin + '/api-editor' + route, { method: body ? 'POST' : 'GET', headers: { 'x-studio-store': '111', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { config, state, request };
}

test('HTTP save requires a valid base and rejects stale tab without changing disk, draft or revision', async (t) => {
  const { state, request } = await isolated(t);
  const initial = await (await request('/state')).json();
  assert.equal((await request('/save', { state: empty() })).status, 428);
  assert.equal((await request('/save', { expectedRevision: '0', state: empty() })).status, 400);
  const a = empty(), b = empty(); a.settings.a = true; b.settings.b = true;
  state.updateDraft({ draftId: 'preserved_draft_12345678', revision: 1, baseRevision: 0, state: b, storeId: '111' });
  assert.equal((await request('/save', { expectedRevision: initial.revision, state: a })).status, 200);
  const disk = fs.readFileSync(state.stateFileForStore('111'), 'utf8');
  const conflict = await request('/save', { expectedRevision: initial.revision, draftId: 'preserved_draft_12345678', state: b });
  assert.equal(conflict.status, 409); assert.equal((await conflict.json()).code, 'STUDIO_SAVE_CONFLICT');
  assert.equal(fs.readFileSync(state.stateFileForStore('111'), 'utf8'), disk);
  assert.equal(state.draftInfo('preserved_draft_12345678', '111').baseRevision, 0);
  assert.equal(state.savedMeta('111').revision, 1); assert.equal(state.loadSaved('111').settings.a, true);
  const discarded = await (await request('/discard', { draftId: 'preserved_draft_12345678' })).json();
  assert.equal(discarded.revision, 1); assert.equal(discarded.saved.settings.a, true);
});

test('editor recovery and restored server drafts keep their old saved base after another tab saves', async (t) => {
  const core = await editor(t); let serverRevision = 0, lastSave;
  globalThis.fetch = async (url, init) => {
    if (url.startsWith('/api-editor/state')) return Response.json({ store_id: '111', saved: empty(), effective: empty(), revision: serverRevision, draft: serverRevision ? { revision: 1, baseRevision: 0 } : null });
    const body = JSON.parse(init.body);
    if (url.endsWith('/save')) { lastSave = body; return Response.json({ error: 'conflict', code: 'STUDIO_SAVE_CONFLICT' }, { status: 409 }); }
    return Response.json({ ok: true });
  };
  await core.restoreStoreSession('111'); core.commit((s) => { s.settings.local = true; }); await core.flush();
  serverRevision = 1; await core.restoreStoreSession('111');
  assert.equal(core.ED.state.settings.local, true); assert.equal(core.ED.savedRevision, 0);
  await core.save(); assert.equal(lastSave.expectedRevision, 0); assert.equal(core.ED.state.settings.local, true);
  assert.equal(JSON.parse(sessionStorage.getItem('studio:recovery:111')).savedRevision, 0);
  // Even without browser recovery, a server draft reports its original base.
  sessionStorage.clear(); await core.restoreStoreSession('111'); assert.equal(core.ED.savedRevision, 0);
});

test('store-blocks HTTP identity is pinned, includes store_id, and rejects switches during await', async (t) => {
  const { config, request } = await isolated(t);
  const native = globalThis.fetch, gate = deferred(), entered = deferred();
  let delayed = false;
  globalThis.fetch = async (input, init) => {
    if (String(input).includes('/store/v1/component/list')) {
      assert.equal(init.headers['x-studio-store'], '111');
      if (delayed) { entered.resolve(); await gate.promise; }
      return Response.json({ data: [{ path: 'home.fixed-banner', title: 'A' }] });
    }
    return native(input, init);
  };
  t.after(() => { globalThis.fetch = native; });
  const success = await (await request('/store-blocks?lang=ar')).json();
  assert.equal(success.store_id, '111'); assert.equal(success.blocks[0].title, 'A');
  delayed = true; const pending = request('/store-blocks?lang=ar'); await entered.promise;
  config.saveStudioConfig({ store_id: '222' }); gate.resolve();
  assert.equal((await pending).status, 409);
  assert.equal((await request('/store-blocks?lang=ar')).status, 409);
});

test('simultaneous HTTP saves from one base accept exactly one writer', async (t) => {
  const { request, state } = await isolated(t);
  const a = empty(), b = empty(); a.settings.writer = 'A'; b.settings.writer = 'B';
  const responses = await Promise.all([
    request('/save', { expectedRevision: 0, state: a }),
    request('/save', { expectedRevision: 0, state: b }),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.equal(state.savedMeta('111').revision, 1);
  assert.ok(['A', 'B'].includes(state.loadSaved('111').settings.writer));
});

test('legacy recovery without a provable base is preserved but cannot silently claim the newest revision', async (t) => {
  const core = await editor(t), draftId = 'legacy_recovery_1234567890', local = empty(); local.settings.legacy = true;
  sessionStorage.setItem('studio:draft:111', draftId);
  sessionStorage.setItem('studio:recovery:111', JSON.stringify({ store_id: '111', draftId, state: local }));
  globalThis.fetch = async (url, init) => url.startsWith('/api-editor/state')
    ? Response.json({ store_id: '111', saved: empty(), effective: empty(), revision: 12, draft: null })
    : Response.json({ ok: true });
  await core.restoreStoreSession('111'); await core.flush();
  assert.equal(core.ED.savedRevision, null); assert.equal(core.ED.state.settings.legacy, true);
  assert.equal(JSON.parse(sessionStorage.getItem('studio:recovery:111')).savedRevision, null);
});


function savedReconciler(core) {
  const source = fs.readFileSync(new URL('../editor/js/chrome.js', import.meta.url), 'utf8');
  const fn = source.slice(source.indexOf('export async function reconcileSavedSettings'), source.indexOf('export function connectEvents'));
  const posts = [], renders = [];
  const context = vm.createContext({ ED: core.ED, api: core.api, isDirty: core.isDirty,
    adoptExternalSaved: core.adoptExternalSaved, toast: core.toast,
    rememberStoreSession: core.rememberStoreSession, updateStatus: core.updateStatus,
    postToFrame: (message) => posts.push(message), rerender: (...args) => renders.push(args) });
  vm.runInContext(fn.replace('export ', '') + ';this.reconcile = reconcileSavedSettings;', context);
  return { reconcile: context.reconcile, posts, renders };
}

test('reconnection hello adopts a newer saved revision in a clean editor and refreshes its frame in-place', async (t) => {
  const core = await editor(t), sync = savedReconciler(core), latest = empty(); latest.settings.marker = 'new';
  globalThis.fetch = async () => Response.json({ store_id: '111', revision: 3, saved: latest });
  assert.equal(await sync.reconcile({ store_id: '111', revision: 3 }), true);
  assert.equal(core.ED.state.settings.marker, 'new'); assert.equal(core.ED.savedRevision, 3);
  assert.equal(sync.posts.length, 1); assert.equal(sync.posts[0].kind, 'refresh');
  assert.equal(sync.renders.length, 1);
});

test('reconnection hello records a conflict but never rebases or replaces a dirty editor draft', async (t) => {
  const core = await editor(t), sync = savedReconciler(core), latest = empty(); latest.settings.marker = 'external';
  core.ED.state.settings.marker = 'local unsaved';
  globalThis.fetch = async () => Response.json({ store_id: '111', revision: 3, saved: latest });
  assert.equal(await sync.reconcile({ store_id: '111', revision: 3 }), false);
  assert.equal(core.ED.state.settings.marker, 'local unsaved'); assert.equal(core.ED.savedRevision, 0);
  assert.equal(core.ED.conflict.revision, 3); assert.equal(sync.posts.length, 0);
});

test('reconciliation ignores old/malformed/other-store metadata, failures and delayed old-store responses', async (t) => {
  const core = await editor(t), sync = savedReconciler(core); let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('offline'); };
  for (const meta of [null, {}, { store_id: '222', revision: 99 }, { store_id: '111', revision: 0 }, { store_id: '111', revision: '1' }])
    assert.equal(await sync.reconcile(meta), false);
  assert.equal(calls, 0);
  assert.equal(await sync.reconcile({ store_id: '111', revision: 1 }), false);
  const entered = deferred(), gate = deferred();
  globalThis.fetch = async () => { entered.resolve(); await gate.promise; return Response.json({ store_id: '111', revision: 5, saved: empty() }); };
  const waiting = sync.reconcile({ store_id: '111', revision: 5 }); await entered.promise;
  core.ED.storeId = '222'; gate.resolve();
  assert.equal(await waiting, false); assert.equal(core.ED.savedRevision, 0); assert.equal(sync.posts.length, 0);
});
