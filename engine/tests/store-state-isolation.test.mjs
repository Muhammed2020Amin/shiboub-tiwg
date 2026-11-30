import './support/editor-imports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { installStudioTransport } from '../client/transport.js';

const engine = fileURLToPath(new URL('../', import.meta.url));
const draft = 'store_shared_draft_12345678';
async function isolated(t, { legacy = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-store-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['server', 'client']) fs.cpSync(path.join(engine, name), path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  fs.mkdirSync(path.join(dir, 'data'));
  const load = (name, suffix = '') => import(pathToFileURL(path.join(dir, name)).href + suffix);
  const config = await load('server/config.mjs');
  config.saveStudioConfig({ mode: 'mock', store_id: '111' });
  if (legacy) fs.writeFileSync(path.join(dir, 'data/theme-state.json'), JSON.stringify({ version: 1, revision: 42,
    state: { settings: { old: true }, color: { primary: '#123456' }, home: { enabled: true, layout: [] },
      hooks: { 'product.single.before_product_info': { entities: { 'product_id:101': [] } } },
      menus: { header: { ar: [{ title: 'Legacy menu', url: '/x/p101' }] } }, store: { name: 'Legacy owner' } } }));
  const state = await load('server/theme-state.mjs');
  return { dir, config, state, load };
}

test('legacy migration belongs only to startup store; original snapshot, revision and all overrides survive', async (t) => {
  const { config, state, load } = await isolated(t);
  const original = fs.readFileSync(state.STATE_FILE, 'utf8');
  const before = structuredClone(state.loadSaved());
  assert.equal(fs.existsSync(state.MIGRATION_FILE), false, 'read-only access must not write migration files');
  assert.deepEqual(state.initializeStoreState(), { owner_store_id: '111' });
  assert.equal(state.savedMeta().revision, 42);
  assert.deepEqual(JSON.parse(fs.readFileSync(state.stateFileForStore())).state, before);
  config.saveStudioConfig({ store_id: '222' });
  assert.deepEqual(state.loadSaved(), state.EMPTY_STATE);
  assert.equal(state.savedMeta().revision, 0);
  state.saveState({ store: { name: 'Second store' }, color: { primary: '#abcdef' } });
  config.saveStudioConfig({ store_id: '111' });
  assert.deepEqual(state.loadSaved(), before);
  assert.equal(fs.readFileSync(state.STATE_FILE, 'utf8'), original);
  const restarted = await load('server/theme-state.mjs', '?restart');
  restarted.initializeStoreState();
  assert.deepEqual(restarted.loadSaved('111'), before);
  assert.equal(restarted.loadSaved('222').store.name, 'Second store');
  assert.equal(restarted.savedMeta('111').revision, 42);
  assert.equal(restarted.savedMeta('222').revision, 1);
});

test('interrupted migration retains an atomic owner claim and snapshot; restart on another store cannot inherit it', async (t) => {
  const { config, state, load } = await isolated(t);
  const original = fs.readFileSync(state.STATE_FILE, 'utf8'), rename = fs.renameSync;
  fs.renameSync = (src, dest) => { if (dest.includes('/stores/')) throw new Error('simulated disk-full'); return rename(src, dest); };
  try { assert.throws(() => state.initializeStoreState(), /disk-full/); }
  finally { fs.renameSync = rename; }
  assert.equal(JSON.parse(fs.readFileSync(state.MIGRATION_FILE)).owner_store_id, '111');
  assert.equal(fs.existsSync(state.stateFileForStore('111')), false);
  config.saveStudioConfig({ store_id: '222' });
  const restarted = await load('server/theme-state.mjs', '?interrupted-restart');
  restarted.initializeStoreState();
  assert.deepEqual(restarted.loadSaved('222'), state.EMPTY_STATE);
  assert.equal(restarted.loadSaved('111').store.name, 'Legacy owner');
  assert.equal(fs.readFileSync(state.STATE_FILE, 'utf8'), original);
});

test('split legacy files are preserved and migrate once, not into every newly selected store', async (t) => {
  const { config, state } = await isolated(t, { legacy: false });
  fs.writeFileSync(state.SETTINGS_FILE, JSON.stringify({ settings: { split: true }, revision: 9 }));
  fs.writeFileSync(state.LAYOUT_FILE, JSON.stringify({ enabled: true, layout: [] }));
  fs.writeFileSync(state.STORE_FILE, JSON.stringify({ store: { name: 'Split owner' } }));
  state.initializeStoreState();
  assert.equal(state.loadSaved().settings.split, true);
  assert.equal(state.savedMeta().revision, 9);
  config.saveStudioConfig({ store_id: '222' });
  assert.deepEqual(state.loadSaved(), state.EMPTY_STATE);
  assert.equal(JSON.parse(fs.readFileSync(state.SETTINGS_FILE)).settings.split, true);
});

test('atomic save failure changes neither scoped disk nor memory/revision, and does not affect another store', async (t) => {
  const { state } = await isolated(t);
  state.initializeStoreState();
  state.saveState({ settings: { second: true } }, { storeId: '222' });
  const file = state.stateFileForStore('111'), before = fs.readFileSync(file, 'utf8'), memory = structuredClone(state.loadSaved('111'));
  const rename = fs.renameSync;
  fs.renameSync = () => { throw new Error('simulated rename failure'); };
  try { assert.throws(() => state.saveState({ settings: { bad: true } }, { storeId: '111' }), /rename failure/); }
  finally { fs.renameSync = rename; }
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(state.loadSaved('111'), memory);
  assert.equal(state.savedMeta('111').revision, 42);
  assert.equal(state.loadSaved('222').settings.second, true);
});

test('corrupt scoped files or migration record never silently fall back to legacy data', async (t) => {
  const { state, load } = await isolated(t);
  state.initializeStoreState();
  fs.writeFileSync(state.stateFileForStore('111'), '{broken');
  const fresh = await load('server/theme-state.mjs', '?corrupt-scoped');
  assert.throws(() => fresh.loadSaved('111'), SyntaxError);
  fs.writeFileSync(state.MIGRATION_FILE, '{broken');
  const newer = await load('server/theme-state.mjs', '?corrupt-claim');
  assert.throws(() => newer.initializeStoreState(), SyntaxError);
});

test('draft read/update/discard/save and revision checks are isolated even for the same session ID', async (t) => {
  const { config, state } = await isolated(t);
  const events = []; state.themeEvents.on('change', (event) => events.push(event));
  state.updateDraft({ draftId: draft, revision: 8, state: { store: { name: 'Draft A' } }, storeId: '111' });
  config.saveStudioConfig({ store_id: '222' });
  assert.equal(state.draftInfo(draft), null);
  assert.equal(state.effectiveState(draft).store.name, undefined);
  assert.equal(state.discardDraft(draft).discarded, false);
  state.updateDraft({ draftId: draft, revision: 1, state: { store: { name: 'Draft B' } } });
  assert.equal(state.effectiveState(draft, '111').store.name, 'Draft A');
  assert.equal(state.effectiveState(draft, '222').store.name, 'Draft B');
  assert.equal(state.updateDraft({ draftId: draft, revision: 0, state: {}, storeId: '111' }).stale, true);
  state.saveState({ store: { name: 'Saved B' } }, { draftId: draft });
  assert.equal(state.draftInfo(draft, '222'), null);
  assert.equal(state.draftInfo(draft, '111').revision, 8);
  state.resetState({ store: true });
  assert.deepEqual(state.loadSaved('222'), state.EMPTY_STATE);
  assert.equal(state.loadSaved('111').store.name, 'Legacy owner');
  assert.ok(events.every((event) => ['111', '222'].includes(event.store_id)));
  assert.throws(() => state.loadSaved('../bad'), { statusCode: 400 });
});

test('request-scoped defaults and overlays never consult a newly selected store after an await', async (t) => {
  const { config, state, load } = await isolated(t);
  state.saveState({ settings: { marker: 'B' }, store: { name: 'B' } }, { storeId: '222' });
  state.updateDraft({ draftId: draft, revision: 1, state: { settings: { marker: 'Draft A' } }, storeId: '111' });
  const overlays = await load('server/store-api/theme-overlay.mjs');
  const ssr = await load('server/ssr-runtime.mjs');
  const tokenA = ssr.devRefreshToken(draft, { mode: 'mock', storeId: '111' });
  config.saveStudioConfig({ store_id: '222' });
  await state.requestContext.run({ storeId: '111' }, async () => {
    await Promise.resolve();
    assert.equal(state.loadSaved().store.name, 'Legacy owner');
    assert.equal(state.effectiveState(draft).settings.marker, 'Draft A');
  });
  const result = overlays.themeSettingsOverlay({ storeId: '111', apiPath: '/store/settings', req: { headers: { 'x-studio-draft': draft } } }, 200,
    { data: { theme: { settings: {} }, store: { name: 'API original' } } });
  assert.equal(result.data.theme.settings.marker, 'Draft A');
  assert.notEqual(ssr.devRefreshToken(draft, { mode: 'mock', storeId: '222' }), tokenA);
});

test('real editor HTTP endpoints reject missing/stale context, body-in-flight switches, and implicit cross-store imports', async (t) => {
  const { config, state, load } = await isolated(t);
  const { handleEditorApi } = await load('server/editor-api.mjs');
  const { handleStoreApi } = await load('server/store-api/index.mjs');
  const server = http.createServer((req, res) => req.url.startsWith('/store/')
    ? handleStoreApi(req, res, new URL(req.url, 'http://localhost'))
    : handleEditorApi(req, res, new URL(req.url, 'http://localhost')));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (route, body, id) => fetch(origin + '/api-editor' + route, { method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(id ? { 'x-studio-store': id } : {}) }, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await request('/save', { state: {} })).status, 428);
  assert.equal((await request('/save', { state: {} }, '222')).status, 409);
  assert.equal((await request('/preview-state', { draftId: draft, revision: 1, state: { color: { primary: '#112233' } } }, '111')).status, 200);
  assert.equal((await (await request('/state?draft=' + draft, null, '111')).json()).effective.color.primary, '#112233');
  assert.equal((await request('/import', { store_id: '222', state: { settings: { copy: true } } }, '111')).status, 409);
  assert.equal((await request('/import', { store_id: '222', allow_copy: true, state: { settings: { copy: true } } }, '111')).status, 200);
  const exported = await (await request('/export', null, '111')).json();
  assert.equal(exported.store_id, '111');
  assert.equal(exported.version, 2);
  const arrived = once(server, 'request');
  let resolveResponse;
  const response = new Promise((resolve) => { resolveResponse = resolve; });
  const slow = http.request(origin + '/api-editor/save', { method: 'POST', headers: { 'content-type': 'application/json', 'x-studio-store': '111' } }, (res) => {
    res.resume(); res.on('end', () => resolveResponse(res.statusCode));
  });
  slow.write('{"state":'); await arrived; await new Promise((resolve) => setImmediate(resolve));
  config.saveStudioConfig({ store_id: '222' });
  slow.end('{"store":{"name":"must not arrive"}}}');
  assert.equal(await response, 409);
  assert.deepEqual(state.loadSaved('222'), state.EMPTY_STATE);
  assert.equal((await request('/discard', { draftId: draft }, '111')).status, 409);
  assert.equal((await fetch(origin + '/store/v1/products', { headers: { 'x-studio-store': '111' } })).status, 409);
  assert.deepEqual(state.loadSaved('222'), state.EMPTY_STATE);
});

test('browser transport attaches pinned context only to local Store API, not external links/services', async () => {
  const calls = [], target = { fetch: async (request) => { calls.push(request); return Response.json({}); } };
  const restore = installStudioTransport({ target, origin: 'http://studio.test', getMode: () => 'live', getDraft: () => draft, getStoreId: () => '111' });
  try {
    await target.fetch('https://api.salla.dev/store/v1/products');
    await target.fetch('https://other.example/store/v1/products');
    assert.equal(calls[0].headers.get('x-studio-store'), '111');
    assert.equal(calls[0].headers.get('x-studio-draft'), draft);
    assert.equal(calls[1].headers.has('x-studio-store'), false);
  } finally { restore(); }
});

test('actual editor core restores per-store drafts/recovery, resets undo, and cannot save from a stale tab', async (t) => {
  const { JSDOM } = await import('jsdom');
  const { config, state, load } = await isolated(t);
  const { handleEditorApi } = await load('server/editor-api.mjs');
  const server = http.createServer((req, res) => handleEditorApi(req, res, new URL(req.url, 'http://localhost')));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const dom = new JSDOM('<button id="btn-save"></button><button id="btn-undo"></button><button id="btn-redo"></button><span id="status-saved"></span><span id="status-message"></span><div id="toast"></div>', { url: origin });
  const original = { fetch: globalThis.fetch, document: globalThis.document, sessionStorage: globalThis.sessionStorage };
  globalThis.document = dom.window.document; globalThis.sessionStorage = dom.window.sessionStorage;
  globalThis.fetch = (url, init) => original.fetch(origin + url, init);
  const core = await import('../editor/js/core.js?store-isolation-core');
  t.after(async () => {
    try { await core.flush(); } catch {}
    clearTimeout(core.toast.t);
    Object.assign(globalThis, original);
    dom.window.close(); server.closeAllConnections(); await new Promise((r) => server.close(r));
  });
  sessionStorage.setItem('studio:draft', 'legacy_draft_12345678');
  await core.restoreStoreSession('111');
  const idA = core.ED.draftId;
  assert.equal(idA, 'legacy_draft_12345678');
  assert.equal(sessionStorage.getItem('studio:draft'), null);
  core.commit((s) => { s.settings.marker = 'unsaved A'; }); await core.flush();
  assert.equal(state.effectiveState(idA, '111').settings.marker, 'unsaved A');
  config.saveStudioConfig({ store_id: '222' });
  await assert.rejects(core.api('/api-editor/save', { method: 'POST', body: { state: core.ED.state } }), /تغيّر المتجر/);
  await core.restoreStoreSession('222');
  const idB = core.ED.draftId;
  assert.notEqual(idA, idB);
  assert.equal(core.ED.state.settings.marker, undefined);
  assert.equal(core.ED.history.length, 0);
  core.commit((s) => { s.settings.marker = 'saved B'; }); await core.save();
  assert.equal(state.loadSaved('222').settings.marker, 'saved B');
  assert.equal(sessionStorage.getItem('studio:recovery:222'), null);
  config.saveStudioConfig({ store_id: '111' });
  await core.restoreStoreSession('111');
  assert.equal(core.ED.state.settings.marker, 'unsaved A');
  assert.equal(core.ED.draftId, idA);
  assert.equal(core.isDirty(), true);
  await core.save();
  assert.equal(state.loadSaved('111').settings.marker, 'unsaved A');
  assert.equal(state.loadSaved('222').settings.marker, 'saved B');
  // Undoing back to saved state is still a pending change if the server draft differs.
  core.commit((s) => { s.settings.marker = 'temporary A'; }); await core.flush();
  core.undo();
  assert.equal(core.isDirty(), false);
  assert.ok(sessionStorage.getItem('studio:recovery:111'), 'unsent undo must remain recoverable');
  config.saveStudioConfig({ store_id: '222' }); await core.restoreStoreSession('222');
  config.saveStudioConfig({ store_id: '111' }); await core.restoreStoreSession('111');
  assert.equal(core.ED.state.settings.marker, 'unsaved A', 'stale server draft must not undo the user undo');
  await core.flush();
  assert.equal(sessionStorage.getItem('studio:recovery:111'), null);
  // A configuration change elsewhere happens before the debounce can send this new edit.
  core.commit((s) => { s.settings.marker = 'local recovery A'; });
  config.saveStudioConfig({ store_id: '222' });
  await core.restoreStoreSession('222');
  assert.equal(core.ED.state.settings.marker, 'saved B');
  assert.equal(JSON.parse(sessionStorage.getItem('studio:recovery:111')).state.settings.marker, 'local recovery A');
  config.saveStudioConfig({ store_id: '111' });
  state.discardDraft(idA, '111'); // simulate expiration/server restart losing only in-memory drafts
  await core.restoreStoreSession('111');
  assert.equal(core.ED.state.settings.marker, 'local recovery A');
  await core.flush();
  assert.equal(state.effectiveState(idA, '111').settings.marker, 'local recovery A');
  await core.discard();
  assert.equal(core.ED.state.settings.marker, 'unsaved A');
  assert.equal(sessionStorage.getItem('studio:recovery:111'), null);
});

test('fresh projects start empty per store, and cache eviction cannot reset persisted overrides/revisions', async (t) => {
  const { config, state, load } = await isolated(t, { legacy: false });
  assert.deepEqual(state.initializeStoreState(), { owner_store_id: null });
  assert.deepEqual(state.loadSaved('111'), state.EMPTY_STATE);
  for (let index = 1; index <= 35; index++) {
    const storeId = String(1000 + index);
    state.saveState({ settings: { index } }, { storeId });
  }
  assert.equal(state.loadSaved('1001').settings.index, 1);
  assert.equal(state.savedMeta('1001').revision, 1);
  assert.deepEqual(state.loadSaved('111'), state.EMPTY_STATE);
  config.saveStudioConfig({ store_id: '222' });
  const fresh = await load('server/theme-state.mjs', '?fresh-project-restart');
  assert.deepEqual(fresh.loadSaved(), state.EMPTY_STATE);
  assert.equal(fresh.loadSaved('1035').settings.index, 35);
});

test('wrong owner metadata or store identity in on-disk state is an error, never a reset/reassignment', async (t) => {
  const { state, load } = await isolated(t);
  state.initializeStoreState();
  const file = state.stateFileForStore('111'), snapshot = JSON.parse(fs.readFileSync(file));
  fs.writeFileSync(file, JSON.stringify({ ...snapshot, store_id: '222' }));
  const fresh = await load('server/theme-state.mjs', '?wrong-file-owner');
  assert.throws(() => fresh.loadSaved('111'), /Invalid scoped/);
  const plan = JSON.parse(fs.readFileSync(state.MIGRATION_FILE));
  fs.writeFileSync(state.MIGRATION_FILE, JSON.stringify({ ...plan, owner_store_id: null }));
  const restart = await load('server/theme-state.mjs', '?wrong-migration-owner');
  assert.throws(() => restart.initializeStoreState(), /Invalid state migration/);
});
