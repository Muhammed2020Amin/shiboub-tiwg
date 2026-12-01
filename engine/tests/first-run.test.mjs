import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
async function setup(t, { server = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-first-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { SALLA_STORE_ID: process.env.SALLA_STORE_ID, STUDIO_DATA_MODE: process.env.STUDIO_DATA_MODE };
  delete process.env.SALLA_STORE_ID; delete process.env.STUDIO_DATA_MODE;
  t.after(() => { for (const [key, value] of Object.entries(env)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  for (const folder of server ? ['server', 'client'] : ['server']) fs.cpSync(path.join(root, folder), path.join(dir, folder), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const load = (name, suffix = '') => import(pathToFileURL(path.join(dir, 'server', name)).href + suffix);
  const config = await load('config.mjs');
  return { dir, load, config, file: path.join(dir, '.secrets/studio-config.json') };
}

test('first boot has no implicit demo store, defaults to mock, and cannot save mode without a store', async (t) => {
  const { config, dir } = await setup(t);
  assert.deepEqual(config.loadStudioConfig(), { mode: 'mock', storeId: null });
  assert.throws(() => config.requireStoreConfig(), { statusCode: 428 });
  assert.throws(() => config.saveStudioConfig({ mode: 'live' }), { statusCode: 428 });
  assert.ok(!fs.existsSync(path.join(dir, '.secrets')));
  // Framework .env demo identity is deliberately not read as Studio selection.
  const viteDomain = process.env.VITE_STORE_DOMAIN;
  process.env.VITE_STORE_DOMAIN = '999';
  try { assert.equal(config.loadStudioConfig().storeId, null); }
  finally { if (viteDomain === undefined) delete process.env.VITE_STORE_DOMAIN; else process.env.VITE_STORE_DOMAIN = viteDomain; }
});

test('environment only seeds missing fields; a saved editor selection and mode survive a full module restart', async (t) => {
  const { config, load, file } = await setup(t);
  process.env.SALLA_STORE_ID = ' 111 '; process.env.STUDIO_DATA_MODE = 'live';
  assert.deepEqual(config.loadStudioConfig(), { storeId: '111', mode: 'live' });
  assert.ok(!fs.existsSync(file));
  config.saveStudioConfig({ store_id: '222', mode: 'mock' });
  assert.deepEqual(config.loadStudioConfig(), { storeId: '222', mode: 'mock' });
  process.env.SALLA_STORE_ID = '333'; process.env.STUDIO_DATA_MODE = 'record';
  const restart = await load('config.mjs', '?restarted');
  assert.deepEqual(restart.loadStudioConfig(), { storeId: '222', mode: 'mock' });
  restart.saveStudioConfig({ mode: 'live' });
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { store_id: '222', mode: 'live' });
  const again = await load('config.mjs', '?again');
  assert.deepEqual(again.loadStudioConfig(), { storeId: '222', mode: 'live' });
});

test('mode-only change materializes the effective environment store and cannot fall back to a different seed on restart', async (t) => {
  const { config, load } = await setup(t);
  process.env.SALLA_STORE_ID = '111'; config.saveStudioConfig({ mode: 'record' });
  process.env.SALLA_STORE_ID = '222';
  assert.deepEqual((await load('config.mjs', '?new')).loadStudioConfig(), { storeId: '111', mode: 'record' });
});

test('selection validation is consistent, lossless for large IDs, and rejects malformed/empty/unsafe values without writes', async (t) => {
  const { config, file } = await setup(t);
  config.saveStudioConfig({ store_id: '12345678901234567890', mode: 'mock' });
  const before = fs.readFileSync(file, 'utf8');
  assert.equal(config.loadStudioConfig().storeId, '12345678901234567890');
  for (const value of ['', ' ', '0', '000', null, true, {}, [], '1e3', '12/3', '-1', '1.2', '123456789012345678901', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => config.saveStudioConfig({ store_id: value }), { statusCode: 400 }, String(value));
  }
  for (const mode of ['', 'LIVE', 'typo', true, null, {}]) assert.throws(() => config.saveStudioConfig({ mode }), { statusCode: 400 });
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  config.saveStudioConfig({ store_id: ' 7 ' }); assert.equal(config.loadStudioConfig().storeId, '7');
});

test('failed durable config write preserves both active selection and original file', async (t) => {
  const { config, file } = await setup(t); config.saveStudioConfig({ store_id: '111', mode: 'mock' });
  const before = fs.readFileSync(file, 'utf8'), rename = fs.renameSync;
  fs.renameSync = () => { throw new Error('simulated disk failure'); };
  try { assert.throws(() => config.saveStudioConfig({ store_id: '222', mode: 'live' }), /simulated disk failure/); }
  finally { fs.renameSync = rename; }
  assert.deepEqual(config.loadStudioConfig(), { storeId: '111', mode: 'mock' });
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('invalid environment and corrupt saved configuration fail explicitly, never select a demo or silently reset data', async (t) => {
  const { config, file, load } = await setup(t);
  process.env.SALLA_STORE_ID = 'bad'; assert.throws(() => config.loadStudioConfig(), { statusCode: 400 });
  delete process.env.SALLA_STORE_ID; process.env.STUDIO_DATA_MODE = 'typo'; assert.throws(() => config.loadStudioConfig(), { statusCode: 400 });
  delete process.env.STUDIO_DATA_MODE;
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '{bad json');
  const broken = await load('config.mjs', '?broken');
  assert.throws(() => broken.loadStudioConfig(), /original retained/);
  assert.throws(() => broken.saveStudioConfig({ store_id: '111' }), /original retained/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{bad json');
});

async function harness(t) {
  const env = await setup(t, { server: true });
  fs.writeFileSync(path.join(env.dir, 'server/store-api/upstream.mjs'), `export const ENGINE_HEADERS={};
export const responseShape=()=> 'engine'; export class UpstreamUnavailable extends Error {}
export const upstreamHealth=()=>({state:'unknown'}); export const onHealthChange=()=>()=>{};
export const fetchUpstream=()=>{throw new Error('Unexpected upstream request in setup test')};
export const probeUpstream=()=>{throw new Error('Unexpected probe in setup test')};`);
  const { handleFirstRun } = await env.load('first-run.mjs');
  const { handleStudioApi } = await env.load('studio-api.mjs');
  const { handleEditorApi } = await env.load('editor-api.mjs');
  const { handleStoreApi } = await env.load('store-api/index.mjs');
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://studio.test');
    try {
      if (handleFirstRun(req, res, url)) return;
      if (url.pathname.startsWith('/api-studio/')) return await handleStudioApi(req, res, url);
      if (url.pathname.startsWith('/api-editor/')) return await handleEditorApi(req, res, url);
      if (url.pathname.startsWith('/store/v1')) return await handleStoreApi(req, res, url);
      res.writeHead(404); res.end();
    } catch (err) { res.writeHead(500); res.end(err.message); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (route, options = {}) => {
    if (!options.headers?.host) return fetch(base + route, options);
    return new Promise((resolve, reject) => {
      const req = http.request(base + route, options, (res) => {
        const chunks = []; res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers: res.headers })));
      }); req.on('error', reject); req.end(options.body);
    });
  };
  const post = (body, headers = {}) => call('/api-studio/mode', { method: 'POST', headers: { 'content-type': 'application/json', origin: base, ...headers }, body: JSON.stringify(body) });
  return { ...env, call, post, base };
}

test('setup HTTP is read-only before selection, keeps Host/Origin guards and blocks sync/state/customer endpoints', async (t) => {
  const { call, post, dir } = await harness(t);
  const status = await (await call('/api-studio/status')).json();
  assert.equal(status.configuration_required, true); assert.equal(status.store_id, null); assert.equal(status.simulation, null);
  const page = await call('/editor'); assert.equal(page.status, 200); assert.match(await page.text(), /اختر متجرك أولًا/);
  const head = await call('/editor/', { method: 'HEAD' }); assert.equal(head.status, 200); assert.equal(await head.text(), '');
  const landing = await call('/ar', { redirect: 'manual' }); assert.equal(landing.status, 303); assert.equal(landing.headers.get('location'), '/editor');
  for (const route of ['/store/v1/store/settings', '/api-editor/state', '/api-editor/pages', '/api-studio/live', '/api-studio/sync', '/api-studio/sim', '/__studio/checkout', '/recommendations/v1/products'])
    assert.equal((await call(route)).status, 428, route);
  assert.equal((await call('/store/v1/cart', { method: 'POST', body: '{}' })).status, 428);
  assert.equal((await call('/api-studio/sync', { method: 'POST', body: '{}' })).status, 428);
  assert.equal((await call('/editor', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await call('/api-studio/status', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await post({ store_id: '111' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post({ mode: 'live' })).status, 428);
  for (const body of [{ store_id: '0' }, { store_id: 'bad' }, { store_id: '123456789012345678901' }, { store_id: '111', mode: 'typo' }, null, []])
    assert.equal((await post(body)).status, 400);
  assert.ok(!fs.existsSync(path.join(dir, '.secrets'))); assert.ok(!fs.existsSync(path.join(dir, 'data')));
});

test('first selection persists, prevents stale setup-tab overwrite, initializes only selected scopes and restarts with no setup', async (t) => {
  const { call, post, load, file, dir } = await harness(t);
  const response = await post({ store_id: '222', mode: 'mock', initial_setup: true });
  assert.equal(response.status, 200); assert.equal((await response.json()).storeId, '222');
  const status = await (await call('/api-studio/status')).json();
  assert.equal(status.configuration_required, false); assert.equal(status.store_id, '222');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { store_id: '222', mode: 'mock' });
  assert.equal((await post({ store_id: '111', mode: 'live', initial_setup: true })).status, 409);
  assert.equal((await (await call('/api-studio/status')).json()).store_id, '222');
  assert.equal((await (await call('/api-editor/state', { headers: { 'x-studio-store': '222' } })).json()).store_id, '222');
  process.env.SALLA_STORE_ID = '111'; process.env.STUDIO_DATA_MODE = 'live';
  assert.deepEqual((await load('config.mjs', '?restart')).loadStudioConfig(), { storeId: '222', mode: 'mock' });
  assert.ok(!fs.existsSync(path.join(dir, 'data/stores/111')));
});

test('boot without identity never assigns legacy theme, mock accounts or unscoped media to a later selection', async (t) => {
  const { config, load, dir } = await setup(t, { server: true });
  fs.mkdirSync(path.join(dir, 'data/uploads'), { recursive: true }); fs.mkdirSync(path.join(dir, '.secrets'), { recursive: true });
  const legacyState = path.join(dir, 'data/theme-state.json');
  const legacySim = path.join(dir, '.secrets/simulation.json');
  fs.writeFileSync(legacyState, JSON.stringify({ version: 1, revision: 42, state: { store: { name: 'Unknown previous owner' } } }));
  fs.writeFileSync(legacySim, JSON.stringify({ version: 1, secret: 'c'.repeat(64), seq: 900000002, sessions: {}, carts: {}, accounts: { old: { id: 1 } }, orders: {} }));
  fs.writeFileSync(path.join(dir, 'data/uploads/old.png'), 'old image');
  const originals = [legacyState, legacySim].map((name) => fs.readFileSync(name, 'utf8'));
  const theme = await load('theme-state.mjs'), sim = await load('store-api/simulation-state.mjs'), resources = await load('store-resources.mjs');
  theme.initializeStoreState(); sim.initializeSimulation(); resources.initializeStoreResources();
  assert.ok(!fs.existsSync(theme.MIGRATION_FILE)); assert.ok(!fs.existsSync(sim.SIM_MIGRATION_FILE)); assert.ok(!fs.existsSync(resources.RESOURCE_MIGRATION_FILE));
  config.saveStudioConfig({ store_id: '222', mode: 'mock' });
  assert.equal(theme.initializeStoreState().owner_store_id, null); assert.equal(sim.initializeSimulation().owner_store_id, null);
  assert.equal(resources.initializeStoreResources().owner_store_id, null);
  assert.notEqual(theme.loadSaved('222').store.name, 'Unknown previous owner');
  assert.deepEqual(sim.withSimulationStore('222', () => sim.simulationDb().accounts), {});
  assert.deepEqual(resources.legacyUploadsForStore('222'), []);
  assert.deepEqual([legacyState, legacySim].map((name) => fs.readFileSync(name, 'utf8')), originals);
  assert.ok(fs.existsSync(path.join(dir, 'data/uploads/old.png')));
});

test('invalid saved fields are not replaced by valid environment seeds, and invalid lower-priority seeds cannot override saved values', async (t) => {
  const { config, load, file } = await setup(t);
  config.saveStudioConfig({ store_id: '222', mode: 'mock' });
  process.env.SALLA_STORE_ID = 'bad'; process.env.STUDIO_DATA_MODE = 'bad';
  assert.deepEqual((await load('config.mjs', '?saved-wins')).loadStudioConfig(), { storeId: '222', mode: 'mock' });
  process.env.SALLA_STORE_ID = '111'; process.env.STUDIO_DATA_MODE = 'live';
  for (const [i, body] of [{ store_id: null, mode: 'mock' }, { store_id: '', mode: 'mock' }, { store_id: '222', mode: null }, { store_id: '222', mode: 'typo' }].entries()) {
    fs.writeFileSync(file, JSON.stringify(body));
    const broken = await load('config.mjs', `?invalid-saved-${i}`);
    assert.throws(() => broken.loadStudioConfig(), { statusCode: 400 });
  }
});
