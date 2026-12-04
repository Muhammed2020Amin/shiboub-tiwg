#!/usr/bin/env node
// Build offline from the running service. No configured store is embedded.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { ARTIFACT_DIR, fileList, sha256, sourceFingerprint, readProductionArtifact } from '../server/production-artifact.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
process.chdir(root);
const env = { ...process.env, STUDIO_BUILD: '1', VITE_API_URL: '', VITE_STORE_DOMAIN: '', WRANGLER_SEND_METRICS: 'false' };
const code = await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { cwd: root, env, stdio: 'inherit' });
  child.on('error', reject); child.on('exit', code => resolve(code ?? 1));
});
if (code) process.exit(code);

// Ask a fresh instance of the public engine's schema plugin for its canonical
// schema. This is build-time only: no createServer, watcher or Vite on startup.
const { twilightReact } = await import('@salla.sa/twilight-theme-engine/vite');
const flatten = async list => (await Promise.all(list.map(async p => {
  p = await p; return Array.isArray(p) ? flatten(p) : p;
}))).flat(Infinity).filter(Boolean);
const plugins = await flatten(await twilightReact({ worker: false, localesDir: './locales' }));
const plugin = plugins.find(p => p.name === 'twilight:schema');
const handler = hook => typeof hook === 'function' ? hook : hook?.handler;
if (!handler(plugin?.configResolved) || !handler(plugin?.load)) throw new Error('Unsupported engine schema plugin; build aborted');
await handler(plugin.configResolved).call({}, { root, command: 'serve' });
const module = await handler(plugin.load).call({}, '\0virtual:twilight/schema');
const match = typeof module === 'string' && /^const schema = (.*);$/m.exec(module);
if (!match) throw new Error('Cannot extract canonical Studio schema; build aborted');
const schema = JSON.parse(match[1]); delete schema.preview;
if (!Array.isArray(schema.settings) || !Array.isArray(schema.components) || !schema.components.length)
  throw new Error('Invalid/empty canonical Studio schema; build aborted');

const target = path.join(root, ARTIFACT_DIR), staging = target + `-${process.pid}.tmp`, backup = target + '.previous';
fs.rmSync(staging, { recursive: true, force: true });
try {
  fs.mkdirSync(staging);
  for (const dir of ['server', 'client']) fs.cpSync(path.join(root, 'dist', dir), path.join(staging, dir), { recursive: true });
  const files = Object.fromEntries(['client', 'server'].flatMap(dir => fileList(path.join(staging, dir)).map(name => {
    const file = `${dir}/${name}`; return [file, sha256(fs.readFileSync(path.join(staging, file)))];
  })));
  fs.writeFileSync(path.join(staging, 'studio.json'), JSON.stringify({ format: 1, kind: 'studio-production',
    builtAt: new Date().toISOString(), sourceHash: sourceFingerprint(root), files, schema }));
  readProductionArtifact(root, staging);
  // Stop the production service before publishing/rebuilding. Keep the old
  // artifact until the complete replacement validates, and roll back a failed rename.
  fs.rmSync(backup, { recursive: true, force: true });
  if (fs.existsSync(target)) fs.renameSync(target, backup);
  try { fs.renameSync(staging, target); }
  catch (err) { if (fs.existsSync(backup)) fs.renameSync(backup, target); throw err; }
  fs.rmSync(backup, { recursive: true, force: true });
  console.log(`[studio:build] Ready: ${ARTIFACT_DIR}; start with node engine/production.mjs`);
} finally { fs.rmSync(staging, { recursive: true, force: true }); }
