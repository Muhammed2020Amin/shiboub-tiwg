import './support/editor-imports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { localAssetReferences } from '../server/local-assets.mjs';

const project = fileURLToPath(new URL('../../', import.meta.url));

test('compat local resources: detects legacy and store-scoped uploads, any supported filename and query/hash', () => {
  const urls = ['/__studio/uploads/abcdef.png', '/__studio/uploads/111/a-b_c%20d.SVG?v=1#icon', '/__studio/uploads/222/banner.webp'];
  assert.deepEqual(localAssetReferences({ home: { layout: urls.map((image) => ({ fields: { image } })) } }), [...urls].sort());
});

test('compat local resources: traverses identity, hooks, multilingual fields, CSS and custom JS safely', () => {
  const a = '/__studio/uploads/111/font-file.woff2', b = '/__studio/uploads/111/video.mp4';
  const refs = localAssetReferences({ store: { logo: a }, hooks: { x: { fields: { title: { ar: a, en: b } } } },
    customization: { css: `@font-face{src:url("${a}")} .x{background:url('${b}')}`, js: `const image = "${a}";` } });
  assert.deepEqual(refs, [a, b].sort());
});

test('compat local resources: detects localhost, IPv4/IPv6 loopback and protocol-relative URLs without matching lookalike hosts', () => {
  const local = ['http://localhost:5180/x.png', 'https://127.0.0.1/x.png', 'http://[::1]:5180/x.png', '//shop.localhost/x.png', 'http://127.12.2.3/x.png'];
  const publicUrls = ['https://localhost.example/x.png', 'https://127.0.0.1.example/x.png', 'https://cdn.salla.sa/a.png', '/images/banner.png', 'https://example.com/__studio/uploads-other/a.png'];
  assert.deepEqual(localAssetReferences([...local, ...publicUrls]), [...local].sort());
});

test('compat local resources: handles cycles, missing data and duplicate references without executing customization', () => {
  const circular = { logo: '/__studio/uploads/111/a.png' }; circular.self = circular;
  assert.deepEqual(localAssetReferences(circular), [circular.logo]);
  assert.deepEqual(localAssetReferences(null), []);
  assert.deepEqual(localAssetReferences({ css: 'normal text', js: 'throw new Error("not executed")' }), []);
});

test('real compat result warns about a scoped upload in saved state, not only a helper return value', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-local-assets-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['server', 'client']) fs.cpSync(new URL('../' + name, import.meta.url), path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const oldRoot = process.env.THEME_ROOT; process.env.THEME_ROOT = project;
  const load = (name) => import(pathToFileURL(path.join(dir, 'server', name)).href);
  let config;
  try { config = await load('config.mjs'); }
  finally { if (oldRoot === undefined) delete process.env.THEME_ROOT; else process.env.THEME_ROOT = oldRoot; }
  config.saveStudioConfig({ store_id: '111', mode: 'mock' });
  const state = await load('theme-state.mjs'), { compat } = await load('editor-extras.mjs');
  const logo = '/__studio/uploads/111/0123456789abcdef.png'; state.saveState({ store: { logo } }, { storeId: '111' });
  const result = await compat();
  const check = result.checks.find((c) => c.title === 'لا روابط أصول محلية في الإعدادات المحفوظة');
  assert.equal(check.ok, false); assert.equal(check.warnOnly, true); assert.ok(check.issues.some((s) => s.includes(logo)));
});

test('security override: Sentry glob 14 preserves async/sync asset discovery and ignore semantics', async (t) => {
  // Resolve through the actual consumer chain; do not test an unrelated root glob.
  let require = createRequire(import.meta.resolve('@salla.sa/twilight-theme-engine'));
  for (const dependency of ['@sentry/tanstackstart-react', '@sentry/vite-plugin', '@sentry/bundler-plugins/package.json'])
    require = createRequire(require.resolve(dependency));
  const { glob, globSync } = require('glob');
  assert.match(require('glob/package.json').version, /^14\./);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-sentry-glob-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = ['assets/main.js', 'assets/main.js.map', 'assets/style.css', '.hidden.js', 'node_modules/ignore.js', 'other/extra.js'];
  for (const file of files) { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), 'test'); }
  const options = { cwd: dir, absolute: true, nodir: true, dot: true, ignore: ['**/node_modules/**', '**/other/**'] };
  const expected = ['.hidden.js', 'assets/main.js', 'assets/main.js.map'].map((f) => path.join(dir, f)).sort();
  assert.deepEqual((await glob(['**/*.js', '**/*.js.map'], options)).sort(), expected);
  assert.deepEqual(globSync(['**/*.js', '**/*.js.map'], options).sort(), expected);
});
