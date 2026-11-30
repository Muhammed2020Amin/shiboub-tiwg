import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { simulationCookiePolicy } from '../server/cookie-policy.mjs';
import { patchTestimonialsSsrPlugin, patchLazyRenderFallbackPlugin, patchDeferredHydrationFallbackPlugin } from '../server/vite-host.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('example environment stays local and contains no duplicate active keys', () => {
  const source = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  const keys = [...source.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);
  assert.equal(keys.length, new Set(keys).size, 'duplicate environment assignments');
  const env = { ...process.env };
  for (const k of keys) delete env[k];
  delete env.STUDIO_ABC_ORIGIN;
  const actual = JSON.parse(execFileSync(process.execPath, ['--env-file=.env.example', '-e',
    'console.log(JSON.stringify({host:process.env.HOST,port:process.env.PORT,hosts:process.env.STUDIO_ALLOWED_HOSTS,cross:process.env.STUDIO_COOKIE_CROSS_SITE,abc:process.env.STUDIO_ABC_ORIGIN||""}))'], { cwd: root, env, encoding: 'utf8' }));
  assert.deepEqual(actual, { host: '127.0.0.1', port: '5180', hosts: 'localhost', cross: '0', abc: '' });
});

test('cookie policy: HTTPS is Secure but cross-site requires explicit opt-in', () => {
  for (const crossSite of [false, true]) {
    assert.equal(simulationCookiePolicy({ headers: {} }, crossSite), 'Lax');
    assert.equal(simulationCookiePolicy({ headers: { 'x-forwarded-proto': 'http' } }, crossSite), 'Lax');
    for (const req of [
      { headers: { 'x-forwarded-proto': 'https' } },
      { headers: { 'x-forwarded-proto': 'https, http' } },
      { headers: { origin: 'https://ordinary.example' } },
      { headers: { referer: 'https://ordinary.example/page' } },
      { headers: {}, socket: { encrypted: true } },
    ]) assert.equal(simulationCookiePolicy(req, crossSite), crossSite ? 'None; Secure' : 'Lax; Secure');
  }
  const previous = process.env.STUDIO_COOKIE_CROSS_SITE;
  try {
    for (const value of ['', '0', 'true', '1']) {
      process.env.STUDIO_COOKIE_CROSS_SITE = value;
      assert.equal(simulationCookiePolicy({ headers: { 'x-forwarded-proto': 'https' } }), value === '1' ? 'None; Secure' : 'Lax; Secure');
    }
  } finally {
    if (previous === undefined) delete process.env.STUDIO_COOKIE_CROSS_SITE;
    else process.env.STUDIO_COOKIE_CROSS_SITE = previous;
  }
});

const specs = [
  { plugin: patchTestimonialsSsrPlugin, pkg: 'twilight-theme-engine', prefix: 'TestimonialsPage-', marker: 'if (typeof window === "undefined") return "latest";\n    ' },
  { plugin: patchLazyRenderFallbackPlugin, pkg: 'twilight-theme-engine', prefix: 'RenderWhenVisible-', marker: 'studioLazyTimer' },
  { plugin: patchDeferredHydrationFallbackPlugin, pkg: 'twilight-components-react', prefix: 'HydrationBoundary', marker: 'studioHydrationTimer' },
];
for (const spec of specs) test(`installed package patch contract: ${spec.prefix}`, () => {
  const base = fs.realpathSync(path.join(root, 'node_modules/@salla.sa', spec.pkg));
  const dist = path.join(base, 'dist');
  const files = fs.readdirSync(dist, { recursive: true }).filter((f) => path.basename(f).startsWith(spec.prefix) && f.endsWith('.js'));
  assert.equal(files.length, 1, 'package layout changed; review patch target');
  const id = path.join(dist, files[0]);
  let code = fs.readFileSync(id, 'utf8');
  // Startup may already have patched the installed HydrationBoundary. Undo only
  // our exact two inserted lines in memory; never modify the package during tests.
  if (spec.prefix === 'HydrationBoundary') code = code.replace(
    '        var studioHydrationTimer = setTimeout(function () { setShouldHydrate(true); }, 3e3);\n        return function () { clearTimeout(studioHydrationTimer); };\n', '');
  const plugin = spec.plugin();
  const result = plugin.transform(code, id);
  assert.ok(result?.code, 'patch no longer matches installed package: review before accepting an upgrade');
  assert.ok(result.code.includes(spec.marker));
  assert.equal(plugin.transform(code, '/unrelated/Component.js'), null, 'must not patch unrelated files');
  assert.equal(plugin.transform(result.code, id), null, 'must be idempotent');
  assert.ok(plugin.transform(code, id + '?v=contract'), 'Vite query suffix must be supported');
});
