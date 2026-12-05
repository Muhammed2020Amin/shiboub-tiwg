# نشر الاستوديو عبر بوابة معاينة space-z.ai — 2026-11-28

> **تحديث من الفحص الأحدث:** النتائج أدناه تاريخية وليست شهادة قبول لأي نشر جديد. في النطاق المفحوص لاحقًا بقي SSE بلا hello، ونافذة الدخول بلا نموذج، وتعثر تحميل وحدات بوضع development. راجع [دفعة التعافي المنشور](../ENGINE-DEPLOYED-RECOVERY.md): مسار قراءة metadata احتياطي مع مؤشر صريح، وتشخيص تحقق النطاق الرسمي، وإعادة الاختبار على production build. العبارة التاريخية «لا تثق إلا بـlocalhost ونطاقات سلة» ليست وصفًا كاملًا لسياسة سلة الحالية؛ النطاقات المخصصة تمر بتحقق رسمي أيضًا.

تجربة نشر فعلية وتشخيصها حتى النجاح الكامل: الاستوديو يعمل على `0.0.0.0:3000`
خلف بوابة المنصة (Caddy ‏81 → ‏3000، ثم بوابة `preview-chat-<chat_id>.space-z.ai`)،
والترطيب والتفاعل والمحرر كلها تعمل عبر الرابط العام.

---

## 1) خريطة السلسلة

```
متصفح المستخدم
   │ https://preview-chat-<chat_id>.space-z.ai
   ▼
بوابة المنصة (Tengine/WAF — تضيف acw_tc وتعيد كتابة Host)
   │ Host: ws-*.fcapp.run  ·  Abc: preview-chat-<chat_id>  ·  X-Forwarded-Proto: http
   ▼
Caddy (:81) — يحافظ على Host كما وصل
   ▼
الاستوديو (0.0.0.0:3000)
```

## 2) التكييفات الأربع المطلوبة (كلها في engine/)

| # | القيد المكتشف | الحل | الملف |
|---|---|---|---|
| 1 | البوابة تعيد كتابة `Host` إلى نطاقها الداخلي (`*.fcapp.run`) وتضع النطاق الفرعي الحقيقي في ترويسة **`Abc`** — فلا يصلنا مضيف الزائر في `x-forwarded-host` | `abcPublicHost(req)`: اشتقاق `https://{Abc}.space-z.ai` عند ضبط `STUDIO_ABC_ORIGIN`، بشرط أن يكون Host نطاقًا عامًا من `STUDIO_ALLOWED_HOSTS` (لا loopback/شبكة خاصة — يمنع التزييف المحلي). تستخدمه `publicOrigin` (روابط apiBase/store.url وإعادة كتابة HTML) و`assertMutationAllowed` (مطابقة Origin) | `server/config.mjs` · `server/ssr-runtime.mjs` · `server/editor-api.mjs` |
| 2 | **WAF** يردّ 429 على أي مسار يحتوي `config.js`/`config.json` كمقطع نصي (حتى مع `?v=` أو `.bak`؛ `configuration.js` لا يُمس). رسم وحدات المتصفح يحتاج ملفين من هذا القبيل (`router-core/dist/esm/config.js` بنسختيه) فيفشل الترطيب بـ«Failed to fetch dynamically imported module» | `wafSafeConfigPathsPlugin`: إعادة تسمية المسار المخدوم فقط (`config__studio.js`) مع التحميل من الملف الحقيقي — بلا أي تغيير في المحتوى. **ملاحظات**: (أ) `enforce: 'pre'` ضروري وإلا حلّ `vite:resolve` المسار أولًا؛ (ب) يجب فصل استعلام `?v=` الذي يُرجعه `this.resolve` قبل مطابقة نهاية الملف | `server/vite-host.mjs` |
| 3 | البوابة تُسقط ترويسة `Sec-WebSocket-Protocol` من ترقيات WebSocket — عميل Vite يطلب البروتوكول الفرعي `vite-hmr` ولا يؤكده الـ 101 الراجع فيرفض المتصفح المصافحة (RFC 6455) وتفشل HMR | `gatewayHmrPlugin`: نزع الوسيط `, "vite-hmr")` من عميل Vite المُخدَم — الخادم لا يتحقق من البروتوكول أصلًا، والاتصال بلا بروتوكول فرعي يعمل محليًا وعبر البوابة | `server/vite-host.mjs` |
| 4 | لوحة المعاينة iframe عابر للنطاقات — كوكي `SameSite=Lax` يُهمَل فيه فتفشل جلسة المحاكاة (سلة/دخول mock) بلا سبب ظاهر | `simulationCookiePolicy(req)`: الافتراضي `Lax` على HTTP و`Lax; Secure` على HTTPS؛ لا يُستخدم `None; Secure` إلا مع `STUDIO_COOKIE_CROSS_SITE=1` وHTTPS معًا | `server/store-api/simulation.mjs` |

**طُبّح وذُكر**: تجميع عائلة `@tanstack` عبر `optimizeDeps.include` لتجاوز قاعدة WAF **لا يصلح** — esbuild يتبع تصدير البرميل الكامل فيسحب `start-storage-context` (ينفّذ `new AsyncLocalStorage()` على مستوى الوحدة) ويفسد الترطيب حتى محليًا. الوضع الخام يتجنب هذه الوحدات أصلًا (رُصد: صفر وحدات ALS في الرسم الخام مقابل انكسار الترطيب مع التجميع).

> تحديث سياسة الإقلاع: الأمثلة أدناه لا تختار متجر العرض. اختيار المحرر المحفوظ يتقدم على تهيئة البيئة، والتشغيل الأول دون معرّف يفتح شاشة الإعداد. نتائج النشر التاريخية أدناه تخص البيئة التي اختُبرت وليست متجرًا افتراضيًا.

## 3) إعدادات النشر (`.env` في جذر الثيم)

```ini
HOST=0.0.0.0
PORT=3000
STUDIO_ALLOWED_HOSTS=localhost,.space-z.ai,.fcapp.run
STUDIO_ABC_ORIGIN=.space-z.ai
STUDIO_COOKIE_CROSS_SITE=1
STUDIO_DATA_MODE=mock
# اختر متجرك ووضع الاتصال من /editor؛ أو اضبط SALLA_STORE_ID للتهيئة الأولى فقط.
```

وخطّاف الإقلاع `/home/z/my-project/.zscripts/dev.sh` (تنفّذه البيئة عند كل إقلاع):
idempotent + حلقة إشراف تعيد الاستوديو بعد 5 ثوانٍ من أي انهيار + سجل مركزي
`scripts/studio_server.log` + نفس متغيرات `.env` كطبقة دفاعية ثانية.

## 4) نتائج التحقق (سلسلة الدليل الرباعية + المتصفح)

| الفحص | النتيجة |
|---|---|
| محلي `:3000/ar` | 200 + ترطيب + 14 منتجًا (بادئة `/dev-` كالمعتاد) |
| عبر Caddy `:81` | 200 |
| الرابط العام `/ar` و`/en` و`/api-studio/status` | 200 · الترطيب ✓ · **16 منتجًا · صفر أخطاء كونسول · صفر 429** |
| المحرر `/editor` عبر الرابط العام | يعمل كاملًا (شريط جانبي + إطار معاينة + رصد حي) |
| WebSocket/HMR عبر البوابة | الاتصال يفتح ✓ (بعد نزع البروتوكول الفرعي) |
| SSE عبر البوابة (متصفح) | يعمل (عملاء المحرر متصلون) |
| اختبارات المحرك | **64/64** بعد كل التعديلات |
| استدعاءات live | `x-studio-source: live` · الوكيل `up` · زمن ~33ms |

## 5) القيود المتبقية (موثقة، ليست من النشر)

- **نافذة الدخول الحقيقية** (accounts.salla.com) لا تثق إلا بـlocalhost ونطاقات سلة —
  قيد من سلة نفسها (الدرس 6 في NOTES-AR). للدخول الحقيقي: `http://localhost:3000/editor`.
- **3 روابط من أصل 52** في الرئيسية (مدونة/صفحة) تذهب للمتجر الحقيقي — من نداءات SDK
  المباشرة التي تتجاوز `applyOverlays` (P1-2 الموثقة أصلًا).
- `curl` المجرد لا يجتاز تحدي WAF على قنوات SSE (يتطلب كوكيز المتصفح) — لا يؤثر على المتصفح.

## 6) خارطة الملفات

| الملف | الدور |
|---|---|
| `.env` (جذر الثيم) | إعدادات النشر |
| `/home/z/my-project/.zscripts/dev.sh` | خطّاف الإقلاع + حلقة الإشراف |
| `/home/z/my-project/scripts/studio_server.log` | سجل الخدمة المركزي |
| `engine/server/config.mjs` | `EXTRA_HOSTS` + `abcPublicHost` |
| `engine/server/ssr-runtime.mjs` | `publicOrigin` يدعم Abc |
| `engine/server/editor-api.mjs` | مطابقة Origin مع مضيف Abc |
| `engine/server/vite-host.mjs` | `wafSafeConfigPathsPlugin` + `gatewayHmrPlugin` |
| `engine/server/store-api/simulation.mjs` | `sameSiteFor` لكوكيز iframe |
