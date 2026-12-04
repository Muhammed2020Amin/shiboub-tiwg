#!/usr/bin/env node
// Exercise the actual production bundle, not just Studio's different entry.
// All fetches are replaced INSIDE THIS TEST PROCESS: no live requests or writes.
// Build first, then:
// node engine/scripts/initial-http-status-check.mjs [path/to/dist/server/index.js]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtures = path.join(root, 'engine/data/fixtures');
let storeId;
for (const name of fs.readdirSync(fixtures).sort().filter(name => name.includes('store_settings'))) {
  const fixture = JSON.parse(fs.readFileSync(path.join(fixtures, name), 'utf8'));
  storeId = fixture.body?.data?.store?.id;
  if (storeId) break;
}
assert.ok(storeId, 'A settings fixture is required; no configured/live store is used');
const bundle = path.resolve(process.argv[2] || path.join(root, 'dist/server/index.js'));
assert.ok(fs.existsSync(bundle), 'Build the production bundle first');
const nativeFetch = globalThis.fetch;
const previousStore = process.env.VITE_STORE_DOMAIN;
let fault = 503;
let settingsReads = 0;

try {
  process.env.VITE_STORE_DOMAIN = String(storeId);
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const settings = new URL(url).pathname.endsWith('/store/settings');
    if (settings) {
      settingsReads++;
      if (fault === 'network') throw new TypeError('Failed to fetch');
      if (fault === 'timeout') {
        const signal = init?.signal || input?.signal;
        await new Promise((resolve, reject) => {
          const fail = () => {
            clearTimeout(timer);
            reject(signal.reason || new DOMException('Aborted', 'AbortError'));
          };
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', fail);
            resolve();
          }, 9000);
          if (signal?.aborted) fail();
          else signal?.addEventListener('abort', fail, { once: true });
        });
      }
    }
    return new Response(JSON.stringify(settings
      ? { error: 'Controlled production settings failure' }
      : { status: 200, success: true, data: [] }), {
      status: settings ? (typeof fault === 'number' ? fault : 503) : 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const { default: worker } = await import(pathToFileURL(bundle).href);
  let passed = 0;
  for (const test of [
    { fault: 503 }, { fault: 502 }, { fault: 504 },
    { fault: 'network' }, { fault: 'timeout' },
    { fault: 401, expected: 500 }, { fault: 403, expected: 500 },
    { fault: 404, expected: 500 }, { fault: 410, expected: 410 },
    { fault: 422, expected: 500 }, { fault: 500, expected: 500 },
    { fault: 503, bot: true }, { fault: 503, method: 'HEAD' },
  ]) {
    fault = test.fault;
    const before = settingsReads;
    const request = new Request(`http://localhost/ar?storeId=${storeId}`, {
      method: test.method || 'GET', headers: test.bot ? { 'user-agent': 'Googlebot' } : {},
    });
    const response = await worker.fetch(request);
    const html = await response.text();
    assert.equal(response.status, test.expected || 503);
    assert.ok(settingsReads > before, 'The settings failure must actually be exercised');
    if (request.method === 'HEAD') assert.equal(html, '');
    else assert.equal(html.includes('data-testid="connection-retry"'), test.expected === undefined);
    if (test.expected === undefined) assert.equal(response.headers.get('cache-control'), 'no-store');
    passed++;
    console.log(JSON.stringify({ test: fault, method: request.method, bot: !!test.bot, status: response.status, ok: true }));
  }
  console.log(JSON.stringify({ passed, externalNetworkUsed: false, configurationWrites: false }));
} finally {
  globalThis.fetch = nativeFetch;
  if (previousStore === undefined) delete process.env.VITE_STORE_DOMAIN;
  else process.env.VITE_STORE_DOMAIN = previousStore;
}
