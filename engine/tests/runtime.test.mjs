import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { installStudioTransport } from '../client/transport.js';
import { installStudioRouterLifecycle } from '../client/router-lifecycle.js';
import { handleRecommendations, isRecommendationsRequest } from '../server/recommendations-api.mjs';

const ORIGIN = 'http://studio.test:5180';
function transport(mode = 'live') {
  const calls = [];
  const state = { mode };
  const target = {
    fetch: async (request) => { calls.push(request); return Response.json({ forwarded: true }); },
    navigator: { sendBeacon: (...args) => { calls.push(args); return true; } },
  };
  const blocked = [];
  const restore = installStudioTransport({ target, origin: ORIGIN, getMode: () => state.mode, getDraft: () => 'qa_draft_1234567890', onBlocked: (x) => blocked.push(x) });
  return { target, calls, state, blocked, restore };
}
for (const mode of ['live', 'record']) {
  test(`${mode}: POST body, auth, credentials and AbortSignal survive rewriting`, async () => {
    const { target, calls, blocked } = transport(mode);
    const abort = new AbortController();
    await target.fetch('https://api.salla.dev/store/v1/products/search?q=chair', {
      method: 'POST', body: JSON.stringify({ query: 'chair' }), credentials: 'include', signal: abort.signal,
      headers: { authorization: 'Bearer test-only', 'content-type': 'application/json' },
    });
    assert.equal(calls.length, 1); const request = calls[0];
    assert.equal(request.url, `${ORIGIN}/store/v1/products/search?q=chair`);
    assert.equal(request.method, 'POST');
    assert.equal(await request.text(), '{"query":"chair"}');
    assert.equal(request.headers.get('authorization'), 'Bearer test-only');
    assert.equal(request.headers.get('x-studio-draft'), 'qa_draft_1234567890');
    assert.equal(request.credentials, 'include'); abort.abort(); assert.equal(request.signal.aborted, true);
    assert.equal(blocked.length, 0);
  });
  test(`${mode}: external Salla fetch and beacon are not silently blocked`, async () => {
    const { target, calls } = transport(mode);
    await target.fetch('https://st.salla.dev/api/s/track', { method: 'POST', body: '{}' });
    assert.equal(calls.length, 1);
    assert.equal(target.navigator.sendBeacon('https://st.salla.dev/api/s/track', '{}'), true);
    assert.equal(calls.length, 2);
  });
}
test('mock: explicit 409, no fake success, no upstream write and no secret query logging', async () => {
  const { target, calls, blocked } = transport('mock');
  const response = await target.fetch('https://api.salla.dev/store/v1/cart?token=secret', { method: 'POST', body: '{}' });
  assert.equal(response.status, 409); assert.equal(response.ok, false);
  assert.equal((await response.json()).error.code, 'STUDIO_MOCK_EXTERNAL_WRITE');
  assert.equal(calls.length, 0); assert.equal(blocked[0].url.includes('secret'), false);
  assert.equal(target.navigator.sendBeacon('https://st.salla.dev/track', '{}'), false);
});
test('mock: local simulation writes remain available', async () => {
  const { target, calls } = transport('mock');
  await target.fetch('/store/v1/cart', { method: 'POST', body: '{}' });
  assert.equal(calls.length, 1); assert.equal(calls[0].url, `${ORIGIN}/store/v1/cart`);
});
test('mode changes apply to existing adapter without reinstallation', async () => {
  const { target, calls, state } = transport('mock');
  assert.equal((await target.fetch('https://api.salla.dev/store/v1/cart', { method: 'POST' })).status, 409);
  state.mode = 'live';
  assert.equal((await target.fetch('https://api.salla.dev/store/v1/cart', { method: 'POST' })).status, 200);
  assert.equal(calls.length, 1);
});
for (const url of ['https://api.salla.dev.evil.test/store/v1/x', 'https://api.salla.dev/store/v10/x', 'https://api.salla.dev/recommendations/v10/x']) {
  test(`do not rewrite lookalike URL: ${url}`, async () => {
    const { target, calls } = transport(); await target.fetch(url);
    assert.equal(calls[0].url, url); assert.equal(calls[0].headers.has('x-studio-draft'), false);
  });
}
test('recommendations GET uses same-origin proxy and preserves query', async () => {
  const { target, calls } = transport(); await target.fetch(new URL('https://api.salla.dev/recommendations/v1/items?limit=3'));
  assert.equal(calls[0].url, `${ORIGIN}/recommendations/v1/items?limit=3`);
  assert.equal(calls[0].headers.has('x-studio-draft'), false);
});
test('Request inputs and init overrides retain standard fetch semantics', async () => {
  const { target, calls } = transport();
  await target.fetch(new Request('https://api.salla.dev/store/v1/products', { headers: { currency: 'SAR' } }), { headers: { currency: 'USD' } });
  assert.equal(calls[0].headers.get('currency'), 'USD');
});
test('invalid Request input rejects rather than bypassing policy', async () => {
  const { target, calls } = transport();
  await assert.rejects(target.fetch('/store/v1/cart', { method: 'GET', body: 'invalid' }));
  assert.equal(calls.length, 0);
});
function routerFixture() {
  const target = new EventTarget(); const handlers = new Map(); const calls = [];
  const router = {
    subscribe(name, callback) { handlers.set(name, callback); return () => handlers.delete(name); },
    navigate: async (...args) => { calls.push(['navigate', ...args]); return 'navigated'; },
    invalidate: async (...args) => { calls.push(['invalidate', ...args]); return 'invalidated'; },
  };
  installStudioRouterLifecycle(router, target);
  return { target, router, handlers, calls };
}
test('navigation and invalidation wait for router AND page hydration, without a timer delay', async () => {
  const { target, router, handlers, calls } = routerFixture();
  const a = router.navigate({ href: '/ar/cart' }); const b = router.invalidate();
  await Promise.resolve(); assert.equal(calls.length, 0);
  handlers.get('onRendered')(); await Promise.resolve(); assert.equal(calls.length, 0);
  target.__STUDIO_ROUTER_LIFECYCLE__.markHydrated();
  assert.equal(await a, 'navigated'); assert.equal(await b, 'invalidated');
  assert.equal(target.__STUDIO_ROUTER_LIFECYCLE__.status, 'ready'); assert.equal(calls.length, 2);
});
test('page hydration may precede router acknowledgement; installation is idempotent', async () => {
  const { target, router, handlers, calls } = routerFixture();
  const navigate = router.navigate; installStudioRouterLifecycle(router, target); assert.equal(router.navigate, navigate);
  target.__STUDIO_ROUTER_LIFECYCLE__.markHydrated();
  const pending = router.navigate({ href: '/en' }); await Promise.resolve(); assert.equal(calls.length, 0);
  handlers.get('onRendered')(); await pending; assert.equal(calls.length, 1);
});
async function proxy(t, options = {}) {
  const server = http.createServer((req, res) => void handleRecommendations(req, res, new URL(req.url, 'http://test.local'), {
    config: { mode: 'live', storeId: '1510890315' }, ...options,
  }));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}
test('recommendations: upstream status/body are preserved; cookies and internal headers are stripped', async (t) => {
  let captured;
  const base = await proxy(t, { fetchImpl: async (url, init) => { captured = { url, init }; return Response.json({ error: 'not enabled' }, { status: 403 }); } });
  const r = await fetch(base + '/recommendations/v1/items?q=chair', { headers: { authorization: 'Bearer test-only', cookie: 'private=1', 'x-studio-draft': 'private' } });
  assert.equal(r.status, 403); assert.deepEqual(await r.json(), { error: 'not enabled' });
  assert.equal(r.headers.get('x-studio-source'), 'live');
  assert.equal(String(captured.url), 'https://api.salla.dev/recommendations/v1/items?q=chair');
  assert.equal(captured.init.headers.authorization, 'Bearer test-only');
  assert.equal(captured.init.headers.cookie, undefined); assert.equal(captured.init.headers['x-studio-draft'], undefined);
  assert.equal(captured.init.redirect, 'manual');
});
test('recommendations: mock is explicitly marked and never calls upstream', async (t) => {
  const base = await proxy(t, { config: { mode: 'mock', storeId: '1510890315' }, fetchImpl: () => { throw new Error('must not run'); } });
  const r = await fetch(base + '/recommendations/v1/items');
  assert.equal(r.headers.get('x-studio-source'), 'mock'); assert.deepEqual((await r.json()).data, []);
});
test('recommendations: network error is 502, not successful empty data', async (t) => {
  const base = await proxy(t, { fetchImpl: async () => { throw new Error('offline'); } });
  const r = await fetch(base + '/recommendations/v1/items'); assert.equal(r.status, 502); assert.equal((await r.json()).success, false);
});
test('recommendations: timeout is 504', async (t) => {
  const base = await proxy(t, { timeoutMs: 20, fetchImpl: async (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) });
  assert.equal((await fetch(base + '/recommendations/v1/items')).status, 504);
});
test('recommendations: unsupported methods are 405 and OPTIONS is 204', async (t) => {
  const base = await proxy(t, { fetchImpl: () => { throw new Error('must not run'); } });
  assert.equal((await fetch(base + '/recommendations/v1/items', { method: 'DELETE' })).status, 405);
  assert.equal((await fetch(base + '/recommendations/v1/items', { method: 'OPTIONS' })).status, 204);
});
test('recommendations: POST body reaches upstream unchanged', async (t) => {
  const base = await proxy(t, { fetchImpl: async (_, init) => Response.json({ body: init.body.toString(), method: init.method }) });
  const r = await fetch(base + '/recommendations/v1/items', { method: 'POST', body: '{"product":1}' });
  assert.deepEqual(await r.json(), { body: '{"product":1}', method: 'POST' });
});
test('recommendations: excessive body returns readable 413 instead of resetting socket', async (t) => {
  const base = await proxy(t, { fetchImpl: () => { throw new Error('must not run'); } });
  const r = await fetch(base + '/recommendations/v1/items', { method: 'POST', body: 'a'.repeat(2 * 1024 * 1024 + 1) });
  assert.equal(r.status, 413); assert.match((await r.json()).error, /exceeds/);
});
test('recommendations routing is segment-aware', () => {
  assert.equal(isRecommendationsRequest('/recommendations/v1'), true);
  assert.equal(isRecommendationsRequest('/recommendations/v1/items'), true);
  assert.equal(isRecommendationsRequest('/recommendations/v10/items'), false);
});

test('transport: rewritten uploads are buffered and excessive bodies never forwarded', async () => {
  const { target, calls } = transport();
  await assert.rejects(target.fetch('https://api.salla.dev/store/v1/test', {
    method: 'POST', body: new Uint8Array(2 * 1024 * 1024 + 1),
  }), /exceeds 2 MiB/);
  assert.equal(calls.length, 0);
});

test('hydration plugin decorates theme and engine routes, not production or arbitrary modules', async () => {
  const { studioHydrationPlugin } = await import('../server/hydration-plugin.mjs');
  const { THEME_ROOT } = await import('../server/config.mjs');
  const plugin = studioHydrationPlugin();
  const code = `export const Route = createFileRoute('/{-$locale}/cart')({component: Cart, loader: load});`;
  assert.equal(plugin.apply, 'serve');
  assert.match(plugin.transform(code, `${THEME_ROOT}/app/routes/cart.tsx`).code, /__withStudioPageHydration\(Cart, "\/\{-\$locale\}\/cart"\)/);
  assert.match(plugin.transform(code, `${THEME_ROOT}/node_modules/@salla.sa/twilight-theme-engine/.twilight/cart.tsx`).code, /__withStudioPageHydration\(Cart,/);
  assert.equal(plugin.transform(code, `${THEME_ROOT}/app/components/cart.tsx`), null);
  assert.equal(plugin.transform('const component = Cart;', `${THEME_ROOT}/app/routes/cart.tsx`), null);
});

test('transport: abort while buffering a streaming upload cancels it without forwarding', async () => {
  const { target, calls } = transport();
  const controller = new AbortController();
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  const pending = target.fetch('https://api.salla.dev/store/v1/test', {
    method: 'POST', body, duplex: 'half', signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(cancelled, true);
  assert.equal(calls.length, 0);
});
