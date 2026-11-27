// فحص توافق API — «drift check» بين سلة ومحركنا والمحرك الرسمي.
//
// لماذا: طبقتنا (store-api) تسجّل ردود سلة الخام في data/fixtures وتخدمها للـ SSR.
// إذا غيّرت سلة شكل حقل (أزالت/أعادت تسميته) — أو تعطّل تسجيل جديد — تنهار الصفحات
// وقت التشغيل فقط، لأن طبقتنا JS بلا أنواع. هذا الفحص يمسك الانزلاق في3 مستويات:
//   1) ظرف الرسالة (envelope): {status, success, data|error} — عقد سلة الأساسي.
//   2) خط الأساس (api-contract.baseline.json): شكل بيانات كل عائلة + المفاتيح المشتركة
//      التي سُجّلت دائماً — أي حقل يختفي من تسجيل جديد ⇒ فشل صريح.
//   3) مرساة من أنواع المحرك الرسمي (dist/types/index.d.ts) وحقول عالمية لا تعمل
//      الصفحة بدونها (id/name/url…).
//
// تحديث مقصود بعد تغيّر موثّق في API (أو تسجيل جديد): 
//   CONTRACT_UPDATE=1 node --test tests/api-contract.test.mjs
// ثم راجع فرق api-contract.baseline.json في الـ diff قبل القبول.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX_DIR = path.join(HERE, '..', 'data', 'fixtures');
const BASELINE_FILE = path.join(HERE, 'api-contract.baseline.json');

/** توحيد المسار: أرقام قسم → :id (عائلات ثابتة مهما تغيّرت المعرّفات). */
const familyOf = (p) => String(p || '').replace(/\/\d+/g, '/:id');

const loadFixtures = () =>
  fs
    .readdirSync(FIX_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      const raw = JSON.parse(fs.readFileSync(path.join(FIX_DIR, f), 'utf8'));
      return { file: f, path: raw.request?.path ?? '', status: raw.status, body: raw.body };
    });

const isSuccess = (fx) => fx.body != null && fx.body.success === true;

const shapeOf = (data) =>
  Array.isArray(data) ? 'array' : data === null ? 'null' : typeof data === 'object' ? 'object' : 'primitive';

/** تقاطع المفاتيح عبر كل عناصر/كائنات عائلة ناجحة (الأخطاء لا تساهم). */
function buildBaseline(fixtures) {
  const fams = new Map();
  for (const fx of fixtures) {
    const fam = familyOf(fx.path);
    if (!fams.has(fam)) fams.set(fam, { shape: null, keySet: null });
    const rec = fams.get(fam);
    if (!isSuccess(fx)) continue;
    const data = fx.body.data;
    const shape = shapeOf(data);
    rec.shape = rec.shape == null ? shape : rec.shape === shape ? shape : 'mixed';

    let keys = new Set();
    if (shape === 'object') keys = new Set(Object.keys(data));
    else if (shape === 'array') {
      const objEls = data.filter((e) => e && typeof e === 'object' && !Array.isArray(e));
      if (objEls.length) {
        keys = new Set(Object.keys(objEls[0]));
        for (const e of objEls) for (const k of [...keys]) if (!(k in e)) keys.delete(k);
      }
    }
    if (rec.keySet == null) rec.keySet = keys;
    else for (const k of [...rec.keySet]) if (!keys.has(k)) rec.keySet.delete(k);
  }
  const out = {};
  for (const fam of [...fams.keys()].sort()) {
    const r = fams.get(fam);
    out[fam] = { shape: r.shape, keys: [...(r.keySet ?? [])].sort() };
  }
  return out;
}

if (process.env.CONTRACT_UPDATE === '1') {
  const baseline = buildBaseline(loadFixtures());
  fs.writeFileSync(BASELINE_FILE, JSON.stringify(baseline, null, 2) + '\n');
  console.log(`[contract] حدّث خط الأساس: ${Object.keys(baseline).length} عائلة → ${path.relative(HERE, BASELINE_FILE)}`);
}

const baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
const fixtures = loadFixtures();

// ── مرساة: حقول من أنواع المحرك الرسمي (dist/types/index.d.ts) وأسماء أعضائها
// غير الاختيارية — أو مرساة عالمية موثّقة بالمعاينة (مثلًا40 عنصر component/list).
const ANCHOR_PATHS = {
  // Product: id, name, url, price, type, status (المباشرة فقط — amount/currency داخل price)
  '/products/:id/details': ['id', 'name', 'url', 'price', 'type', 'status'],
  // Category: id, name, url
  '/categories/:id': ['id', 'name', 'url'],
  // شكل /pages/:id المسجَّل فعلياً (id, name, content, type) — يختلف عن واجهة Page في الأنواع
  '/pages/:id': ['id', 'name', 'content', 'type'],
  // مجموعات core في /store/settings + جزء StoreSettings المُرجَّح داخل data.store.settings
  '/store/settings': [
    'store.id',
    'store.name',
    'store.settings.auth',
    'store.settings.cart',
    'store.settings.product',
    'store.settings.is_multilingual',
    'theme',
    'currencies',
    'languages',
  ],
  '/blog': ['articles', 'categories', 'popular', 'slides'],
  '/rating/summary/:id': ['count', 'rating', 'reviews'],
};

/** مرساة لكل عنصر في عائلات مصفوفية. */
const ANCHOR_ELEMENT_KEYS = {
  '/products': ['id', 'name', 'url'], // أساسيات ProductCard
  '/menus/header': ['id', 'title', 'url'], // MenuItem: id, title, url (عالمي في46 عنصراً)
  // footer: بلا id — روابط مخصصة ت omit سلة حقل id (3/21)؛ المرساة العالمية title/url
  '/menus/footer': ['title', 'url'],
  '/brands': ['id'],
  '/advertisements': ['id', 'title'],
  '/apps/snippets': ['id', 'app_slug'],
  '/currencies': ['code', 'symbol', 'name'],
  '/comments': ['content', 'customer_id'],
  '/blog/articles': ['id', 'name', 'description'],
  '/component/list': ['key', 'path'], // مرساة عالمية عبر40 عنصراً مسجَّلاً
  '/offers/product/:id': ['id', 'title', 'type'],
};

const dig = (obj, dotted) =>
  dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

// ──1) ظرف الرسالة ─────────────────────────────────────────────────────────────
test('envelope: success/status/data أو error — عقد سلة الأساسي', () => {
  assert.ok(fixtures.length >= 100, `عدد الـ fixtures منخفض: ${fixtures.length}`);
  for (const fx of fixtures) {
    const tag = `${fx.file} (${fx.path})`;
    assert.equal(typeof fx.body?.success, 'boolean', `${tag}: body.success يجب أن يكون منطقياً`);
    assert.equal(typeof fx.body?.status, 'number', `${tag}: body.status يجب أن يكون رقماً`);
    assert.equal(fx.body.status, fx.status, `${tag}: status الجسم يختلف عن حالة الملف`);
    if (fx.body.success) {
      assert.ok('data' in fx.body, `${tag}: success=true بدون data`);
    } else {
      assert.ok('error' in fx.body, `${tag}: success=false بدون error`);
    }
  }
});

// ──2) خط الأساس: الشكل + المفاتيح المشتركة لكل عائلة ─────────────────────────
test('baseline: كل عائلة مسجّلة + الشكل والمفاتيح لا تنقص', () => {
  const seen = new Set();
  for (const fx of fixtures) {
    const fam = familyOf(fx.path);
    seen.add(fam);
    const rec = baseline[fam];
    assert.ok(
      rec,
      `عائلة جديدة غير موثّقة: «${fam}» — سجّلها عمداً: CONTRACT_UPDATE=1 node --test tests/api-contract.test.mjs`,
    );
    if (!isSuccess(fx)) continue; // الأخطاء يغطيها اختبار الظرف
    const data = fx.body.data;
    const shape = shapeOf(data);
    if (rec.shape != null && rec.shape !== 'mixed') {
      assert.equal(shape, rec.shape, `${fam} (${fx.file}): تغيّر شكل data — ${shape} بدل ${rec.shape}`);
    }
    if (shape === 'object') {
      for (const k of rec.keys) {
        assert.ok(k in data, `${fam} (${fx.file}): اختفى الحقل «${k}» — drift من سلة أو تسجيل ناقص`);
      }
    } else if (shape === 'array') {
      data.forEach((el, i) => {
        if (el == null || typeof el !== 'object' || Array.isArray(el)) return;
        for (const k of rec.keys) {
          assert.ok(k in el, `${fam} (${fx.file})[${i}]: اختفى الحقل «${k}»`);
        }
      });
    }
  }
  // عائلة اختفت كلياً من الـ fixtures بينما خط الأساس يتوقعها
  for (const fam of Object.keys(baseline)) {
    assert.ok(seen.has(fam), `خط الأساس يتوقع عائلة «${fam}» لكن لا يوجد لها أي fixture`);
  }
});

// ──3) المرساة من أنواع الرسمى + المرساة العالمية ──────────────────────────────
test('anchors: حقول لا تعمل الصفحة بدونها (من أنواع المحرك الرسمي)', () => {
  let checked = 0;
  for (const fx of fixtures) {
    if (!isSuccess(fx)) continue;
    const fam = familyOf(fx.path);
    const data = fx.body.data;
    const paths = ANCHOR_PATHS[fam];
    const elKeys = ANCHOR_ELEMENT_KEYS[fam];
    if (!paths && !elKeys) continue;

    if (paths) {
      assert.equal(shapeOf(data), 'object', `${fam} (${fx.file}): المرساة تتوقع data كائناً`);
      for (const p of paths) {
        assert.notEqual(dig(data, p), undefined, `${fam} (${fx.file}): نقص مرساة «${p}»`);
      }
      checked += paths.length;
    }
    if (elKeys) {
      assert.equal(shapeOf(data), 'array', `${fam} (${fx.file}): المرساة تتوقّع data مصفوفة`);
      data.forEach((el, i) => {
        if (el == null || typeof el !== 'object') return;
        for (const k of elKeys) {
          assert.notEqual(el[k], undefined, `${fam} (${fx.file})[${i}]: نقص مرساة العنصر «${k}»`);
        }
        checked += elKeys.length;
      });
    }
  }
  assert.ok(checked > 50, `مرساة قليلة جداً: ${checked} — هل اختفى التطبيق؟`);
});

// ──4) شرط سلّم: عربة بها بضاعة ⇒ items مصفوفة ────────────────────────────────
test('cart invariant: count>0 ⇒ items مصفوفة', () => {
  for (const fx of fixtures) {
    if (!isSuccess(fx)) continue;
    const fam = familyOf(fx.path);
    if (!fam.startsWith('/cart')) continue;
    const cart = fx.body.data?.cart;
    if (cart && cart.count > 0) {
      assert.ok(Array.isArray(cart.items), `${fx.file}: count=${cart.count} بدون items مصفوفة`);
    }
  }
});
