import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runtimeMode, sourceFingerprint, readProductionArtifact, sha256 } from '../server/production-artifact.mjs';
import { studioAddressPlugin } from '../build-tools/studio-plugins.mjs';

function artifact(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-artifact-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ['package.json', 'pnpm-lock.yaml', 'vite.config.ts', 'twilight.json', 'engine/studio.mjs', 'engine/production.mjs']) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), '{}');
  }
  const directory = path.join(root, '.studio-production');
  fs.mkdirSync(path.join(directory, 'server'), { recursive: true });
  fs.writeFileSync(path.join(directory, 'server/index.js'), 'export default {}');
  const meta = { format: 1, kind: 'studio-production', sourceHash: sourceFingerprint(root),
    schema: { settings: [], components: [] }, files: { 'server/index.js': sha256('export default {}') } };
  const publish = () => fs.writeFileSync(path.join(directory, 'studio.json'), JSON.stringify(meta));
  publish(); return { root, directory, meta, publish };
}

test('runtime defaults to development; production is explicit and invalid modes fail', () => {
  assert.equal(runtimeMode(''), 'development'); assert.equal(runtimeMode('development'), 'development');
  assert.equal(runtimeMode('production'), 'production'); assert.throws(() => runtimeMode('prod'), /STUDIO_RUNTIME/);
});
test('valid artifact verifies; missing and stale builds never fall back to Vite', t => {
  const { root, directory } = artifact(t);
  assert.equal(readProductionArtifact(root).meta.kind, 'studio-production');
  fs.writeFileSync(path.join(root, 'vite.config.ts'), 'changed');
  assert.throws(() => readProductionArtifact(root), /sources changed.*no Vite fallback/);
  fs.rmSync(directory, { recursive: true }); assert.throws(() => readProductionArtifact(root), /Missing or invalid/);
});
test('integrity rejects corrupt worker and traversal paths', t => {
  const { root, directory, meta, publish } = artifact(t);
  fs.writeFileSync(path.join(directory, 'server/index.js'), 'modified');
  assert.throws(() => readProductionArtifact(root), /integrity mismatch/);
  meta.files = { '../escape': sha256(''), 'server/index.js': sha256('modified') }; publish();
  assert.throws(() => readProductionArtifact(root), /Invalid artifact file list/);
});
test('symlinked worker is rejected even when its digest matches', t => {
  const { root, directory } = artifact(t);
  const target = path.join(root, 'outside.js'); fs.renameSync(path.join(directory, 'server/index.js'), target);
  fs.symlinkSync(target, path.join(directory, 'server/index.js'));
  assert.throws(() => readProductionArtifact(root), /Symlink|Missing artifact file/);
});
test('schema format and server entry are required', t => {
  const { root, meta, publish } = artifact(t);
  delete meta.schema; publish(); assert.throws(() => readProductionArtifact(root), /Unsupported artifact/);
  meta.schema = { settings: [], components: [] }; meta.files = {}; publish();
  assert.throws(() => readProductionArtifact(root), /Missing server entry/);
});
test('Studio build address adapter is scoped and fails closed on dependency drift', () => {
  const plugin = studioAddressPlugin(); const code = 'function settleStoreAddress(settings, href) { redirect(); }';
  assert.equal(plugin.transform(code, '/app/merchant.js'), null);
  assert.throws(() => plugin.buildEnd(), /anchor changed/);
  const result = plugin.transform(code, '/node_modules/@salla.sa/twilight-theme-engine/dist/root.js');
  assert.match(result.code, /return; \/\/ Studio owns preview routing/);
  assert.doesNotThrow(() => plugin.buildEnd());
});
test('runtime adapter changes invalidate builds while Python bytecode does not', t => {
  const { root } = artifact(t), before = sourceFingerprint(root);
  fs.mkdirSync(path.join(root, 'engine/scripts/__pycache__'), { recursive: true });
  fs.writeFileSync(path.join(root, 'engine/scripts/__pycache__/tool.pyc'), 'cache');
  assert.equal(sourceFingerprint(root), before);
  fs.writeFileSync(path.join(root, 'engine/studio.mjs'), 'changed adapter');
  assert.notEqual(sourceFingerprint(root), before);
});
