import test from 'node:test';
import assert from 'node:assert/strict';
import { storefrontIdentity, localizeStorefrontLink, bridgeStorefrontLinks, createStorefrontRegistry } from '../server/store-api/storefront-links.mjs';
import { applyOverlays, registerOverlay } from '../server/store-api/overlays.mjs';

const store = { id: 1886435134, url: 'https://theme.selia-tech.com/ar/', username: 'dev-flormi3pb6t1cfo7' };
const identity = storefrontIdentity(store, store.id);
const ctx = { mode: 'live', storeId: String(store.id), apiPath: '/products' };
const settings = (value = store) => ({ status: 200, body: { data: { store: value } } });
const local = (value) => localizeStorefrontLink(value, identity);

test('custom domain product URL becomes a same-origin path, preserving slug, query and hash', () => {
  assert.equal(local('https://theme.selia-tech.com/ar/عطر/p1537808105?x=1#reviews'), '/ar/%D8%B9%D8%B7%D8%B1/p1537808105?x=1#reviews');
  assert.equal(local('//theme.selia-tech.com/en/item/p2'), '/en/item/p2');
  assert.equal(local('http://theme.selia-tech.com/ar/item/p2'), '/ar/item/p2');
  assert.equal(local('https://theme.selia-tech.com/dev-flormi3pb6t1cfo7/ar/item/p2'), '/ar/item/p2');
});

test('domain and store identity are data-driven, not tied to either test store', () => {
  const third = storefrontIdentity({ id: 777, url: 'https://shop.example.org/en/', username: 'another-store' }, '777');
  assert.equal(localizeStorefrontLink('https://shop.example.org/en/category/123', third), '/en/category/123');
  assert.equal(localizeStorefrontLink('https://theme.selia-tech.com/ar/item/p2', third), 'https://theme.selia-tech.com/ar/item/p2');
  assert.equal(storefrontIdentity(store, '777'), null);
  assert.equal(storefrontIdentity({ ...store, url: 'javascript:alert(1)' }, store.id), null);
});

test('shared demo host strips only the selected shop prefix in both language positions', () => {
  const demo = storefrontIdentity({ id: 123, url: 'https://demostore.salla.sa/ar/dev-selected/', username: 'dev-selected' }, '123');
  for (const path of ['/ar/dev-selected/item/p2', '/dev-selected/ar/item/p2']) {
    assert.equal(localizeStorefrontLink('https://demostore.salla.sa' + path, demo), '/ar/item/p2');
  }
  const other = 'https://demostore.salla.sa/ar/dev-other/item/p2';
  assert.equal(localizeStorefrontLink(other, demo), other);
});

for (const url of [
  'https://cdn.salla.sa/image.jpg', 'https://accounts.salla.com/auth/login',
  'https://api.salla.dev/store/v1/products', 'https://accounts.google.com/signin',
  'https://other-shop.example/ar/item/p2', 'https://theme.selia-tech.com.evil.test/ar/item/p2',
  'https://theme.selia-tech.com:444/ar/item/p2', 'https://user:secret@theme.selia-tech.com/ar/item/p2',
  'https://theme.selia-tech.com/image.jpg?width=100', 'https://theme.selia-tech.com/download.pdf',
  '/ar/item/p2', '#reviews', 'mailto:info@example.com', 'javascript:alert(1)',
  'https://theme.selia-tech.com\\@evil.test/ar/item/p2',
]) {
  test(`unrelated, asset or unsafe URL remains unchanged: ${url}`, () => assert.equal(local(url), url));
}

test('nested API URL fields are localized without rewriting descriptions, images or mutating cached bodies', () => {
  const url = 'https://theme.selia-tech.com/ar/item/p2';
  const input = { data: [{ url, category: { url }, display_all_url: url, description: url, image: { url: 'https://cdn.salla.sa/image.jpg' } }] };
  const copy = structuredClone(input);
  const output = bridgeStorefrontLinks(input, identity);
  assert.equal(output.data[0].url, '/ar/item/p2');
  assert.equal(output.data[0].category.url, '/ar/item/p2');
  assert.equal(output.data[0].display_all_url, '/ar/item/p2');
  assert.equal(output.data[0].description, url);
  assert.equal(output.data[0].image.url, input.data[0].image.url);
  assert.deepEqual(input, copy);
});

test('settings are captured before local origin rewrite; live login and API remain real', () => {
  const output = applyOverlays({ ...ctx, apiPath: '/store/settings', req: { headers: { host: 'localhost:5180' } } }, 200,
    { data: { store, login: { url: 'https://accounts.salla.com', mode: 'sessionless' } } });
  assert.equal(output.data.store.url, 'http://localhost:5180/ar');
  assert.equal(output.data.store.api, 'https://api.salla.dev/store/v1/');
  assert.equal(output.data.login.url, 'https://accounts.salla.com');
  const products = applyOverlays(ctx, 200, { data: [{ url: 'https://theme.selia-tech.com/ar/item/p2' }] });
  assert.equal(products.data[0].url, '/ar/item/p2');
  assert.equal(store.url, 'https://theme.selia-tech.com/ar/');
});

test('products-first discovery is deduplicated, cached and scoped by selected store and mode', async () => {
  const registry = createStorefrontRegistry();
  let calls = 0;
  const load = async () => { calls++; return settings(); };
  const [a, b] = await Promise.all([registry.resolve(ctx, 200, {}, load), registry.resolve(ctx, 200, {}, load)]);
  assert.equal(calls, 1); assert.deepEqual(a, identity); assert.equal(a, b);
  await registry.resolve(ctx, 200, {}, load); assert.equal(calls, 1);
  const next = { ...ctx, storeId: '777' };
  assert.equal(registry.get(next), null); assert.equal(registry.get({ ...ctx, mode: 'mock' }), null);
  const wrongStore = await registry.resolve(next, 200, {}, load);
  assert.equal(wrongStore, null); assert.equal(registry.get(next), null);
  assert.deepEqual(registry.get(ctx), identity);
});

test('failed discovery never guesses a hostname, and retries after recovery', async () => {
  const registry = createStorefrontRegistry();
  assert.equal(await registry.resolve(ctx, 200, {}, () => { throw new Error('offline'); }), null);
  assert.equal(await registry.resolve(ctx, 200, {}, () => ({ status: 403, body: settings().body })), null);
  assert.deepEqual(await registry.resolve(ctx, 200, {}, () => settings()), identity);
  const empty = createStorefrontRegistry();
  await empty.resolve(ctx, 404, {}, () => { throw new Error('should not run'); });
  assert.equal(await empty.resolve({ ...ctx, apiPath: '/store/settings' }, 200, {}, () => { throw new Error('recursive lookup'); }), null);
});

test('late store-A discovery cannot supply store-B, or overwrite fresher A settings', async () => {
  const registry = createStorefrontRegistry();
  let release;
  const pending = registry.resolve(ctx, 200, {}, () => new Promise(resolve => { release = resolve; }));
  await Promise.resolve();
  const newer = { ...store, url: 'https://new-domain.example/ar/' };
  registry.remember({ ...ctx, apiPath: '/store/settings' }, 200, settings(newer).body);
  release(settings());
  assert.equal((await pending).host, 'new-domain.example');
  assert.equal(registry.get({ ...ctx, storeId: '999' }), null);
});

test('editor saved/draft overlay links are bridged after overlays too', () => {
  registerOverlay((context, status, body) => context.apiPath === '/test/editor-links'
    ? { ...body, data: [{ url: 'https://theme.selia-tech.com/ar/item/p2' }] } : body);
  const output = applyOverlays({ ...ctx, apiPath: '/test/editor-links', storefront: identity }, 200, {});
  assert.equal(output.data[0].url, '/ar/item/p2');
});

test('same-host service and extensionless media URLs are not navigation links', () => {
  const url = 'https://theme.selia-tech.com/resource?id=1';
  const body = { image: { url }, login: { url }, checkout_url: url, payment_url: url,
    callback_url: url, api_url: url, url: 'https://theme.selia-tech.com/ar/item/p2' };
  const output = bridgeStorefrontLinks(body, identity);
  assert.deepEqual(output, { ...body, url: '/ar/item/p2' });
});

test('Studio anchor adapter covers initial, injected, updated and immediately-clicked links', async () => {
  const { installStudioNavigation } = await import('../client/navigation.js');
  let notify, disconnected = false, selected = identity;
  const listeners = new Map();
  const anchor = (href, download = false) => ({
    href, matches: () => true, querySelectorAll: () => [], closest() { return this; },
    hasAttribute: (name) => name === 'download' && download,
    getAttribute() { return this.href; }, setAttribute(name, value) { this.href = value; },
  });
  const initial = anchor('https://theme.selia-tech.com/ar/item/p2');
  const doc = { querySelectorAll: () => [initial],
    addEventListener: (key, fn) => listeners.set(key, fn), removeEventListener: (key) => listeners.delete(key) };
  const target = { document: doc,
    MutationObserver: class { constructor(fn) { notify = fn; } observe() {} disconnect() { disconnected = true; } },
    addEventListener: (key, fn) => listeners.set(key, fn), removeEventListener: (key) => listeners.delete(key) };
  const stop = installStudioNavigation({ target, getIdentity: () => selected });
  assert.equal(initial.href, '/ar/item/p2');
  const inserted = anchor('https://theme.selia-tech.com/ar/item/p3');
  notify([{ type: 'childList', addedNodes: [inserted] }]); assert.equal(inserted.href, '/ar/item/p3');
  inserted.href = 'https://theme.selia-tech.com/en/item/p4';
  notify([{ type: 'attributes', target: inserted }]); assert.equal(inserted.href, '/en/item/p4');
  const immediate = anchor('https://theme.selia-tech.com/ar/item/p5');
  listeners.get('auxclick')({ target: immediate }); assert.equal(immediate.href, '/ar/item/p5');
  const download = anchor('https://theme.selia-tech.com/ar/item/p6', true);
  listeners.get('click')({ target: download }); assert.ok(download.href.startsWith('https://'));
  const external = anchor('https://accounts.salla.com/auth');
  listeners.get('click')({ target: external }); assert.equal(external.href, 'https://accounts.salla.com/auth');
  selected = null;
  const unknown = anchor('https://theme.selia-tech.com/ar/item/p7');
  listeners.get('click')({ target: unknown }); assert.ok(unknown.href.startsWith('https://'));
  stop(); assert.equal(disconnected, true); assert.equal(listeners.size, 0);
});
