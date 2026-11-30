// fixtures قديمة بلا حقل scope (نسخ سُجّلت قبل إضافة النطاق): تُطابَق في وضع mock فقط
// كآخر ملاذ معلَّم، ولا تُستخدم أبدًا لبدائل قراءات Live عند انقطاع سلة.
// كل الكتابات معزولة في مجلد مؤقت — لا تمس data/fixtures الفعلية.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const engine = fileURLToPath(new URL('../', import.meta.url));

test('legacy fixtures serve mock as last resort; live fallback and scope isolation stay strict', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-fixtures-legacy-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  for (const name of ['server', 'client']) fs.cpSync(path.join(engine, name), path.join(tmp, name), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}');
  fs.mkdirSync(path.join(tmp, 'data', 'fixtures'), { recursive: true });

  const config = await import(pathToFileURL(path.join(tmp, 'server', 'config.mjs')).href);
  config.saveStudioConfig({ store_id: '222', mode: 'mock' });
  const fx = await import(pathToFileURL(path.join(tmp, 'server', 'store-api', 'fixtures.mjs')).href);

  // قديم بلا scope (كما في بيانات هذا الاستوديو) + حديث بنطاق محدد لنفس المسار.
  fx.saveFixture({ method: 'GET', path: '/store/settings', query: 'include=store', lang: 'ar' }, 200, { data: 'legacy' });
  fx.saveFixture(
    { method: 'GET', path: '/store/settings', query: 'include=store', lang: 'ar', scope: '["111","SAR","engine"]' },
    200,
    { data: 'scoped' },
  );
  // fixture بنطاق مختلف (عزل: لا يُطابَق مع أي منهما).
  fx.saveFixture(
    { method: 'GET', path: '/products', query: '', lang: 'ar', scope: '["999","SAR","engine"]' },
    200,
    { data: 'other-store' },
  );

  const foreign = { method: 'GET', path: '/store/settings', query: 'include=theme', lang: 'ar', scope: '["222","USD","engine"]' };

  // 1) mock (allowLegacy): القديم يُقبل كآخر ملاذ — تقريبي ومعلَّم legacy.
  const mockHit = fx.findFixture(foreign, { allowLegacy: true });
  assert.ok(mockHit, 'legacy fixture must satisfy mock requests after upgrade');
  assert.equal(mockHit.legacy, true);
  assert.equal(mockHit.approximate, true);
  assert.equal(mockHit.fixture.body.data, 'legacy');

  assert.equal(fx.findFixture({ ...foreign, scope: '["333","USD","engine"]' }, { allowLegacy: true }), null, 'legacy owner cannot follow the newly selected store');

  // 2) live fallback (بلا allowLegacy): لا شيء — نطاق الطلب لا يطابق والقديم ممنوع.
  assert.equal(fx.findFixture(foreign), null, 'legacy fixtures must never satisfy live fallback');

  // 3) النطاق المطابق يتفوّق على القديم حتى مع allowLegacy.
  const scopedReq = { ...foreign, scope: '["111","SAR","engine"]' };
  const scopedHit = fx.findFixture(scopedReq, { allowLegacy: true });
  assert.ok(scopedHit);
  assert.ok(!scopedHit.legacy, 'scoped fixture wins over legacy');
  assert.equal(scopedHit.fixture.body.data, 'scoped');

  // 4) عزل النطاق: fixture بنطاق آخر لا يُطابَق إطلاقًا (لا عبر scopes ولا عبر legacy).
  const other = { method: 'GET', path: '/products', query: 'x=1', lang: 'ar', scope: '["222","SAR","engine"]' };
  assert.equal(fx.findFixture(other, { allowLegacy: true }), null);
  assert.equal(fx.findFixture({ ...other, scope: '["999","SAR","engine"]' }).fixture.body.data, 'other-store');

  // 5) ما زال تقريبًا لا تطابقًا تامًا.
  assert.equal(mockHit.approximate, true);
});
