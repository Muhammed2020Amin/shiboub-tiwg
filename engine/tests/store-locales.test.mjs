import './support/editor-imports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ENGINE_LOCALES, storeLanguages, pickStoreLocale, localeInPath, withLocale, localeDirection, localizedText } from '../client/locales.js';
import { storefrontIdentity, localizeStorefrontLink } from '../server/store-api/storefront-links.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-locales-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['server', 'client']) fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  const load = (name) => import(pathToFileURL(path.join(dir, 'server', name)).href);
  const config = await load('config.mjs'); config.saveStudioConfig({ store_id: '111', mode: 'mock' });
  return { dir, load, config };
}

test('central locale routing contract matches the installed official engine rather than two merchant languages', async () => {
  const { SUPPORTED_LOCALES, RTL_LOCALES } = await import('@salla.sa/twilight-theme-engine/i18n');
  assert.deepEqual([...ENGINE_LOCALES], SUPPORTED_LOCALES);
  assert.deepEqual(ENGINE_LOCALES.filter((code) => localeDirection(code) === 'rtl'), RTL_LOCALES);
});

test('actual object-shaped language settings, arrays, disabled rows and unsupported locales are represented honestly', () => {
  const rows = storeLanguages({ FR: { code: 'fr', name: 'Français' }, FA: { code: 'fa', name: 'فارسی', is_rtl: true },
    AR: { code: 'ar', enabled: false }, XX: { code: 'xx', name: 'Unimplemented' } });
  assert.deepEqual(rows.map((row) => row.code), ['fr', 'fa', 'xx']);
  assert.equal(rows[1].dir, 'rtl'); assert.equal(rows[2].supported, false);
  assert.equal(storeLanguages(['fr', { iso_code: 'ur' }, 'fr', '../en']).length, 2);
  assert.deepEqual(storeLanguages(null), []); assert.equal(pickStoreLocale(rows, 'en'), 'fr');
  assert.equal(pickStoreLocale(rows, 'fa'), 'fa'); assert.equal(pickStoreLocale([], 'de'), 'de');
  assert.equal(localeDirection('ur'), 'rtl'); assert.equal(localeDirection('fr'), 'ltr');
});

test('language switching preserves every search param, duplicate filter, encoded value, intended_to and hash', () => {
  const value = '/dev-someuser/en/products?source=offers&q=a%26b&filter=red&filter=blue&intended_to=%2Fen%2Fcart#reviews';
  assert.equal(withLocale(value, 'fr'), '/fr/products?source=offers&q=a%26b&filter=red&filter=blue&intended_to=%2Fen%2Fcart#reviews');
  assert.equal(withLocale('/en?x=1#top', 'fa'), '/fa?x=1#top');
  assert.equal(localeInPath('/dev-someuser/fr?x=1'), 'fr');
  assert.equal(localeInPath('/fa/x/p77'), 'fa');
  assert.equal(withLocale('https://evil.test/fr', 'fr'), null);
  assert.equal(withLocale('//evil.test/fr', 'fr'), null);
  assert.equal(withLocale('/\\evil.test/fr', 'fr'), null);
  assert.equal(withLocale('/ar', 'xx'), null);
});

test('selected storefront identity strips third-language prefixes without bridging another shop', () => {
  const identity = storefrontIdentity({ id: 111, url: 'https://shop.example/fr/', username: 'my-shop' }, '111');
  assert.deepEqual(identity.base, []);
  assert.equal(localizeStorefrontLink('https://shop.example/fa/item/p77?q=1#reviews', identity), '/fa/item/p77?q=1#reviews');
  const shared = storefrontIdentity({ id: 111, url: 'https://shared.example/fr/my-shop', username: 'my-shop' }, '111');
  assert.equal(localizeStorefrontLink('https://shared.example/fr/my-shop/item/p77', shared), '/fr/item/p77');
  assert.equal(localizeStorefrontLink('https://shared.example/fr/other-shop/item/p77', shared), 'https://shared.example/fr/other-shop/item/p77');
});

test('localized fields support third languages and intentionally empty translations without reinterpreting normal objects', () => {
  assert.equal(localizedText({ ar: 'عربي', fr: 'Bonjour', fa: 'سلام' }, 'fr'), 'Bonjour');
  assert.equal(localizedText({ ar: 'عربي', fr: '' }, 'fr'), '');
  const object = { url: '/foo', title: 'Not a language map' };
  assert.equal(localizedText(object, 'fr'), object);
});

test('saved menus validate, normalize, reload and overlay arbitrary valid language keys without dropping old translations', async (t) => {
  const { load } = await setup(t), state = await load('theme-state.mjs');
  const input = { menus: { header: { fr: [{ id: 'one', title: 'Bonjour', url: '/fr' }], fa: [{ id: 'two', title: 'سلام', url: '/fa' }] }, footer: {} } };
  state.validateState(input); state.saveState(input, { storeId: '111' });
  const { menusOverlay } = await load('store-api/theme-overlay.mjs');
  const response = { data: [{ title: 'Original' }] };
  const ctx = { storeId: '111', req: { headers: {} }, apiPath: '/menus/header', url: new URL('http://localhost/menus/header?lang=fr'), lang: 'fr' };
  assert.equal(menusOverlay(ctx, 200, response).data[0].title, 'Bonjour');
  assert.equal(state.loadSaved('111').menus.header.fa[0].title, 'سلام');
  assert.equal(state.loadSaved('222').menus.header.fr, undefined);
  assert.throws(() => state.validateState({ menus: { header: { '../fr': [] } } }), { statusCode: 400 });
  assert.throws(() => state.validateState({ menus: { header: { constructor: [] } } }), { statusCode: 400 });
});

test('editor store-info reads object languages with captured store headers; failed identity never invents ar/en', async (t) => {
  const { load } = await setup(t), { storeInfo } = await load('editor-extras.mjs');
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push(options.headers);
    return Response.json({ data: { store: { id: 111, url: 'https://shop.example/fr' }, languages: { FR: { code: 'fr', name: 'Français' }, FA: { code: 'fa', name: 'فارسی' } } } });
  };
  const info = await storeInfo('fr');
  assert.deepEqual(info.languages, ['fr', 'fa']); assert.equal(info.store_id, '111');
  assert.equal(calls[0].lang, 'fr'); assert.equal(calls[0]['x-studio-store'], '111');
  globalThis.fetch = async () => Response.json({ data: { store: { id: 222 } } });
  await assert.rejects(() => storeInfo('fr'), { statusCode: 503 });
  globalThis.fetch = async () => Response.json({ data: { store: { id: 111 } } });
  const unavailable = await storeInfo('fr'); assert.deepEqual(unavailable.languages, []); assert.equal(unavailable.languages_available, false);
});

test('actual editor localized fields preserve disabled language values and do not flatten a language map after clearing a translation', async (t) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost:5180/editor/' });
  const original = { document: globalThis.document, Node: globalThis.Node, location: globalThis.location };
  Object.assign(globalThis, { document: dom.window.document, Node: dom.window.Node, location: dom.window.location });
  t.after(() => { Object.assign(globalThis, original); dom.window.close(); });
  const core = await import('../editor/js/core.js'), fields = await import('../editor/js/fields.js');
  core.ED.lang = 'fr'; core.ED.languages = storeLanguages(['fr', 'fa']);
  const translations = { fr: 'Bonjour', fa: 'سلام', en: 'Keep old English' };
  let patch;
  const row = fields.renderField({ id: 'title', kind: 'text', label: 'Title' }, { title: translations }, (value) => { patch = value; }, { multilang: () => true });
  document.body.append(row);
  assert.equal(row.querySelectorAll('input').length, 3);
  assert.equal(row.querySelectorAll('input')[1].dir, 'rtl');
  row.querySelectorAll('input')[0].value = '';
  row.querySelectorAll('input')[0].dispatchEvent(new dom.window.Event('input'));
  assert.deepEqual(patch.title, { fr: '', fa: 'سلام', en: 'Keep old English' });
  core.ED.lang = 'fr'; core.ED.storeInfo = { identity: { host: 'shop.example', base: [], username: '' } };
  assert.equal(core.localPath('https://shop.example/en/products?source=offers&filter=a#top'), '/fr/products?source=offers&filter=a#top');
  assert.equal(core.localPath('https://evil.example/en/products?q=1'), null);
});

test('default sync discovers only the selected store languages; unsupported languages are reported, not silently crawled as Arabic', async (t) => {
  const { dir, load } = await setup(t);
  fs.writeFileSync(path.join(dir, 'server/store-api/upstream.mjs'), `
export const ENGINE_HEADERS={'s-theme-type':'react'};
export const probeUpstream=async()=>({ok:true});
export const upstreamHealth=()=>({state:'up'});
export const fetchUpstream=async({apiPath,storeId,reqHeaders})=>({status:200,body:{data:apiPath==='/store/settings'
 ? {store:{id:storeId,url:'https://shop.example/fr'},languages:{FR:{code:'fr'},FA:{code:'fa'},XX:{code:'xx'}}}:[]}});`);
  const sync = await load('live-sync.mjs'), original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const urls = [];
  globalThis.fetch = async (url, options) => { urls.push(String(url)); assert.equal(options.method || 'GET', 'GET'); return new Response('<html></html>', { headers: { 'content-type': 'text/html' } }); };
  const finished = new Promise((resolve) => { const off = sync.onSyncProgress((value) => { if (['done', 'partial', 'failed'].includes(value.state)) { off(); resolve(value); } }); });
  await sync.startSync(); const result = await finished;
  assert.deepEqual(result.languages, ['fr', 'fa']); assert.equal(result.languages_available, true);
  assert.ok(urls.some((url) => new URL(url).pathname === '/fr'));
  assert.ok(urls.some((url) => new URL(url).pathname === '/fa'));
  assert.ok(urls.every((url) => /^\/(fr|fa)(\/|$)/.test(new URL(url).pathname)));
  assert.ok(result.unavailable.some((row) => row.type === 'language' && row.lang === 'xx'));
});
