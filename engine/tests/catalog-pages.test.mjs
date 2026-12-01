import './support/editor-imports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { collectCatalogPages, catalogRoute, catalogRows } from '../client/catalog-pages.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const product = (id) => ({ id, name: `Product ${id}` });
const page = (ids, next = null) => ({ success: true, data: ids.map(product), cursor: { next } });

test('all cursor pages, encoded cursors and duplicates are collected exactly once', async () => {
  const calls = [], progress = [];
  const result = await collectCatalogPages({ route: 'products?per_page=30', kind: 'products', onProgress: (p) => progress.push(p), read: async (route) => {
    calls.push(route);
    return calls.length === 1 ? page([1, 2], 'https://api.salla.dev/store/v1/products?per_page=30&cursor=a%2Bb%3D&page=2')
      : calls.length === 2 ? page([2, 3], '?per_page=30&page=3') : page([4]);
  } });
  assert.deepEqual(result.map((p) => p.id), [1, 2, 3, 4]);
  assert.equal(calls[1], 'products?per_page=30&cursor=a%2Bb%3D&page=2');
  assert.deepEqual(progress.at(-1), { pages: 3, count: 4, hasNext: false });
});

test('page metadata works for nested arrays and id_ categories flatten and deduplicate safely', async () => {
  let n = 0;
  const result = await collectCatalogPages({ route: 'categories', kind: 'categories', read: async (route) => {
    n++; if (n === 2) assert.equal(route, 'categories?page=2');
    return { data: { categories: n === 1 ? [{ id_: 1, children: [{ id_: 2 }] }] : [{ id_: 2 }, { id_: 3 }] }, pagination: { current_page: n, total_pages: 2 } };
  } });
  assert.deepEqual(result.map((row) => row.id), [1, 2, 3]);
  assert.throws(() => catalogRows({ data: 'invalid' }, 'products'), /شكل/);
});

for (const next of ['https://evil.test/store/v1/products?page=2', '//evil.test/store/v1/products', 'https://api.salla.dev.evil.test/store/v1/products', 'https://api.salla.dev:444/store/v1/products', 'https://x:y@api.salla.dev/store/v1/products', '/store/v1/auth/user', '/store/v1/products/77', 'javascript:alert(1)', '/store/v1/products#top', '/store/v1/products\\evil']) {
  test(`next-page URL does not allow unsafe/external/other-endpoint destination: ${next}`, () => {
    assert.throws(() => catalogRoute(next, 'products?per_page=30'));
  });
}

test('loops, page/item safety limits, missing full-page metadata, failed pages and language changes reject instead of returning partial success', async () => {
  const read = async () => page([1], '?per_page=30');
  await assert.rejects(() => collectCatalogPages({ route: 'products?per_page=30', kind: 'products', read }), /تكررت/);
  await assert.rejects(() => collectCatalogPages({ route: 'products', kind: 'products', maxPages: 1, read: async () => page([1], '?page=2') }), /حد صفحات/);
  await assert.rejects(() => collectCatalogPages({ route: 'products', kind: 'products', maxItems: 1, read: async () => page([1, 2]) }), /حد عناصر/);
  await assert.rejects(() => collectCatalogPages({ route: 'products?per_page=1', kind: 'products', read: async () => ({ data: [product(1)] }) }), /اكتمال/);
  await assert.rejects(() => collectCatalogPages({ route: 'products', kind: 'products', read: async () => ({ success: false, data: [] }) }), /تعذر/);
  await assert.rejects(() => collectCatalogPages({ route: 'products', kind: 'products', lang: 'fr', read: async () => page([1], '?lang=en&page=2') }), /لغة/);
  await assert.rejects(() => collectCatalogPages({ route: 'products', kind: 'products', read: async () => ({ data: [], pagination: { current_page: 0, total_pages: 5 } }) }), /ترقيم/);
});

test('empty/unpaginated catalogs are terminal; late context changes stop further requests', async () => {
  assert.deepEqual(await collectCatalogPages({ route: 'brands', kind: 'brands', read: async () => ({ data: [] }) }), []);
  let current = true, calls = 0;
  await assert.rejects(() => collectCatalogPages({ route: 'products', kind: 'products', assertCurrent: () => { if (!current) throw new Error('stale'); }, read: async () => { calls++; current = false; return page([1], '?page=2'); } }), /stale/);
  assert.equal(calls, 1);
});

test('strict catalog fixtures cannot replay page one for another cursor/filter/page-size/language or use legacy recordings', async (t) => {
  const root = fileURLToPath(new URL('../', import.meta.url)), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-catalog-fixtures-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['server', 'client']) fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const load = (p) => import(pathToFileURL(path.join(dir, 'server', p)).href);
  const config = await load('config.mjs'); config.saveStudioConfig({ store_id: '111', mode: 'mock' });
  const fx = await load('store-api/fixtures.mjs');
  const request = { method: 'GET', path: '/products', lang: 'fr', scope: JSON.stringify(['111', '', '', '', '', '', 'engine']), query: 'per_page=30' };
  fx.saveFixture(request, 200, page([1]));
  fx.saveFixture({ ...request, scope: undefined, query: 'page=2&per_page=30' }, 200, page([99]));
  assert.ok(fx.findFixture({ ...request, query: 'lang=fr&per_page=30' }, { strictCatalog: true }));
  for (const change of [{ query: 'page=2&per_page=30' }, { query: 'per_page=10' }, { query: 'cursor=abc&per_page=30' }, { query: 'source=offers&per_page=30' }, { lang: 'en' }, { scope: request.scope.replace('111', '222') }]) {
    assert.equal(fx.findFixture({ ...request, ...change }, { strictCatalog: true, allowLegacy: true }), null);
  }
  assert.ok(fx.findFixture({ ...request, query: 'page=2' }), 'existing non-catalog preview compatibility is unchanged');
});

test('actual editor loader pins store/language on every page, evicts failures, and rejects late results after cache invalidation', async (t) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('', { url: 'http://localhost:5180/editor/' });
  const before = { document: globalThis.document, fetch: globalThis.fetch };
  globalThis.document = dom.window.document;
  t.after(() => { Object.assign(globalThis, before); dom.window.close(); });
  const { ED } = await import('../editor/js/core.js'), fields = await import('../editor/js/fields.js');
  ED.storeId = '111'; ED.lang = 'fr'; fields.clearEntityCache();
  const calls = [];
  globalThis.fetch = async (route, options) => {
    calls.push({ route, options });
    return Response.json(calls.length === 1 ? page([1], 'https://api.salla.dev/store/v1/products?per_page=30&page=2') : page([2]));
  };
  const rows = await fields.loadEntities('products'); assert.equal(rows.length, 2);
  assert.equal(calls[1].route, '/store/v1/products?per_page=30&page=2');
  for (const { options } of calls) { assert.equal(options.headers['x-studio-store'], '111'); assert.equal(options.headers.lang, 'fr'); assert.equal(options.headers['x-studio-catalog'], '1'); }
  assert.equal(await fields.loadEntities('products'), rows); assert.equal(calls.length, 2);
  fields.clearEntityCache(); let resolve;
  globalThis.fetch = () => new Promise((r) => { resolve = r; });
  const old = fields.loadEntities('products'); fields.clearEntityCache();
  globalThis.fetch = async () => Response.json(page([3]));
  const fresh = fields.loadEntities('products'); resolve(Response.json(page([4])));
  await assert.rejects(() => old, /سياق/);
  assert.equal(await fields.loadEntities('products'), await fresh, 'late rejection must not evict the new cache entry');
  fields.clearEntityCache();
  globalThis.fetch = async () => new Response('{}', { status: 503 });
  await assert.rejects(() => fields.loadEntities('products'), /503/);
  globalThis.fetch = async () => Response.json(page([5])); assert.equal((await fields.loadEntities('products'))[0].id, 5);
  fields.clearEntityCache();
  globalThis.fetch = () => new Promise((r) => { resolve = r; });
  const stale = fields.loadEntities('products'); ED.storeId = '222'; resolve(Response.json(page([1], '?page=2')));
  await assert.rejects(() => stale, /سياق/);
});
