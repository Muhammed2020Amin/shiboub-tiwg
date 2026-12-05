import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';

async function isolated(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-event-status-'));
  const root = fileURLToPath(new URL('../', import.meta.url));
  for (const name of ['server', 'client']) fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const load = file => import(pathToFileURL(path.join(dir, file)).href);
  const config = await load('server/config.mjs'); config.saveStudioConfig({ mode: 'mock', store_id: '111' });
  const state = await load('server/theme-state.mjs'), api = await load('server/editor-api.mjs');
  const server = http.createServer((req, res) => api.handleEditorApi(req, res, new URL(req.url, 'http://localhost')));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const get = (query = '', headers = {}) => fetch(origin + '/api-editor/events/status' + query, { headers });
  return { dir, config, state, get, origin };
}

test('finite event status is no-store, small metadata only, and no read mutates saved state or drafts', async t => {
  const { state, get, dir } = await isolated(t);
  state.saveState({ settings: { private_marker: 'not-in-metadata' } }, { storeId: '111' });
  const before = fs.readFileSync(state.stateFileForStore('111'));
  const response = await get(); assert.equal(response.status, 200); assert.match(response.headers.get('cache-control'), /no-store/);
  const text = await response.text(), data = JSON.parse(text);
  assert.deepEqual(Object.keys(data).sort(), ['store_id', 'revision', 'mode', 'generation', 'schemaVersion', 'draft'].sort());
  assert.equal(data.store_id, '111'); assert.equal(data.revision, 1); assert.equal(data.mode, 'mock');
  assert.equal(data.schemaVersion, 0); assert.equal(data.draft, null); assert.match(data.generation, /^[a-f0-9-]{36}$/);
  assert.ok(text.length < 512); assert.equal(text.includes('private_marker'), false);
  const again = await get().then(r => r.json()); assert.deepEqual(again, data);
  assert.deepEqual(fs.readFileSync(state.stateFileForStore('111')), before);
});
test('status shows only the requested draft metadata for the currently selected store; discard converges', async t => {
  const { state, config, get } = await isolated(t), draftId = 'event_draft_123456789';
  state.updateDraft({ storeId: '111', draftId, revision: 7, state: { settings: { secret: 'not exported' } } });
  const first = await get('?draft=' + draftId).then(r => r.json()); assert.equal(first.draft.revision, 7);
  assert.equal(JSON.stringify(first).includes('secret'), false); assert.equal(JSON.stringify(first).includes(draftId), false);
  config.saveStudioConfig({ store_id: '222' });
  const other = await get('?draft=' + draftId).then(r => r.json()); assert.equal(other.store_id, '222'); assert.equal(other.draft, null);
  config.saveStudioConfig({ store_id: '111' }); state.discardDraft(draftId, '111');
  assert.equal((await get('?draft=' + draftId).then(r => r.json())).draft, null);
});
test('schema metadata advances with schema events, not unrelated drafts/hot events', async t => {
  const { state, get } = await isolated(t);
  state.themeEvents.emit('change', { scope: 'draft' }); state.themeEvents.emit('hot', { files: ['x'] });
  assert.equal((await get().then(r => r.json())).schemaVersion, 0);
  state.themeEvents.emit('change', { scope: 'schema' }); state.themeEvents.emit('change', { scope: 'schema' });
  assert.equal((await get().then(r => r.json())).schemaVersion, 2);
});
test('status retains host protection and rejects malformed/oversized draft identifiers', async t => {
  const { get, origin } = await isolated(t);
  // undici fetch normalizes Host; use raw HTTP to test an actual forged header.
  const code = await new Promise((resolve, reject) => {
    const req = http.get(origin + '/api-editor/events/status', { headers: { Host: 'evil.example.com' } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
  });
  assert.equal(code, 403);
  for (const id of ['short', 'x'.repeat(81), '../private_draft_123456', 'draft with spaces 1234']) assert.equal((await get('?draft=' + encodeURIComponent(id))).status, 400);
});
