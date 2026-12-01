import './support/editor-imports.mjs';
// All writes and injected failures are isolated; no Salla calls or real Studio data writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import http2 from 'node:http2';
import { once } from 'node:events';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { isPrivateStudioPath, STUDIO_FS_DENY } from '../server/file-access.mjs';
const engine = fileURLToPath(new URL('../', import.meta.url));
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

test('private files: direct, encoded, @fs and raw paths are denied, public assets remain available', () => {
  for (const url of ['/engine/.secrets/simulation.json', '/engine/%2esecrets/studio-config.json?raw', '/@fs/home/user/theme/engine/data/theme-state.json?import', '/engine%2f.secrets%2fsimulation.json', '/engine\\.secrets\\simulation.json', '/bad%zz']) assert.equal(isPrivateStudioPath(url), true, url);
  for (const url of ['/ar', '/editor/js/core.js', '/__studio/client.js', '/engine/client/router-lifecycle.js']) assert.equal(isPrivateStudioPath(url), false, url);
  assert.ok(STUDIO_FS_DENY.includes('**/.secrets/**'));
});

test('isolated real server modules: draft, authority, persistence, cache and fixture regressions', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-regression-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.cpSync(path.join(engine, 'server'), path.join(tmp, 'server'), { recursive: true });
  // Server URL normalization and the browser anchor adapter share this pure policy.
  fs.cpSync(path.join(engine, 'client'), path.join(tmp, 'client'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}');
  const stub = `export const ENGINE_HEADERS={};
export const responseShape=(h)=>h['s-theme-type']==='react'?'engine':'sdk';
export class UpstreamUnavailable extends Error {}
export const upstreamHealth=()=>({state:'up'});
export const probeUpstream=async()=>globalThis.__studioRegressionProbe?.() ?? ({ok:true});
export const fetchUpstream=(input)=>globalThis.__studioRegressionUpstream(input);`;
  fs.writeFileSync(path.join(tmp, 'server/store-api/upstream.mjs'), stub);
  const load = (p) => import(pathToFileURL(path.join(tmp, p)).href);
  fs.mkdirSync(path.join(tmp, 'data'));
  fs.writeFileSync(path.join(tmp, 'data/theme-settings.json'), JSON.stringify({ settings: { initial: true }, revision: 4 }));
  const config = await load('server/config.mjs');
  config.saveStudioConfig({ store_id: '111', mode: 'mock' });
  const theme = await load('server/theme-state.mjs');
  const ssr = await load('server/ssr-runtime.mjs');
  const { assertMutationAllowed } = await load('server/editor-api.mjs');
  const fx = await load('server/store-api/fixtures.mjs');
  const store = await load('server/store-api/index.mjs');
  const upstream = await load('server/store-api/upstream.mjs');

  await t.test('draft refresh keys include identity as well as revision', () => {
    for (const [draftId, primary] of [['audit_draft_aaaaaaaa', '#112233'], ['audit_draft_bbbbbbbb', '#445566']]) theme.updateDraft({ draftId, revision: 7, state: { color: { primary } } });
    assert.notEqual(ssr.devRefreshToken('audit_draft_aaaaaaaa'), ssr.devRefreshToken('audit_draft_bbbbbbbb'));
    assert.notEqual(ssr.devRefreshToken(null), ssr.devRefreshToken('audit_draft_aaaaaaaa'));
  });
  await t.test('context fetch uses parsed exact origin and preserves Request init overrides', async () => {
    const original = globalThis.fetch, calls = [];
    globalThis.fetch = async (input, init) => { calls.push({ url: input.url || String(input), headers: new Headers(input instanceof Request ? input.headers : init?.headers) }); return Response.json({}); };
    theme.installDraftFetch('http://127.0.0.1:5180');
    try {
      await theme.requestContext.run({ storeId: '111', draftId: 'audit_draft_aaaaaaaa', syncToken: 'fake-test-only' }, async () => {
        for (const url of ['http://127.0.0.1:5180@attacker.invalid/private', 'http://127.0.0.1:51800/store/v1/products', 'http://127.0.0.1:5180.evil.test/products']) await fetch(url);
        await fetch(new Request('http://127.0.0.1:5180/store/v1/products', { headers: { currency: 'SAR' } }), { headers: { currency: 'USD' } });
      });
      assert.ok(calls.slice(0, 3).every((c) => !c.headers.has('x-studio-sync') && !c.headers.has('x-studio-draft') && !c.headers.has('x-studio-store')));
      assert.equal(calls[3].headers.get('x-studio-sync'), 'fake-test-only');
      assert.equal(calls[3].headers.get('x-studio-store'), '111');
      assert.equal(calls[3].headers.get('currency'), 'USD');
    } finally { globalThis.fetch = original; }
  });
  await t.test('forged forwarded host and numeric-looking DNS hosts cannot bypass host guard', () => {
    for (const headers of [{ host: 'attacker.example', 'x-forwarded-host': 'localhost:5180' }, { host: '127.attacker.example:5180' }, { host: '10.attacker.example' }, { host: '127.999.0.1' }, { host: 'localhost:5180', origin: 'null' }, { host: 'localhost:5180', origin: 'https://attacker.example' }]) assert.throws(() => assertMutationAllowed({ headers }), { statusCode: 403 });
    for (const host of ['localhost:5180', '127.0.0.1:5180', 'studio.test:5180', '5180-sandbox.e2b.app', 'shiboub-tiwg.onrender.com']) assert.doesNotThrow(() => assertMutationAllowed({ headers: { host, origin: `http://${host}` } }));
  });
  await t.test('single atomic snapshot: rename failure preserves memory, revision and disk; legacy read migration', async () => {
    assert.equal(theme.loadSaved().settings.initial, true);
    const first = theme.saveState({ settings: { version: 1 }, home: { enabled: true, layout: [] }, store: { name: 'first' } });
    assert.equal(first.revision, 5);
    const before = fs.readFileSync(theme.stateFileForStore(), 'utf8');
    const memory = structuredClone(theme.loadSaved());
    const rename = fs.renameSync;
    fs.renameSync = () => { throw new Error('simulated ENOSPC'); };
    try { assert.throws(() => theme.saveState({ settings: { version: 2 }, store: { name: 'second' } }), /ENOSPC/); }
    finally { fs.renameSync = rename; }
    assert.equal(fs.readFileSync(theme.stateFileForStore(), 'utf8'), before);
    assert.deepEqual(theme.loadSaved(), memory);
    assert.equal(theme.savedMeta().revision, 5);
    assert.equal(fs.readdirSync(config.DATA_DIR).filter((n) => n.endsWith('.tmp')).length, 0);
    assert.deepEqual(JSON.parse(before).state, memory);
    assert.equal(JSON.parse(fs.readFileSync(theme.SETTINGS_FILE)).revision, 4, 'legacy files retained untouched');
    const fresh = await import(pathToFileURL(path.join(tmp, 'server/theme-state.mjs')).href + '?restart-check');
    assert.deepEqual(fresh.loadSaved(), memory);
    assert.equal(fresh.savedMeta().revision, 5);
  });
  await t.test('fixtures never cross store/currency/shape scope, including approximate matches', () => {
    const request = { method: 'GET', path: '/products', query: '', lang: 'ar', scope: '["111","SAR","engine"]' };
    fx.saveFixture(request, 200, { data: 'store111/SAR' });
    assert.ok(fx.findFixture(request));
    for (const scope of ['["222","SAR","engine"]', '["111","USD","engine"]', '["111","SAR","sdk"]']) assert.equal(fx.findFixture({ ...request, query: 'page=2', scope }), null);
  });
  await t.test('sync startup locks before async probe and releases lock on failed probe', async () => {
    const sync = await load('server/live-sync.mjs');
    const gate = deferred();
    globalThis.__studioRegressionProbe = () => gate.promise;
    try {
      const first = sync.startSync();
      await assert.rejects(sync.startSync(), { statusCode: 409 });
      assert.throws(() => sync.restore(), { statusCode: 409 });
      gate.resolve({ ok: false, reason: 'isolated test failure' });
      await assert.rejects(first, { statusCode: 503 });
      await assert.rejects(sync.startSync(), { statusCode: 503 });
    } finally { delete globalThis.__studioRegressionProbe; }
  });
  const server = http.createServer((req, res) => store.handleStoreApi(req, res, new URL(req.url, 'http://test')));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { delete globalThis.__studioRegressionUpstream; server.closeAllConnections(); await new Promise((r) => server.close(r)); });
  await t.test('store change cannot join previous inflight request or refill cleared cache', async () => {
    const started = deferred(), gate = deferred(); let calls = 0;
    globalThis.__studioRegressionUpstream = async ({ storeId }) => { calls++; if (storeId === '111') { started.resolve(); await gate.promise; } return { status: 200, body: { data: { storeId } }, headers: {} }; };
    config.saveStudioConfig({ mode: 'live', store_id: '111' });
    const a = fetch(`${origin}/store/v1/products?isolation=1`).then((r) => r.json()); await started.promise;
    config.saveStudioConfig({ store_id: '222' }); store.clearLiveCache();
    const b = await fetch(`${origin}/store/v1/products?isolation=1`).then((r) => r.json());
    gate.resolve(); const old = await a;
    assert.equal(b.data.storeId, '222'); assert.equal(old.data.storeId, '111'); assert.equal(calls, 2);
    assert.equal(store.liveCacheStats().entries, 1, 'old result may not repopulate cache after clear');
  });
  await t.test('scope type varies live cache and legacy fixtures cannot satisfy live fallback', async () => {
    store.clearLiveCache(); let calls = 0;
    globalThis.__studioRegressionUpstream = async ({ reqHeaders }) => { calls++; return { status: 200, body: { data: reqHeaders['s-scope-type'] }, headers: {} }; };
    for (const value of ['branch', 'warehouse']) assert.equal((await fetch(`${origin}/store/v1/products?scope=1`, { headers: { 's-scope-type': value } }).then((r) => r.json())).data, value);
    assert.equal(calls, 2);
    fx.saveFixture({ method: 'GET', path: '/products', query: 'fallback=1', lang: 'ar' }, 200, { data: 'unscoped SAR fixture' });
    globalThis.__studioRegressionUpstream = async () => { throw new upstream.UpstreamUnavailable('test outage'); };
    const response = await fetch(`${origin}/store/v1/products?fallback=1`, { headers: { currency: 'USD' } });
    assert.equal(response.status, 503); assert.equal(response.headers.get('x-studio-source'), 'unavailable');
  });
});

test('HTTP/2 no-header end rejects instead of returning status zero; pre-aborted request rejects', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-h2-')); t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.cpSync(path.join(engine, 'server'), path.join(tmp, 'server'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}');
  const sessions = new Set();
  const server = http2.createServer(); server.on('session', (s) => { sessions.add(s); s.on('close', () => sessions.delete(s)); });
  server.on('stream', (stream) => stream.close(http2.constants.NGHTTP2_NO_ERROR));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { for (const session of sessions) session.destroy(); await new Promise((r) => server.close(r)); });
  let source = fs.readFileSync(path.join(tmp, 'server/store-api/upstream.mjs'), 'utf8');
  source = source.replace('const UP = new URL(UPSTREAM_API_BASE);', `const UP = new URL('http://127.0.0.1:${server.address().port}');`);
  source += '\nexport { h2Request, rawFetch };\n';
  fs.writeFileSync(path.join(tmp, 'server/store-api/upstream.mjs'), source);
  const { h2Request, rawFetch } = await import(pathToFileURL(path.join(tmp, 'server/store-api/upstream.mjs')).href);
  await assert.rejects(h2Request('GET', '/', {}, undefined, AbortSignal.timeout(2000)), { code: 'ERR_HTTP2_STREAM_CANCEL' });
  await assert.rejects(h2Request('GET', '/', {}, undefined, AbortSignal.abort()), { name: 'AbortError' });
  let streams = 0; server.on('stream', () => streams++);
  await assert.rejects(rawFetch('POST', '/test', '', {}, Buffer.from('{}')));
  assert.equal(streams, 1, 'ambiguous mutation transport failure must not trigger automatic duplicate POST');
});

test('editor mutation queue preserves newer edits and flush waits for all preview updates', async (t) => {
  const require = createRequire(path.join(engine, '../package.json'));
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<button id="btn-save"></button><span id="status-saved"></span><span id="status-message"></span><div id="toast"></div>');
  const originalFetch = globalThis.fetch, originalDocument = globalThis.document;
  globalThis.document = dom.window.document;
  t.after(() => { globalThis.fetch = originalFetch; globalThis.document = originalDocument; dom.window.close(); });
  const core = await import('../editor/js/core.js');
  core.ED.state = { settings: { version: 1 } }; core.ED.saved = { settings: { version: 0 } }; core.ED.savedJson = JSON.stringify(core.ED.saved); core.ED.lastSentJson = core.ED.savedJson;
  let saveSent = deferred(), saveReply = deferred();
  globalThis.fetch = async (url, init) => { const body = JSON.parse(init.body); if (url.endsWith('/save')) { saveSent.resolve(body); await saveReply.promise; return Response.json({ ok: true }); } return Response.json({ ok: true }); };
  const saving = core.save(); const sent = await saveSent.promise;
  core.ED.state.settings.version = 2; saveReply.resolve(); await saving;
  assert.equal(sent.state.settings.version, 1); assert.equal(core.ED.saved.settings.version, 1);
  assert.equal(core.ED.state.settings.version, 2); assert.equal(core.isDirty(), true);
  // Flush joins the already-running preview and sends the newest snapshot before resolving.
  const firstSent = deferred(), release = deferred(); let previewCount = 0;
  globalThis.fetch = async () => { previewCount++; if (previewCount === 1) { firstSent.resolve(); await release.promise; } return Response.json({ ok: true }); };
  const pushing = core.push(); await firstSent.promise;
  core.ED.state.settings.version = 3;
  let resolved = false; const flushed = core.flush().then(() => { resolved = true; });
  await new Promise((r) => setTimeout(r, 5)); assert.equal(resolved, false);
  release.resolve(); await Promise.all([pushing, flushed]);
  assert.equal(previewCount, 2); assert.equal(core.ED.sending, false); assert.equal(JSON.parse(core.ED.lastSentJson).settings.version, 3);
  await core.discard(); await core.flush(); clearTimeout(core.toast.t);
});
