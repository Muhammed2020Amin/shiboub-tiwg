// نواقص جانبية (P1-3): شارات العروض/التقييم/الكاش باك وشحنات الطلب —
// في mock يُعاد نمط المسار (شكل حقيقي مسجّل لمعرّف آخر) أو شكل فارغ صالح،
// ولا يُستدعى هذا المسار من live إطلاقًا (الصرامة تبقى كما هي).
// كل الكتابات معزولة في مجلد مؤقت — لا تمس data/fixtures الفعلية.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const engine = fileURLToPath(new URL('../', import.meta.url));

test('side-endpoint fallbacks: pattern reuse, empty shapes, strict non-side paths', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-side-fixtures-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  for (const name of ['server', 'client']) fs.cpSync(path.join(engine, name), path.join(tmp, name), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}');
  fs.mkdirSync(path.join(tmp, 'data', 'fixtures'), { recursive: true });

  const fx = await import(pathToFileURL(path.join(tmp, 'server', 'store-api', 'fixtures.mjs')).href);

  // fixture مسجّل لمنتج آخر — يُعاد كنمط لمنتج مختلف.
  fx.saveFixture(
    { method: 'GET', path: '/offers/product/111', query: '', lang: 'ar', scope: '["111","SAR","engine"]' },
    200,
    { status: 200, success: true, data: [{ id: 7, title: 'عرض' }] },
  );

  await t.test('pattern: same path shape, different id → recorded body', () => {
    const hit = fx.findSideFixture({ method: 'GET', path: '/offers/product/999', query: '', lang: 'ar' });
    assert.ok(hit);
    assert.equal(hit.kind, 'pattern');
    assert.equal(hit.approximate, true);
    assert.equal(hit.fixture.status, 200);
    assert.equal(hit.fixture.body.data[0].title, 'عرض');
  });

  await t.test('pattern prefers same language', () => {
    fx.saveFixture(
      { method: 'GET', path: '/rating/summary/111', query: '', lang: 'en', scope: '' },
      200,
      { status: 200, success: true, data: { count: 3, rating: 4, reviews: [], recommendation: 0, factors: [] } },
    );
    // لا يوجد نمط عربي بعد ← يُستخدم أي لغة (تقريب الشارة) بدل الفارغ.
    const anyLang = fx.findSideFixture({ method: 'GET', path: '/rating/summary/999', query: '', lang: 'ar' });
    assert.equal(anyLang.kind, 'pattern');
    assert.equal(anyLang.fixture.body.data.count, 3);
    // بعد ظهور نمط عربي: العربية تُفضَّل على الإنجليزية لنفس المسار.
    fx.saveFixture(
      { method: 'GET', path: '/rating/summary/111', query: '', lang: 'ar', scope: '' },
      200,
      { status: 200, success: true, data: { count: 5, rating: 5, reviews: [], recommendation: 0, factors: [] } },
    );
    const ar = fx.findSideFixture({ method: 'GET', path: '/rating/summary/888', query: '', lang: 'ar' });
    assert.equal(ar.kind, 'pattern');
    assert.equal(ar.fixture.body.data.count, 5);
  });

  await t.test('empty: shipments (no fixture at all) → data:[]', () => {
    const hit = fx.findSideFixture({ method: 'GET', path: '/orders/900000022/shipments', query: 'with_products=1', lang: 'ar' });
    assert.ok(hit);
    assert.equal(hit.kind, 'empty');
    assert.equal(hit.fixture.status, 200);
    assert.deepEqual(hit.fixture.body.data, []);
  });

  await t.test('empty: cashback-offer shape', () => {
    const hit = fx.findSideFixture({ method: 'GET', path: '/products/555/cashback-offer', query: '', lang: 'ar' });
    assert.equal(hit.kind, 'empty');
    assert.deepEqual(hit.fixture.body, { status: 200, success: true, data: [] });
  });

  await t.test('recorded 404 for a pattern is never inherited', () => {
    fx.saveFixture(
      { method: 'GET', path: '/products/222/cashback-offer', query: '', lang: 'ar', scope: '' },
      404,
      { status: 404, success: false, error: { message: 'miss' } },
    );
    const hit = fx.findSideFixture({ method: 'GET', path: '/products/333/cashback-offer', query: '', lang: 'ar' });
    assert.equal(hit.kind, 'empty'); // ال404 المسجّل لا يُورَّث — شكل فارغ بديل
  });

  await t.test('non-side paths stay strict (no fallback for main product data)', () => {
    assert.equal(fx.findSideFixture({ method: 'GET', path: '/products/999', query: '', lang: 'ar' }), null);
    assert.equal(fx.findSideFixture({ method: 'GET', path: '/store/settings', query: '', lang: 'ar' }), null);
  });

  await t.test('non-GET never falls back', () => {
    assert.equal(fx.findSideFixture({ method: 'POST', path: '/offers/product/999', query: '', lang: 'ar' }), null);
  });
});
