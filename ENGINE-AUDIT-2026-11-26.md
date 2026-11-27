# تدقيق محرك الثيم (Shiboub React Dev Studio) — 2026-11-26

تقرير تدقيق شامل: قراءة وتحليل كامل لمجلد `engine/` (~4900 سطر خادم + 3800 سطر محرر)،
تشغيل فعلي، بطارية اختبارات كاملة، فحص أمني، قياس أداء، وإصلاح أولي للعثور عليه.

---

## 1) ملخص تنفيذي

| المحور | النتيجة |
|---|---|
| اختبارات المحرك `node --test` | ✅ **39/39** (بعد إضافة اختبار جديد) |
| اختبارات الثيم `pnpm test` | ✅ **635/635** (68 ملفًا) |
| فحص الأنواع `pnpm typecheck` | ✅ نظيف |
| `twilight-check-manifest` | ✅ 0 خطأ · 0 تحذير |
| زحف كل المسارات `crawl` | ✅ **26/26** بلا أخطاء خادم |
| `runtime-check.py` (متصفح) | ✅ **12/12** |
| `editor-check.py` (محرر كامل) | ✅ **نجاح شامل** — 0 أخطاء، والحالة تُستعاد |
| `live-check.py` (مسودة/SSE) | ✅ تحديث حي ~1.0s بلا reload · عزل التبويبات |
| `sim-check.py` (محاكاة كاملة) | ✅ **نجاح** بعد الإصلاحات (سلة→دخول→مفضلة→طلب→خروج) |
| `browser-check.py /ar` | ✅ ترطيب سليم · 0 أخطاء صفحة · 0 طلبات فاشلة |
| الفحص الأمني (10 محاولات تسرب) | ✅ كل المسارات الحساسة 403 |
| أداء SSR (دافئ) | ✅ 73–98ms للصفحات الرئيسية |

**حُلّت 3 مشاكل في هذه الجولة** (أدناه)، وأُعيدت المزامنة (30/30)، والوضع عاد `live`.

---

## 2) الإصلاحات المنفَّذة (مُتحقَّق منها بالاختبار)

### P0-1: تبديل وضع البيانات أثناء التشغيل لا يُبطل كاش المحرك (60 دقيقة)

- **العَرَض**: بعد `POST /api-studio/mode` بين live↔mock بقيت الإعدادات القديمة:
  `store.api=https://api.salla.dev/…` و`login.url=https://accounts.salla.com` في mock —
  فتحت نافذة الدخول **الحقيقية** بدل `/__studio/accounts`، وذهب SDK بالكتابة إلى سلة مباشرة
  (فشل `sim-check`: لا iframe محلي، والسلة لا تظهر).
- **الجذر**: المحرك الرسمي `devSettingsCache` يُبطل عبر كوكي `twilight_dev_refresh`،
  وقيمته `revision[.draftId.revision]` **لا تتبع الوضع ولا المتجر**.
- **الإصلاح** (`engine/server/ssr-runtime.mjs`): التوكن صار
  `` `${mode}:${storeId}:${revision}…` `` — أي تبديل وضع/متجر يغيّر الكوكي ← كاش يُستأنف فورًا.
- **التحقق**: تبديل live→mock→live أثناء التشغيل: `store.api` و`login.url` تتبع الوضع في كل مرة.

### P0-2: وضع mock معطّل تمامًا مع fixtures القديمة (كل صفحة 500)

- **العَرَض**: `/ar` تعيد **500** في mock: `لا يوجد fixture لـ GET /store/settings` لكل الطلبات.
- **الجذر**: كل الـ75 fixture القديمة **بلا حقل `scope`** (سُجّلت قبل إضافة خاصية النطاق)،
  والمطابقة الجديدة تطلب تطابق النطاق حرفيًا → لا مطابقة إطلاقًا (لا حتى تقريبية).
- **الإصلاح** (`fixtures.mjs` + `index.mjs`):
  `findFixture(req, { allowLegacy })` — في **وضع mock وحده** يُقبل fixture القديم بلا نطاق
  كآخر ملاذ معلَّم (`legacy` · المصدر `mock~legacy` · تقريبية دائمًا).
  **بدائل قراءات Live عند انقطاع سلة تبقى صارمة** (لا نعرف نطاق/عملة fixture القديم) —
  محمية بالاختبار التدقيقي الموجود «legacy fixtures cannot satisfy live fallback».
- **التحقق**: mock يعمل من جديد، + اختبار تراجعی جديد `tests/fixtures-legacy.test.mjs`
  (4 حالات: قبول في mock · منع في live · أسبقية النطاق المطابق · عزل النطاق).

### P0-3: اختبار `sim-check` بحالة نصّية هشّة

- `'شكرًا لك'` (بتنوين محدد) لا يطابق عنوان المتجر المسجّل `'شكرا لتسوّقكم عبر متجرنا ☺️'`
  ولا احتياطي الثيم `'شكراً…'` — الصفحة سليمة والاختبار وحده يفشل.
- **الإصلاح** (`scripts/sim-check.py`): `re.search(r'شكر[اً]', …)` يغطي الصيغ الثلاث.

### تشغيلي: مزامنة جديدة

`POST /api-studio/sync` → **30/30 مسار، 0 أخطاء** — fixtures جديدة **بنطاق صحيح**
(الإجمالي 105: 30 חדשה + 75 قديمة تعمل عبر مسار legacy).

---

## 3) نتائج الفحص الأمني

| الاختبار | النتيجة |
|---|---|
| `/engine/.secrets/*` و`/engine/data/*` عبر HTTP | 403 ✅ |
| `/@fs/…/.secrets/*` و`/@fs/…/.env` | 403 ✅ |
| `editor/../` traversal | 403 ✅ |
| `.env` مباشر | 403 ✅ |
| POST حفظ بـ `Origin` مخالف | 403 ✅ |
| POST حفظ بـ `Sec-Fetch-Site: cross-site` | 403 ✅ |
| تزوير `Host` مع `x-forwarded-host` | مرفوض ✅ |
| مصادقة المحاكاة JWT (timingSafeEqual) | سليمة ✅ |
| رفع SVG (سكربت/onclick/javascript:) | مرفوض + CSP sandbox عند الخدمة ✅ |
| كتابة المحرر (atomic tmp+fsync+rename) | سليمة ✅ |

ملاحظتان مقبولتان بقصد: قراءات `GET` لـ API المحرر بلا فحص مضيف (لا أسرار فيها)،
و`Host: evil.com` على `GET /api-editor/state` يعيد الحالة (state ليست سرًّا).

---

## 4) المشاكل المتبقية — مرتَّبة حسب الأولوية

### وظيفي (P1)

1. **عدم تطابق الترطيب في صفحة المفضلة** — `sim-check` سجّل:
   `Hydration failed … /ar/account/wishlist`. SSR يرسم بحالة يختلف عنها العميل
   (مرشّح: مستخدم/قائمة مفضلة بين لحظة الترطيب). يحتاج تحقيقًا موجّهًا.
2. **في live يستدعي SDK سلة مباشرة** (`menus/footer?store_id=…` و`currencies` من
   `twilight.esm.js` على CDN) — مقصود (طابق المحرك الرسمي)، لكنه **يتجاوز طبقات المحرر**:
   تعديلات قائمة الفوتر المحلية قد لا ترى بعض مستهلكي SDK في live. يُوثَّق أو يُوجَّه
   استدعاء الفوتر محليًا عند الحاجة.
3. **نواقص fixtures جانبية في mock** (طلبات متصفح لا تلتقطها مزامنة SSR):
   `/offers/product/{id}` · `/rating/summary/{id}` · `/products/{id}/cashback-offer`
   · `/orders/{id}/shipments` (مكوّن `salla-order-shipments`) — تظهر 404 محتملة
   (شارات العروض/التقييم قد تختفي). حلول: routes محاكاة تعيد أشكال فارغة، أو مزامنة
   بمساعدة متصفح.
4. **`/loyalty` يعيد 400 من المتجر التجريبي** («نظام الولاء موقوف مؤقتًا») والثيم يحوّل
   للرئيسية — سلوك صحيح، يُستثنى من قاعدة نجاح الزحف أو يُوثَّق.

### أداء (P2)

5. **لا ضغط HTTP إطلاقًا** — HTML بـ **531KB** بلا gzip (≈70KB مضغوطًا). الأهم عبر
   وكيل المعاينة البعيد. خطة: طبقة zlib على ردود النص (تجنّب SSE، احترام
   `Accept-Encoding`، تركيبًا فوق `installHtmlRewrite` بالترتيب الصحيح).
6. **قراءات ملفات متزامنة في مسار الطلب** — `fs.readFileSync` لـ `client.js`
   ولملفات المحرر و`writeFileSync` للرفع (حتى 5MB) — تحويل لـ streams/async يمنع
   حجب حلقة الأحداث أثناء بث الصفحات.
7. **`loadStudioConfig()` يقرأ ملف JSON في كل طلب** (مع `runtimeConfig` مرتين في
   HTML) — كاش بمتابعة mtime.
8. **`shapeSignature` بـ `indexOf` داخل map = O(n²)** — يستبدل بـ Map/ترتيب فهرسي.
9. **الذاكرة**: RSS ≈ 588MB · heap ≈ 252MB (طبيعي غالبًا لـ Vite SSR dev) — للمراقبة
   عبر `/api-studio/status` (موجود: event_loop + memory + cpuProfile).

### متانة/جودة (P3)

10. **circuit breaker half-open**: عند انتهاء التهدئة قد يصير عدة طلبات «تجربة» معًا
    (فحص `isUpstreamDown` قبل ضبط `trialInFlight`) — تحسين بسيط: حجز التجربة ذريًا.
11. `simSummary()` يُستدعى مرتين في `/api-studio/status`، و`loadSaved()` مرتين في
    `saveState` — توفير تفاصيل.
12. **أخطاء محرك رسمية معروفة** (ليست من عملنا، موثقة في `NOTES-AR.md`):
    - `TestimonialsPage.tsx:27` يستخدم `window` في `useState` أثناء SSR — **ظاهر حتى
      1.0.192** (خطأ في السجل، الصفحة تُعرض للعميل). مرشّح كتم/تشخيص كما مع
      `HomeComponentRenderer`.
    - تحذير `[Twilight] Could not hydrate twilight context: no root match` — معروف E2.
    - `useWishlist` getServerSnapshot — E1.
13. `app/router.tsx` يستورد `../engine/client/router-lifecycle.js` بثابت — محمي بـ
    `import.meta.env.DEV` (يتخلّص منه tree-shake)، الأنظبر: `await import()` داخل الحارس.
14. **بيئة التشغيل**: المشروع يتطلب **Node ≥ 22.22** (أُثبّت 22.22.0 في
    `~/.local/node22` لهذه الجولة) — يُوثَّق في README لمنع إخفاقات `node --test`.

---

## 5) ما يعكس جودة المحرك (نقاط قوة)

- **معمارية نظيفة**: طبقات مفصولة بوضوح — Store API ← overlays ← محاكاة ← وكيل صاعد
  (HTTP/2 + circuit breaker نصف مفتوح + كاش inflight موحّد + مهلة deadline مع fallback).
- **أمان متين**: صلاحية مضيف/أصل/CSRF/DNS-rebinding · عزل ملفات · timing-safe ·
  كتابة ذرّية مع fsync · تعقيم SVG · حدود أحجام (2MB state / 5MB رفع) · منع prototype pollution.
- **مسودات معزولة** (32 جلسة · TTL ساعة · revision يمنع التقادم) + SSE +
  `router.invalidate` بلا reload + إبطال كاش المحرك مشتق من المراجعة.
- **توثيق عربي دقيق** (`NOTES-AR.md` / `AUDIT-NOTES-AR.md` / `FORKS.md`) وسجل تقدم منهجي.
- **تغطية اختبارية جيدة**: 39 محرك + 635 ثيم + 6 سكربت QA بمتصفح حقيقي.

---

## 6) خارطة الطريق التالية (خطوة بخطوة)

1. **تحقيق عيوب الترطيب في المفضلة** (P1-1) — تشخيص SSR vs client ثم إصلاح.
2. **ضغط HTTP** (P2-5) — أكبر مكسب أداء ملموس للمعاينة البعيدة + اختبار تراجعي.
3. **تنظيف مسار الطلب**: قراءات async/streams + كاش `loadStudioConfig` (P2-6,7).
4. **تغطية mock**: routes محاكاة لـ shipments/rating/offers/cashback أو مزامنة متصفح (P1-3).
5. **توثيق سلوك live** (استدعاءات SDK المباشرة) + تلميع P3 (simSummary، shapeSignature،
   stampede، import ديناميكي للعدّاد).
6. **إعادة تشغيل البطارية كاملة بعد كل دفعة**:  
   `node --test engine/tests/*.test.mjs` · `pnpm test` · `pnpm typecheck` ·
   `crawl` · `runtime-check` · `editor-check` (مع `STUDIO_QA_ALLOW_LOCAL_PERSIST=1`) ·
   `live-check` · `sim-check` (وضع mock) · `browser-check`.

---

## 7) الملفات المُعدَّلة في هذه الجولة

| الملف | التغيير |
|---|---|
| `engine/server/ssr-runtime.mjs` | `devRefreshToken` يتبع `mode` و`storeId` (إبطال كاش الإعدادات عند التبديل) |
| `engine/server/store-api/fixtures.mjs` | `findFixture(req, { allowLegacy })` + تفضيل النطاق المطابق + علامة `legacy` |
| `engine/server/store-api/index.mjs` | مسار mock يفعّل `allowLegacy` + مصدر `mock~legacy` |
| `engine/tests/fixtures-legacy.test.mjs` | **جديد** — 4 حالات تراجعية لسلوك legacy |
| `engine/scripts/sim-check.py` | Assertion العنوان بـ regex يغطي صيغ المتجر |
| `engine/data/fixtures/*` | مزامنة جديدة 30/30 (بنطاق) + نسخة احتياطية تلقائية |

**الوضع الحالي**: الاستوديو يعمل على `:5180` بالوضع **live** (الافتراضي) — 39/39 اختبار ناجح.

---

## 8) تنفيذ الخطوات 1–3 من خارطة الطريق (2026-11-27)

### الخطوة 1: إصلاح ترطيب صفحة الويش-ليست ✅

**السبب الجذري (مُثبَت بالتوقيتات)**: الـ SDK (`twilight/3.0.79`) يُعرّف `salla-social-share`
عند تحميل وحدته (~266ms) فيُرقِّع العنصر فورًا ويُعيد كتابة أبناءه — يزيل مرساة
`<span slot="widget">` من SSR عند ~306ms — بينما يصل React إلى الترطيب عند ~1869ms
فيعثر على أبناء مختلفة → خطأ ترطيب قاتل يُسقط شجرة الصفحة ويعيد بناءها. الـ SDK widget
`<salla-wishlist-actions>` (يُدرج ~1992ms) **بريء** — يدخل بعد الترطيب دائمًا.

**الإصلاح**: سكربت كلاسيكي يُحقن مع `studio-runtime-config` في مقدمة `<head>` (خارجي
لشجرة React — حقنه داخل JSX كان يُسبب عدم تطابق أAttributes مع حقن المحرك) يُؤجّل
`customElements.define('salla-social-share')` فقط، ويُطلقه عند حدث
`studio:router-ready` (يُطلقه تأثير `StudioPageHydrated` بعد ترطيب مسار الصفحة كاملًا
بما فيه الرقائق الكسولة) أو بعد 20s كحد أمان. الـ SDK يُرقّع العنصر السليم بعد
الترطيب — بلا تعارض.

**النتيجة**: `0` أخطاء ترطيب/صفحة على `/ar/account/wishlist`، القائمة التفاعلية تعمل،
والتنقل SPA نظيف. (أظهر التصحيح كذلك تحذير `getServerSnapshot` الأقدم E1 — معروف
في التقرير، لا يعطل الترطيب.)

### الخطوة 2: ضغط HTTP ✅

- `engine/server/compression.mjs` **(جديد)**: brotli (q6) + gzip (level6) تفاوض حسب
  `Accept-Encoding`، ضغط تدفقي يحترم عقدة Node (`false` ← `drain` مُصطنع عند استهلاك
  zlib — بدونه يعلّق SSR حتى مؤقّت 120s)، استثناء `text/event-stream` والصور و204/304/206
  والمُرمَّز مسبقًا، إزالة `content-length` + `Vary: Accept-Encoding`.
- يُثبَّت في أعلى معالج الطلب (قبل `installHtmlRewrite` كي تكون إعادة الكتابة خارجية
  والضغط داخلي) فيغطي HTML وJSON وملفات المحرر وعميل الاستوديو.
- `engine/tests/compression.test.mjs` **(جديد)**: 10 حالات (تفاوض، سلامة، SSE، صور،
  تدفّق تحت الضغط…) بـ `node:http` خام (undici يفكّ الضغط تلقائيًا فيُفسد القياس).
- **النتيجة**: HTML ‏524KB → ‏116KB gzip (22%) أو ‏104KB br (20%)؛ JSON مضغوط أيضًا؛
  بلا `Accept-Encoding` ← خام (وكلاء QA لا يتأثرون).

### الخطوة 3: تنظيف مسار الطلبات ✅

| الموقع | قبل | بعد |
|---|---|---|
| `server/config.mjs` `loadStudioConfig` | قراءة+تحليل JSON مع كل طلب HTML/SSR/تقاطع | كاش بختم `statSync` mtime + إبطال مباشر عند `saveStudioConfig` |
| `studio.mjs` ملفات `/__studio/*.js` | `existsSync`+`readFileSync` مع كل تحميل صفحة | كاش `Buffer` بمtime (تعديلات المطور مرئية فورًا) |
| `editor-api.mjs` `serveEditorStatic` | `existsSync`/`statSync`/`readFileSync` متزامنة | `fs.promises` (stat+readFile) — لا يُحجز event loop |
| `editor-api.mjs` رفع/قائمة الصور | `mkdirSync`/`writeFileSync`/`readdirSync` | `fs.promises` |

مُتحقَّق منه: قراءات SSD في `ssr-runtime`/`store-api`/`vite-host` غير موجودة أصلًا
(الكاشات القائمة: fixtures فهرس الذاكرة، simulation فهرس الذاكرة، theme-state mtime ✓).

### البطارية بعد الخطوات 1–3 (كلها خضراء)

| الفحص | النتيجة |
|---|---|
| اختبارات المحرك | **49/49** (39 + 10 ضغط جديد) |
| اختبارات الثيم | **635/635** |
| typecheck / manifest | نظيف / 0 errors |
| crawl | **26/26** بدون أخطاء خادم |
| runtime-check | **12/12** |
| editor-check | نجاح |
| live-check | نجاح |
| sim-check (mock) | نجاح |
| browser-check | 0 فشل · 0 أخطاء صفحة (تحذير Twilight المعروف E2 فقط) |
| ترطيب الويش-ليست | **0 أخطاء** + القائمة تعمل |
| SSR دافئ | 67–132ms (gzip كامل ~117ms) |
| أبحاث الأمان | `@fs`/تجاوز المسارات/Origin متقاطع → 403 كما هو |

**الملفات الجديدة/المعدَّلة هذه الجولة**: `engine/studio.mjs` (حقن سكربت التعليق + كاش
الملفات + استدعاء غير متزامن)، `engine/server/compression.mjs` (جديد)،
`engine/server/config.mjs` (كاش mtime)، `engine/server/editor-api.mjs` (غير متزامن)،
`engine/tests/compression.test.mjs` (جديد). ملفات خطوة 1–3 السابقة كما في القسم 7.

---

## 8.5) إكمال الخطة: الخطوات 4–6 (2026-11-27)

> حالة §6 بعد هذه الجولة: **1–6 مكتملة**. ما تبقّى من الأبواب موصوف في «الفتح المتبقي» أدناه.

### الخطوة 4 — تغطية النواقص الجانبية (P1-3) ✅
- `server/store-api/fixtures.mjs` ← **`findSideFixture(req)`**: لمسارات الشارات/الشحنات
  (`/offers/product/{id}` · `/products/{id}/cashback-offer` · `/rating/summary/{id}` ·
  `/orders/{id}/shipments`) يُعاد عند غياب fixture المعرّف بالضبط: **(1)** fixture لنمط
  المسار نفسه (معرّف آخر — شكل حقيقي مسجّل من live، تفضيل نفس اللغة) أو **(2)** شكل فارغ
  صالح (`data:[]` / كائن تقييم فارغ). **mock فقط** — live/outage لا يمرّان هنا.
- `server/store-api/index.mjs` ← فرع mock يستدعي `findSideFixture` بعد `findFixture`؛
  مصادر جديدة في `x-studio-source`: **`mock~pattern`** / **`mock~empty`**.
- اختبار `tests/side-fixtures.test.mjs` (8 حالات، معزولة في tmp): نمط/لغة/فارغ/عدم وراثة
  4xx المسجّلة/صرامة المسارات الرئيسية/GET فقط.
- **النتيجة الحية**: `sim-check` ← `ردود 4xx من Store API: لا شيء` (كانت 3×404).
  `live` يبقى صارمًا: نفس المسار في live → `x-studio-source: live` ✓.

### الخطوة 5 — تلميع P3 + توثيق ✅
| البند | التنفيذ |
|---|---|
| `simSummary()`×2 | `studio-api.mjs`: نداء واحد في `/api-studio/status` |
| `loadSaved()`×2 | `theme-state.mjs`: نداء واحد في `saveState` |
| `shapeSignature` O(n²) | `theme-overlay.mjs`: خريطة ترتيب (O(n log n)) — النتيجة مطابقة تمامًا (أول ظهور) |
| stampede الدائرة | `upstream.mjs`: `upstreamGate(reserve)` يحجز «التجربة الوحيدة» ذريًا + `try` يغطي بناء الترويسات (كان `trialInFlight` قد يعلق لو فشل البناء) |
| Node ≥22.22 | `package.json` الجذر ← `"engines": { "node": ">=22.22" }` (README و`engine/` كانا موثّقين) |
| P1-2 (توثيق) | `NOTES-AR.md`: استدعاءات SDK المباشرة تتجاوز `applyOverlays` + مسار الحل (`__studio.salla` أو تعديل المكوّن) |
| P3-13 (قرار) | استيراد `router-lifecycle` **يبقى ثابتًا**: الديناميكي يفتح سباقًا مع `subscribe('onRendered')` (قد لا يصل `rendered` أبدًا) والثابت محمي بـ `import.meta.env.DEV` ويتخلّص منه tree-shake — يُعاد فتحه فقط لو صار الاستيراد غير شرطي. |

### الخطوة 6 — البطارية النهائية ✅
| الفحص | النتيجة |
|---|---|
| `node --test engine/tests` | **57/57** (كان 49: +8 side-fixtures) |
| `pnpm typecheck` / `check:manifest` | 0 / 0 أخطاء |
| `pnpm test` (vitest) | **635/635** |
| `crawl` | **26/26** بدون أخطاء خادم |
| `check:runtime` | **12/12** |
| `check:editor` (`STUDIO_QA_ALLOW_LOCAL_PERSIST=1`) | نجاح (الحالة أُعيدت) |
| `check:live` | نجاح (0 أخطاء صفحة) |
| `check:sim` (mock) | نجاح + **`ردود 4xx: لا شيء`** (الوضع عاد live) |
| `browser-check` | FAILED 0 · PAGE ERRORS 0 · تحذير Twilight E2 معروف |

### الفتح المتبقي (موصوف، خارج نطاق «اصلاح تدريجي»)
- **P1-1**: تسجيل الدخول الحقيقي عبر OTP — يتطلب وصولًا فعليًا لبريد العميل (يُجرَّب يدويًا).
- **P1-4**: `GET /loyalty` يرجع 400 من سلة (يُقرأ 401 — ردّ رسمي؛ موثّق، لا يعطل الزحف).
- **P2-1**: RSS (588 MB) وP2-6 (403 على طلبات تعديل حية) — بانتظار وصول رسمي لـ Salla.
- **أخطاء محرك معروفة**: `TestimonialsPage` window-in-SSR · Twilight E2 · `useWishlist` E1
  (كلها في NOTES-AR §3، تُعالج عند صدور إصدار صحّي من المحرك).
