# استوديو shiboub-react — سجل التقدم

## الحالة
| المرحلة | الحالة |
|---|---|
| 1. تشغيل SSR على Node (بديل workerd) | ✅ |
| 2. Store API محلي (mock/record/live) + زحف 23 مسارًا | ✅ 23/23 |
| 2.5 فحص متصفح حقيقي (ترطيب + SDK + الشبكة) | ✅ |
| 3. طبقة الإعدادات (twilight.json → overlays) | ⏳ التالي |
| 4. المحرر `/editor` + SSE + router.invalidate | ⏳ |
| 5. مزامنة سلة الحية + محاكاة السلة/الدخول/المفضلة | ⏳ |

## فحص المتصفح (mock، بلا أي اتصال بـ api.salla.dev)
`PLAYWRIGHT_BROWSERS_PATH=~/.cache/ms-playwright python3 scripts/browser-check.py /ar --shot x.png`

- `/ar` و `/en` والمنتج والسلة: HTTP 200، ترطيب ناجح، `salla.status=ready`، صفر أخطاء صفحة، صفر 4xx.
- `store.api` و `store.url` و `apiBase` مطلقة على origin الزائر (لا تسرب لـ 127.0.0.1).
- نقاط النهاية التي يطلبها المتصفح سُجّلت (menus/header|footer، currencies، cart، offers، cashback، component/list بالـ hooks…).

### ما أُصلح في هذه الجولة
1. **`Invalid URL` في SDK** (`errorMonitor.init` ← `new URL(store.url)`): store.url صار مطلقًا.
2. **روابط الصور 404** (`/ar/mQgZlG/…jpg`): regex جسر الروابط كان يطابق `cdn.salla.sa`؛ قُصر على `demostore.salla.sa` واستُثنيت الملفات.
3. **تحليلات سلة** `/(ar|en/)_app/e/api/s/page|track`: تُجاب محليًا بـ JSON وتُسجّل كـ `source=analytics`.
4. **Recommendations**: `twilight-components` يثبّت `https://api.salla.dev/recommendations/v1` بـ fetch أصلي → shim في عميل الاستوديو يعيد التوجيه لـ `/recommendations/v1/*` (قائمة فارغة).
5. **مُعيد كتابة HTML**: الذيل المحمول كان من النص المُستبدل فحُقن الوسم مرتين؛ صار خامًا مع نقطة قطع لا تشطر نمطًا (اختبار بأحجام أجزاء 1…1000).
6. **محرر Twilight الرسمي**: `configureServer` لإضافة `twilight:schema` محذوف، و `schema.preview=null`؛ `/__twilight/editor` → 302 إلى `/editor` (زر ⚙ الرسمي يفتح محررنا).

### عميل الاستوديو `client/studio-client.js`
يُحقن قبل `</body>` (React 19 يتجاهل الوسوم الزائدة أثناء الترطيب)، نظير dev-client في shiboub-twig.
الآن: تصحيح `recommendations.api` + shim لـ fetch. لاحقًا: SSE، إعادة التحميل، جسر المحرر.

## ملاحظات على المحرك الرسمي (ليست من عملنا ولا من الثيم)
- **E1** `useWishlist.ts`: `getServerSnapshot = () => []` يعيد مصفوفة جديدة كل مرة → تحذير React
  "getServerSnapshot should be cached". يظهر في الصفحات ذات أزرار المفضلة.
- **E2** `[Twilight] Could not hydrate twilight context: no root match` — تحذير DEV موثق في المحرك
  نفسه، يتعافى عبر `ensureTwilightContextFromMatches`.
- **D1** وصف المنتج 677709975 في المتجر التجريبي مُهرَّب مرتين في بيانات سلة نفسها (`&lt;p…`).

## المرحلة 4: طبقة الإعدادات + المسودات + المحرر المرئي (مكتملة ✓)

**الافتتاح:** `http://<host>:5180/editor/` (أو `?path=/en/cart` للبدء من صفحة).

| الطبقة | الملف | الدور |
|---|---|---|
| نموذج الحالة | `server/theme-state.mjs` | محفوظ (`data/theme-settings.json` + `data/home-layout.json`) + مسودات لكل جلسة (TTL ساعة، revision، حد 32، 2MB) |
| التطبيق على API | `server/store-api/theme-overlay.mjs` | يدمج الحالة في `store/settings` (settings/color/font/customization) ويستبدل `component/list` بالتخطيط. `x-studio-raw` يتخطاه |
| واجهة المحرر | `server/editor-api.mjs` | schema · state · preview-state · save · discard · reset · export/import · upload · store-theme · store-blocks · events(SSE) |
| العميل في الصفحة | `client/studio-client.js` | يقرأ `_draft` ← رأس `x-studio-draft` ← عند SSE: removeQueries(store/home) + invalidate + router.invalidate (بلا reload) |
| المحرر | `editor/` (HTML+CSS+وحدات ES بلا تبعيات) | أُعيد بناؤه في المرحلة 6 بتصميم shiboub-twig — انظر أدناه |

**المحرر:**
- الإعدادات: مجموعات من عناوين `static` في twilight.json، الحقول من المخطط الرسمي، الشروط (`=`/`!=`) بنفس منطق `schema-types.ts`، نقطة «معدَّل» + استرجاع قيمة المتجر.
- الرئيسية: «تخصيص» يبدأ من عناصر المتجر الحالية، ثم ترتيب (سحب/أسهم)، إخفاء، تكرار، حذف، إضافة من 11 مكوّنًا في twilight.json أو العناصر المدمجة. الحقول: toggle/select/text/textarea/number/image(رفع)/link(`id__type`+`id`)/entities(قائمة المتجر أو ID)/collection(min/max، ترتيب)/readonly. العناصر المدمجة (photos-slider…) تُحرّر كـ JSON.
- الهوية: اللون الأساسي (+ reverse اختياري)، الخط (Dubai من CDN سلة؛ Cairo/Tajawal/Almarai/IBM Plex/Noto Kufi/Readex من Google — CDN سلة لا يملك غير dubai.css).
- الكود المخصص: `customization.css/js`.
- الشريط: صفحات سريعة، مسار، ar/en، سطح مكتب/جوال، حفظ (Ctrl+S)، تجاهل، تصدير/استيراد/إعادة. المسودة لكل تبويب (`sessionStorage`) وتُستعاد بعد إعادة تحميل المحرر. حفظ من تبويب آخر يُتبنّى إن لم تكن هناك تعديلات.

**إصلاح:** `store-theme` كان يطلب `store/settings` بلا `include[]` فيحصل على تجهيزة فارغة؛ الآن بنفس استعلام المحرك.

**الاختبارات (كلها ناجحة):**
- `npm run check:editor` ← مسار كامل من الواجهة: لون/خط حي بلا reload، مفتاح ← صنف `topnav-is-dark`، الشروط، تخصيص/حذف/تعديل شريحة/إضافة، حفظ، تجاهل، تنقل/جوال/لغة، 0 أخطاء. يعيد الحالة الأصلية في النهاية.
- `npm run check:live` ← SSR بالمسودة، تحديث حي 0.3–0.5s، عزل التبويبات، حذف المسودة.
- `npm run crawl` ← 23/23.

**التالي (المرحلة 5):** المزامنة الحية مع سلة (مع إصلاح B2/B3/B4 من Twig) + محاكاة السلة/الدخول/المفضلة.

## المرحلة 5: المزامنة الحية + محاكاة الزائر (مكتملة ✓)

**المبدأ (مُحدَّث في المرحلة 8):** في الوضع المحلي `mock` السلة والدخول والمفضلة والطلبات محاكاة محلية. أما `live`/`record` فـ**حقيقيان بالكامل بلا أي محاكاة** كالمحرك الرسمي — انظر المرحلة 8 (التصميم القديم «لا كتابة إلى سلة أبدًا» أُلغي بطلب صاحب المشروع).

| الطبقة | الملف | الدور |
|---|---|---|
| ترتيب الطلب | `server/store-api/index.mjs` | المحاكاة ← سياسة الكتابة ← (fixtures أو سلة عبر قاطع الدائرة) ← تذكّر المنتجات ← الطبقات |
| الاتصال بسلة | `server/store-api/upstream.mjs` | قاطع دائرة: أول فشل شبكة ← `down` لمدة 20s، والطلبات تذهب للمحلي فورًا (**B2**)، وتحليل JSON مرة واحدة (**B3**)، وحالة موحّدة `{state, reason, …}` (**B4**). لا يُمرَّر Authorization صعودًا |
| المحاكاة | `server/store-api/simulation.mjs` | جلسات `studio_sim` + JWT محلي HS256 (`sub` = معرّف الحساب كما يفحص SDK) + سلال/حسابات/مفضلة/طلبات في `.secrets/simulation.json` (0600) |
| طبقة الإعدادات | `server/store-api/sim-overlay.mjs` | `login.url` ← `/__studio/accounts`، و`user` ← الحساب إن كان JWT صالحًا |
| صفحات بديلة | `server/sim-pages.mjs` | `/__studio/accounts` (iframe نافذة `salla-login-modal` بنفس بروتوكول postMessage)، `/accounts/logout`، `/__studio/checkout` |
| المزامنة | `server/live-sync.mjs` + `server/routes-list.mjs` | زحف SSR بتوكن `x-studio-sync` ← كل ما يطلبه المحرك يُجلب من سلة ويُحفظ fixture (دمج)، مع نسخة احتياطية قبلها (آخر 5) واسترجاع |
| لوحة المحرر | تبويب «البيانات» | الوضع، حالة الاتصال، مزامنة بشريط تقدم، النسخ الاحتياطية، حالة المحاكاة وتصفيرها (تتحدث عبر SSE: `sync-progress`, `upstream`) |

**سياسة الكتابة (live/record):** أي طلب غير GET لم تخدمه المحاكاة، أو أي مسار خاص بالزائر (`USER_SCOPED`)، يُرد بـ `409 LOCAL_SIMULATION_ONLY`. الاستثناء قراءات POST الآمنة: `products/{id}/price` و`products/search`. وضع mock يبقى كما كان.

**المحاكاة — للتجربة:**
- رمز التحقق `1111` (`STUDIO_OTP_CODE`)، والكوبونات `STUDIO10` (10%) و`FREESHIP`. الشحن 25 ر.س ومجاني من 300، والضريبة 15% شاملة.
- الدخول من النافذة الرسمية بأي رقم ← حساب جديد ← تنتقل سلة الضيف للحساب (بنفس المعرّف). كما يستدعي SDK ‏`cart/{id}/assign` بنفسه.
- «إتمام الطلب» ← `cart/{id}/status` يعطي `checkout` ← `/__studio/checkout` ← صفحة الشكر للمحرك ← `/account/orders`.
- طلبات SSR الداخلية بلا كوكي لا تُنشئ جلسات. السلة لغير مالكها ← 404 `cart_not_found` كسلة.
- `quantity:-1` يعني غير محدود، و`sale_price:0` يعني لا تخفيض (كلاهما من ردود سلة الفعلية).

**النقاط (/api-studio):** `live` (تشخيص)، `sync` (POST ← 202، وGET للتقدم)، `restore`، `sim`، `sim/reset`، و`debug/modules` (فقط مع `STUDIO_DEBUG=1`).

**الاختبارات (كلها ناجحة):**
- `npm run check:sim` ← متصفح حقيقي يمر بـ: السلة ← النافذة الرسمية + OTP + تسجيل ← انتقال السلة ← المفضلة ← الدفع ← صفحة الشكر ← الطلبات ← الخروج. صفر طلبات كتابة إلى نطاقات سلة.
- المزامنة: 28 مسارًا ← 28 ردًا محفوظًا، بلا أخطاء، والنسخة الاحتياطية تُؤخذ أولًا.
- `crawl` 25/25 (أُضيف منتج متوفر ومنتج بخيارات). `check:editor` و`check:live` ناجحان.

**ملاحظات على المحرك الرسمي 1.0.122 (ليست من الاستوديو):**
- `ThankYouPage.tsx:92`: ‏`<SallaButton>` (div) داخل `<p>` ← تحذير ترطيب في كل صفحة شكر.
- `TestimonialsPage.tsx:27`: ‏`window` في `useState` أثناء SSR ← خطأ في السجل، والصفحة تُعرض على العميل.
- `salla-order-branch` يطلب `orders/undefined/pickup` في صفحة الشكر (404 غير ضار).
- تحذير ترطيب في `/account/wishlist` بعد إضافة تفاعلية (حالة SDK المحلية في localStorage).

**متبقٍ (اختياري):** خدمة SDK دون اتصال؛ قائمة `categories` في mock؛ عرض `offers/product/*` فارغًا عند غياب fixture؛ سكربت `capture` (أُزيل من package.json لأن ملفه غير موجود).

---

## لقطات الوضع الحي (2026-11-05)

- `npm run screenshots` (والاستوديو يعمل بـ `npm run start:live`) ← `scripts/screenshots.py` ثم `scripts/make-album.py`.
  الناتج: `~/project/screenshots-live/NN-*.png` (37 لقطة صفحة كاملة) + `manifest.json` + `album.pdf`.
- الأقسام: زائر (01–18) · عميل بمحاكاة محلية (19–25: سلة، دفع، شكر، طلباتي، تفاصيل طلب، مفضلة، ملف) · جوال 390px (26–27) · المحرر (28–40، بتصميم shiboub-twig: ليلي ثم فاتح — `screenshots.py --editor-only` يعيدها وحدها).
- **الدخول في السكربت يمرّ بنافذة سلة الحقيقية** (OTP 1111). وضع كوكي `token` يدويًا لا يكفي:
  SDK يقرأ التوكن من تخزينه (`salla.storage`) لا من الكوكي — بلا توكن مخزَّن وفي وضع sessionless
  يطلق `auth::token.invalid` فيمسح المحرّك الكوكي ويعود زائرًا (سلوك سلة نفسه، ليس خللًا عندنا).
- **إصلاح محاكاة `GET orders/{id}`**: كانت تعيد `{order: …}` فانهارت صفحة تفاصيل الطلب في SSR
  (`order.actions` undefined). الآن كسلة: مع ترويسة `s-theme-type` يعود `Order` نفسه في `data`،
  وبدونها (findForComponents) شكل Twig (`twigOrder`) الذي تقرؤه `salla-order-totals-card` وعناصر الصفحة.
- ذاكرة الـ sandbox (2GB): لقطة الجوال بكثافة 2x لصفحة طويلة أسقطت عملية الاستوديو (OOM) — صارت 1.5x
  ويُغلق سياق العميل قبلها.
- **سدّ كتابة المتصفح إلى سلة (live)**: `salla.analytics.log` في SDK يرسل إلى `https://st.salla.dev/api/s/track` مباشرة
  (مضيف مثبَّت، لا يمرّ بـ Store API) — ظهر في `check:sim` بالوضع الحي. `client/studio-client.js` يجيب الآن محليًا
  (200 `{}`) على أي طلب غير GET أو `sendBeacon` إلى نطاق `salla.(dev|sa|com|network)` خارجي، ويسجّله في `window.__studioBlocked`.
- محاكاة `GET orders/{id}/pickup` ← 404 (طلبات المحاكاة ليست استلامًا من الفرع) بدل 409 في الوضع الحي.
- `check:sim` في الوضع الحي: **نجاح** (المتبقي: تحذيرا hydration المعروفان من المحرّك الرسمي 1.0.122).


## المرحلة 6: محرر الثيم بتصميم ووظائف shiboub-twig (مكتملة ✓)

**المرجع:** `shiboub-twig/dev/editor/` — نُقل `editor.css` كما هو (نظام التصميم v2: ليلي #0f141a + فيروزي، وفاتح عبر
`html[data-ed-theme=light]`) مع قسم إضافات React في آخره، وأُعيدت كتابة `index.html` بنفس البنية والمعرّفات.
الكود القديم محفوظ في `~/project/_ref/old-editor/` (حُذف `editor/editor.js`).

| الوحدة | الملف | الدور |
|---|---|---|
| الحالة | `editor/js/core.js` | `ED`، commit/undo/redo (دمج كتابة الحقل)، المسودة (preview-state)، الحفظ، الإطار والرسائل |
| الشريط الجانبي | `js/sidebar.js` | شريط أيقونات + صفحات منزلقة (جذر/محرر مكوّن/مكتبة/كتالوج)، عرض 300–720 قابل للسحب، طي، تلميحات |
| الحقول | `js/fields.js` | كل أنواع twilight.json: toggle/select/نص ar-en/رقم/لون/أيقونة/صورة (رفع + معرض)/رابط/عناصر (منتجات، تصنيفات…) بمنتقي الكتالوج/مصدر المنتجات/collection بترتيب وطي وتكرار |
| الصفحة الحالية | `js/home.js` | هيكل الصفحة كما في محرر سلة (ترويسة ← أقسام ← تذييل)، عناصر الرئيسية من component/list بكل الإجراءات (أول تعديل ينسخها لتخطيط محلي)، مكوّنات المحرك المدمجة حسب features، مكتبة بمعاينات، صفحات المنتج/التصنيف/الصفحات: المواضع (hooks) + نطاق «أساسي للنوع / العنصر المعاين فقط» |
| التصميم | `js/design.js` | الهوية (store: الاسم/الوصف/الشعار/الأيقونة/الشبكات/قنوات الدعم)، الألوان (+ لوحات جاهزة، عكسية، is_dark)، الخطوط (+ Google)، مجموعات إعدادات twilight.json مع مؤشر/استرجاع «معدّل»، نافذة إعدادات المجموعة |
| القوائم | `js/menus.js` | الهيدر والفوتر لكل لغة، ترتيب/فرعي/حذف/استعادة قائمة المتجر |
| اللوحات | `js/panels.js` | الكود المخصص (Ctrl+Enter)، الرصد الحي (Vite HMR)، الإحصاءات، المحاكاة، إعدادات المعاينة (شريط التمرير، اللغة، تنبيه HMR) |
| الإطار | `js/chrome.js` | قائمة الصفحات (26)، الأجهزة، 🌙 المعاينة، سمة المحرر، شارة المصدر الحي، نافذة API (الوضع/المتجر/اختبار/مزامنة/استرجاع)، فحص التوافق، تصدير/استيراد/إعادة، SSE |

**الخادم (طبقات جديدة، لا كتابة إلى سلة):**
- `data/page-layouts.json` (hooks) و`data/store-overrides.json` (menus + store) — ضمن الحالة نفسها (مسودة/حفظ/استيراد).
- `theme-overlay.mjs`: `hookBlocksOverlay` (component/list?hooks=…&product_id=…)، `menusOverlay` (menus/header|footer بشكل سلة الكامل)، دمج الهوية في store/settings، وتوطين الحقول `{ar,en}` بلغة الطلب.
- `editor-extras.mjs`: `pages` · `store-menus` · `store-info` · `gallery` · `icons` · `compat` (8 فحوص، أولها فحص manifest الرسمي من المحرك).
- `/api-studio/status` يعيد `engine` (نسخة @salla.sa/twilight-theme-engine المثبتة).

**اكتشاف مهم — شكل component/list:** سلة لا تسطّح حقول المكوّنات المخصصة بـ `s-theme-type: react` وحده؛ تلزمها
ترويسات الـ SDK أيضًا (`s-source: twilight` / `s-app-*`)، وإلا عادت ملفوفة `{component:{…}}`. لذا:
`upstream.mjs` يصدّر `ENGINE_HEADERS` (نفس sharedHeaders في المحرك) لكل طلب داخلي، و`responseShape()` يفصل
مفتاح الكاش (`engine` / `~partial` / `~twig`)، ولا تُحفظ fixtures لـ component/list إلا بشكل المحرك.

**عميل الاستوديو:** التحديث في المكان كان يزيل استعلامات `home*` كلها — فاستعلام `['home','blocks',hook,scope]`
(أقسام صفحات المنتج، تُحمّل في المتصفح فقط عبر `PageBlocks`) ينفصل عن مراقبه ولا يُعاد جلبه. الآن يُزال فقط ما لا
مراقب له (ما تحمّله loaders)، ويُبطل ويُعاد جلب الباقي.

**الفحوص:** `check:editor` أُعيد كتابته للواجهة الجديدة (40 فحصًا: تحميل، لون/خط/إعداد/شروط، إخفاء/تعديل شريحة/
إضافة من المكتبة، القوائم، الحفظ إلى الملفات الثلاثة، التراجع، قسم مضاف في صفحة منتج، جوال، التوافق، API، اللغة،
0 أخطاء) — ناجح. `crawl` 25/25، `check:sim`، `check:live` ناجحة.

**ملاحظة:** لا يوجد حدث SSE باسم `sim-change` في الخادم؛ لوحة المحاكاة تقرأ `/api-studio/sim` عند فتح التبويب.

**تحديث لوحة المعاينة (canvas):** `--ed-bg-2` و`--ed-canvas` في السمتين صارتا طبقات: شبكة نقاط 18px أهدأ +
وهج فيروزي (لون المحرر) من جهة الشريط الجانبي + وهج نيلي بارد مقابل + تدرّج رأسي بدل اللون المسطح.
الليلي `#10141b→#0a0d12` (كان `#090b0f` أغمق من اللوحات فيبدو فراغًا)، والفاتح `#f4f6f9→#e9edf2`.
متغيّران جديدان: `--ed-frame-ring` (حلقة 1px حول الإطار تفصل صفحة المتجر البيضاء) و`--ed-device-bezel`
(إطار الجوال/التابلت: أبيض في الفاتح، `#1f2530` في الليلي). أُعيد تصوير 28–40 وبناء `album.pdf`.

**خيار «إطار الجوال والتابلت»** (إعدادات المحرر ← مظهر المعاينة): مفتاح يُظهر/يخفي إطار الجهاز حول معاينة
الجوال والتابلت (`data-bezel` على `#preview-frame-wrap`، يُحفظ في `localStorage['ed-device-bezel']`، افتراضيًا ظاهر،
ويتزامن بين التبويبات). صار سُمك الإطار (9px جوال / 11px تابلت) يُضاف **خارج** عرض الجهاز عبر `--bezel`، فتبقى الصفحة
داخله 390px / 834px تمامًا في الحالتين (كانت 372px مع الإطار). `check:editor` يتحقق من ذلك (42 فحصًا).

## المرحلة 7: مراجعة وفحص شامل للمحرك والمحرر (2026-11-05)

قراءة كاملة لكل وحدات `server/` و`store-api/` و`studio.mjs` و`client/` ووحدات المحرر، ثم فحوص تشغيلية حيّة
(مسح كل صفحات المحرر × لغتين، مجسّات أمان، ملف CPU، قياس تأخر حلقة الأحداث والذاكرة).

### أخطاء أُصلحت
| # | الملف | المشكلة | الإصلاح |
|---|---|---|---|
| R1 | `store-api/upstream.mjs` | الدائرة القاطعة بقيت `down` 20 دقيقة وسلة تجيب في 0.4s (الفحص الخلفي لم يُحسم) | نصف مفتوح: بعد التهدئة يمر طلب حقيقي واحد كتجربة؛ سقف صارم للفحص + إعادة جدولة في finally؛ تسجيل الانتقالات |
| R2 | `store-api/index.mjs` | المحرك يتخلى عن طلبات SSR بعد 5s ومهلتنا لسلة 8s → صفحات ناقصة رغم وجود البيانات محليًا | مهلة 3s (`STUDIO_LIVE_DEADLINE_MS`) حين يوجد كاش/fixture مطابق؛ رد سلة المتأخر يملأ الكاش؛ دمج الطلبات المتطابقة المتزامنة (3 طلبات → طلب سلة واحد) |
| R3 | `ssr-runtime.mjs` | مغادرة العميل أثناء البث لا تلغي `request.signal` (يُربط بـ req فقط) → عارض TanStack حي حتى «Stream lifetime exceeded» 120s | إلغاء الإشارة عند `res.close` قبل الاكتمال؛ إسكات أخطاء الإلغاء المتوقعة |
| R4 | `editor/js/chrome.js`، `editor.js` | `/^\/en(\/|$)/` على مسار يشمل الاستعلام: `/en?intended_to=…` يُقرأ عربيًا فتنقلب لغة المحرر بصمت | الحد `(?=[/?#]|$)` في 4 مواضع |
| R5 | `editor-extras.mjs` + `home.js` | المحرك نقل `/offers` و`/latest-products` و`/most-sales-products` إلى `/products?source=` (301): قفزة إضافية وكشف الصفحة يعطي «كل المنتجات» | المسارات النهائية مباشرة + الكشف يقرأ `source` + «كل المنتجات»↔«وصل حديثًا» حسب اختيار المستخدم (`ED.pendingPage`) |
| R6 | `editor/js/chrome.js` | فشل جلب قائمة الصفحات عند الإقلاع يُبتلع → قائمة فارغة طوال الجلسة | إعادة المحاولة عند الفتح مع رسالة تحميل/خطأ وزر «إعادة المحاولة» |
| R7 | `editor-api.mjs` | `Origin: null` (إطار معزول على موقع آخر) كان يمر | يُرفض؛ ويُرفض أيضًا `Sec-Fetch-Site: cross-site` |
| R8 | `studio-api.mjs` | `readJsonBody(...).catch(() => ({}))` يبتلع 413/JSON التالف → 200 مضلّل بجسم فارغ؛ و`req.destroy()` يقطع المقبس قبل رد 413 | قارئ موحّد (64KB → 413، تالف → 400) + غلاف أخطاء للمسارات + `connection: close` بدل قطع المقبس |
| R9 | `ssr-runtime.mjs` | `intended_to` يُبنى بـ https لأي مضيف غير loopback (المحرك) → الجوال عبر 192.168.x.x يعود بعد الدخول إلى https غير موجود | تصحيح البروتوكول في ترويسة Location فقط |
| R10 | `routes-list.mjs`، `live-sync.mjs` | الصفحة التعريفية `pages/{id}` لا تُسجَّل في المزامنة → 503 عند انقطاع سلة | أضيفت للمسارات (ar+en): المزامنة 30/30 |
| R11 | `design.js` | `settingRows` يقيّم الشروط بمنطق خاص يختلف عن حقول المكوّنات | يستخدم `conditionsMet` الموحّد |
| R12 | `studio.mjs` | أخطاء ky يطبعها المحرك كاملة (~60 سطرًا لكل مهلة) | تُختصر إلى سطر «الاسم: الرسالة» (التفاصيل بـ `STUDIO_VERBOSE=1`) |

(وما سبقها في الجولة نفسها: F1 فك UTF-8 مجزأ، F2 رد فارغ، F3 روابط `javascript:` في القوائم، F5 تقاطع أنواع fixtures،
F6 دمج سلة يتجاهل الخيارات، F7 حماية `/api-studio`، F8 احتواء مسار المحرر، F10 سجلات تتبّع المحرك.)

### أدوات تشخيص جديدة
- `/api-studio/status` → `event_loop` (p50/p99/max منذ آخر قراءة)، `memory`، `live_cache`.
- `/api-studio/debug/profile?ms=10000` (مع `STUDIO_DEBUG=1`): أثقل الدوال بالزمن الذاتي.
- `scripts/`: لا تغيير؛ سكربت المسح التشغيلي في `_ref/sweep2.py` (دفعات بمتصفح جديد).

### نتائج
- crawl **26/26**، editor-check **نجاح**، sim-check **نجاح**، live-check **نجاح**، browser-check: 0 HTTP≥400، 0 أخطاء صفحة.
- مسح المحرر: كشف الصفحة **50/50** بعد R4 (49/50 قبله)، 0 أخطاء صفحة، 0 ردود ≥500.
- مجسّات الأمان: 10/10 (403 للمضيف/الأصل المخالف و`Origin: null` و`cross-site`؛ 413؛ 400؛ 404 لاجتياز المسار).
- البطء التصاعدي في المسح الطويل داخل الصندوق = ضغط ذاكرة (2GB: Node ~790MB + Chromium 350–480MB → متاح 43–60MB)،
  لا تسرّب: ذاكرة Node ثابتة. على جهاز عادي لا يظهر.

### ملاحظات على المحرك الرسمي (لا تُعدَّل)
- `useWishlist.ts:61` — `getServerSnapshot = () => []` مصفوفة جديدة كل مرة → تحذير React «should be cached».
- `request-host.ts` `requestOriginOf` يفترض https لغير loopback (عالجناه في طبقتنا، R9).
- twilight-components 3.0.28 `salla-reviews-page` → `animateReviewCards` ينهار حين لا توجد مراجعات (المتجر التجريبي 0).
- `[Twilight] Could not hydrate twilight context: no root match` — تحذير DEV يتعافى ذاتيًا.

### ملاحظة على كود الثيم (لم يُعدَّل — الثيم يبقى كما هو قابلًا للرفع)
- `app/components/common/CarouselDots.tsx` `pageCount(visible)`: حين يُقاس المسار قبل تخطيطه
  (`clientWidth = 0` و`scrollWidth > 0` في `ScrollCarousel.tsx:50`) يصبح `visible = 0` → `1/0 = Infinity`
  → `Array.from({ length: Infinity })` → **RangeError: Invalid array length** فيظهر مربع
  «Home Component Error: products-slider». سباق نادر (ظهر مرة واحدة تحت ضغط ذاكرة أثناء التصوير ولم يتكرر في 3 محاولات).
  الإصلاح المقترح لصاحب الثيم (سطر واحد):
  `return !(visible > 0) || visible >= 0.99 ? 1 : Math.ceil(1 / visible - 0.05);`

### التصوير في صندوق 2GB
- قُتل الاستوديو مرتين بـ OOM (node ~850-890MB + Chromium أثناء لقطة صفحة كاملة).
- الحل: الاستوديو بـ `node --max-old-space-size=700 studio.mjs` (يبقى 700-770MB) + `CHROME_ARGS` في
  `scripts/screenshots.py` (إطفاء `site-per-process`، حد العارضات، حد ذاكرة JS) + تسخين مسبق.
  على جهاز عادي لا حاجة لأيٍّ من ذلك.
- النتيجة: 40/40 لقطة (39×200 + 404 مقصودة)، الألبوم 72 صفحة + غلاف.

## المرحلة 8: الوضع الحي حقيقي بالكامل — بلا محاكاة (2026-11-06)

**الطلب:** في الوضع الحي يكون المحرك حقيقيًا كالمحرك الرسمي: الدخول والتسجيل واللغة والعملة والبحث والسلة وغيرها تذهب إلى سلة الحقيقية.

### المعمارية (مطابقة للرسمي)
| الطبقة | في الوضع الحي |
|---|---|
| SDK سلة (`salla.cart/wishlist/auth/currency…`) | يكلّم `https://api.salla.dev/store/v1/` **مباشرة** (`store.api` في طبقة الإعدادات) |
| نافذة الدخول/التسجيل | iframe ‏`accounts.salla.com` الرسمي (`login.url` من إعدادات المتجر) — OTP حقيقي إلى البريد |
| طلبات المحرك (ky، SSR وعميل) | عبر `/store/v1` في الاستوديو = **وكيل شفاف HTTP/2** لكل الطرق (GET/POST/PUT/DELETE) بكل الترويسات غير القفزية (Authorization، currency، s-scope-*، User-Agent…) — الوكيل لا يغيّر إلا ما يخص إعدادات المحرر (twilight.json/المسودات/التخطيط) |
| العملة | SDK يطلب `?change_currency=` من `store.url` ويكتب كوكي `s-curr`؛ المحرك يرسل ترويسة `currency` |
| الدفع والطلبات | صفحات سلة نفسها؛ `/__studio/accounts` و`/__studio/checkout` تعيدان 410 خارج mock |

### ملفات تغيّرت
- `server/store-api/upstream.mjs`: `node:http2` (جلسة واحدة معاد استخدامها + إعادة محاولة)، `rawFetch` يعيد `{status, body, raw, contentType, empty, headers}`، تمرير ترويسات الرد المهمة (`retry-after`، `x-ratelimit-*`، `s-ray`، `content-language`…).
- `server/store-api/index.mjs`: `real = mode !== 'mock' && !syncing` ⇒ تخطي المحاكاة وسياسة 409؛ الكاش للقراءات العامة فقط بمفتاح يشمل العملة والنطاق والنسخة واللغة؛ الردود الخام/الفارغة تمر كما هي؛ لا رجوع إلى fixtures لطلبات العميل الخاصة؛ `mirrorTokenCookie` (انظر أدناه).
- `server/store-api/overlays.mjs`: `store.api` = عنوان سلة الحقيقي في الحي.
- `server/store-api/sim-overlay.mjs` و`server/sim-pages.mjs`: المحاكاة في mock فقط.
- المحرر: `chrome.js` يطبّع بادئة `/dev-<username>` (انظر localhost)، ولوحة «الحالات» تعرض «الزائر — اتصال حقيقي بسلة» في الحي (لا OTP ثابت ولا زر تصفير)، ونصوص نافذة «مصدر البيانات» و«حول» محدّثة.

### دروس مهمة (لا تُكرَّر)
1. **جدار سلة (WAF):** `auth/*` عبر HTTP/1.1 ⇒ 403. لذلك الوكيل HTTP/2.
2. **Cloudflare 429:** تكرار طلبات `auth/*` يحظر مؤقتًا — لا تختبر الدخول في حلقة.
3. **Cloudflare 1010:** وكلاء المستخدم غير المتصفحية (`Python-urllib`، أحيانًا `curl`) مرفوضون من سلة نفسها، والوكيل الشفاف يمرر UA العميل ⇒ السكربتات يجب أن ترسل `user-agent: Mozilla/5.0 …`.
4. **تسميم الكاش (أُصلح):** كان الكاش يخزّن كل رد < 500، فخُزّن 403 سببه UA أداة وأُعيد لكل المتصفحات بعدها. الآن `cacheable()` = **2xx أو 404 JSON فقط**؛ 401/403/429 وصفحات Cloudflare الخام لا تدخل الكاش ولا تُستعمل احتياطًا ولا تُسجَّل fixtures.
5. **كوكي token:** المحرك يكتبه `Secure` فيُسقطه المتصفح على http ⇒ `mirrorTokenCookie` يعيد كتابته بلا Secure لطلبات http غير localhost، **فقط إذا كان الرد < 400**.
6. **نافذة الدخول تتطلب localhost:** تطبيق `accounts.salla.com` (store-auth، الدالة `xd`) لا يثق بالصفحة الأم إلا إن كانت: `localhost`، `*.salla.(sa|dev|com|network)`، `salla.design`، `*.salla.group`، `(salla|store).test`، أو نطاقًا مخصصًا مسجّلًا لمتجر سلة (يُفحص بـ `store/settings` وترويسة `store:<host>`). غير ذلك (`studio.test`، `127.0.0.1`، روابط المعاينة السحابية) ⇒ النافذة تبقى «Loading...». هذا قيد أمني من سلة نفسها، تمامًا كـ `salla theme dev` ⇒ **افتح `http://localhost:5180/editor`**.
7. **localhost ⇒ `/dev-<username>/`:** المحرك الرسمي يحوّل مسارات localhost إلى `/dev-vgckq3fssfhjewwi/{lang}/…` (اصطلاحه المحلي). الاستوديو يخدمها، والمحرر يطبّع البادئة في `onFrameLocation` و`localPath`.
8. `/checkout/thank-you/123` ⇒ 410 HTML من سلة نفسها (نفس الرد مباشرة) — ليس منعًا منا.

### الفحص: `scripts/live-real-check.py` (متصفح حقيقي على localhost، الوضع الحي فقط)
**19/19 ✓** — الإعدادات (`store.api`/`login.url`/guest)، مسار `/dev-` · زر «أضف إلى السلة» ⇒ `api.salla.dev/cart/<id>/item/95914169/add` 200 ورقم سلة حقيقي · صفحة السلة (مصدر live) · السعر = سلة (120 ر.س) · نافذة اللغة والعملة الحقيقية (USD + English + «موافق») ⇒ كوكي `s-curr=USD` و`/en` والسعر 31.95 USD = سعر سلة · البحث 24 نتيجة · iframe ‏accounts.salla.com بنموذج حقيقي · صفر طلبات محاكاة (53 طلبًا: 25 SDK مباشرة + 22 عبر الوكيل).

**انحدار:** crawl 26/26 · live-check نجاح · editor-check نجاح · browser-check (0 HTTP≥400، 0 أخطاء) · محرر على localhost (كشف الصفحة/اللغة مع البادئة) · `sim-check` في mock نجاح (الوضع المحلي لم يتغير).

### غير ممكن آليًا هنا
الدخول الكامل يتطلب OTP حقيقيًا يصل إلى بريد العميل — يُجرَّب يدويًا على localhost.


---

## جولة التدقيق 2026-11-26 — الخطوتان 4 و5 (سجل الإكمال)

### الخطوة 4: تغطية النواقص الجانبية في mock (P1-3)
- `server/store-api/fixtures.mjs` ← `findSideFixture(req)`: للمسارات الجانبية المعروفة
  (`/offers/product/{id}` · `/products/{id}/cashback-offer` · `/rating/summary/{id}` ·
  `/orders/{id}/shipments`) يُعاد عند غياب fixture المعرّف بالضبط: (1) fixture لنمط المسار
  نفسه (معرّف آخر — شكل حقيقي مسجّل من live، تفضيل نفس اللغة) أو (2) شكل فارغ صالح.
  **mock فقط** — live/outage لا يمرّان هنا (الصرامة كما هي؛ `Fix-#2`).
- `server/store-api/index.mjs` ← فرع mock يستدعي `findSideFixture` بعد `findFixture`؛
  المصادر الجديدة `mock~pattern` / `mock~empty` (تظهر في `x-studio-source`).
- المكوّنات: شارات العروض/التقييم/الكاش باك تُعامل `data` كقائمة (فارغ = لا شارة)؛
  شحنات الطلب `data?.length ? data.map(…) : twig.shipping ? […] : []` ← `data:[]` آمن.
- اختبار: `tests/side-fixtures.test.mjs` (8 حالات: نمط/لغة/فارغ/عدم وراثة 404/صرامة المسارات الرئيسية/GET فقط).
- النتيجة: `sim-check` بعد الإصلاح ← **`ردود 4xx من Store API: لا شيء`** (كانت 3×404).

### الخطوة 5: تلميع P3 + توثيق
- `studio-api.mjs`: `simSummary()` يُستدعى مرة واحدة في `/api-studio/status` (كان مرتين).
- `theme-state.mjs`: `loadSaved()` مرة واحدة في `saveState` (كان مرتين).
- `theme-overlay.mjs`: `shapeSignature` من `indexOf` متكرر (O(n²)) إلى خريطة ترتيب
  (O(n log n)) — النتيجة مطابقة تمامًا (أول ظهور في المصفوفة المرتبة).
- `upstream.mjs`: حجز «التجربة الوحيدة» ذريًا (`upstreamGate(reserve)`) — طلبات متزامنة
  بعد انتهاء التهدئة لا تحجز كلها تجربة معًا (stampede)؛ وتوسّع `try` ليغطي بناء
  الترويسات حتى لا يعلق `trialInFlight` لو فشل البناء قبل الشبكة.
- `package.json` (الجذر): `"engines": { "node": ">=22.22" }` (وفق README؛ محرك `engine/` كان موثّقًا).
- **قرار (P3-13) — استيراد `router-lifecycle` يبقى ثابتًا**: الاستيراد الديناميكي داخل
  الحارس يفتح سباقًا حقيقيًا: `subscribe('onRendered')` قد يُسجَّل بعد أول رسم فلا يصل
  `rendered` أبدًا وتبقى `ready.promise` عالقة (يُفضَّل وقتها رفض المهلة 30 ثانية) —
  الاستيراد الحالي محمي بـ `import.meta.env.DEV` ويتخلّص منه tree-shake في الإنتاج، فالفائدة
  نظريّة والمخاطر حقيقية. يُعاد فتحه فقط لو صار الاستيراد غير شرطي.

### P1-2 (توثيق كما خُطط): استدعاءات SDK المباشرة تتجاوز طبقات المحرر
بعض عناصر الواجهة (قوائم/فوتر/مبدّل العملات) تُنشئ عناصر Salla SDK عبر سكربتات رسمية
داخل الصفحة **بلا مرور بـ `applyOverlays`** — أي إخفاء/إعادة تسمية من المحرر لا يمسّها.
هذا سلوك رسمي للـ SDK (وهو مصدر مشكلة التعارض `salla-social-share` الموثّقة في
`ENGINE-AUDIT-2026-11-26.md` §3) — للتحكم الكامل يلزم توجيه الاستدعاء محليًا عبر
`__studio.salla` (المزوّد في runtime config) أو تعديل المكوّن في الثيم.
