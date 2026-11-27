# دليل النشر الحقيقي — شيبوب على استضافة بدوكر

> هذه الحاوية تشغّل **الاستوديو كاملاً** في وضع حي حقيقي: الثيم (SSR) + ‏Store API (وكيل إلى `api.salla.dev`) + المحرر. لا محاكاة داخل الصورة، ولا أسرار مضمّنة — كل حالة تُشغَل كـ volume.
>
> كل سلوك «المضيف/الأصل/الترويسات المُعاد توجيهها» الموثّق هنا **مُختبَر فعلياً** (9/9 نجحت — انظر §7).

---

## 1) المتطلبات

| البند | القيمة |
|---|---|
| مُنشئ الحاويات | Docker 24+ أو Podman (linux/amd64 أو arm64) |
| الذاكرة | **2GB** للحاوية (المحرك يصل ~1.1–1.2GB RSS مع Vite+SSR) |
| المنفذ | واحد فقط (`5180` افتراضياً) |
| الشبكة | خروج إلى `api.salla.dev` و`cdn.salla.sa` و`accounts.salla.com` (وضع live) |
| Node داخل الصورة | 22.22+ (تُفحص صراحة وقت البناء) — لا تحتاج Node على المضيف |

---

## 2) البناء والتشغيل

```bash
# 1) إعداد البيئة (إلزامي: نطاقك العام)
cp .env.example .env
$EDITOR .env                      # عدّل STUDIO_ALLOWED_HOSTS و HOST_PORT و SALLA_STORE_ID

# 2) البناء والإقلاع
docker compose up -d --build

# 3) المتابعة
docker compose ps                 # healthy بعد الإقلاع البارد (~30–90 ثانية)
docker compose logs -f studio
```

بدون `STUDIO_ALLOWED_HOSTS` يرفض `compose` الإقلاع برسالة واضحة — مقصود: بدون النطاق تردّ كل الصفحات والمحرر بـ403 من Vite.

---

## 3) متغيرات البيئة

| المتغيّر | الافتراضي | الوصف |
|---|---|---|
| **`STUDIO_ALLOWED_HOSTS`** | *(إلزامي)* | المضيفات المسموحة للطلبات **المعدِّلة** ولقائمة `allowedHosts` في Vite. فاصلة بين نطاقات. `example.com` يشمل فروعها (`shop.example.com`). تُقبل أيضاً loopback والخاصة و`*.e2b.app`/`*.test`/`*.local` بلا تعريف. |
| `HOST_PORT` | `5180` | المنفذ على المضيف (داخلي الحاوية ثابت 5180). |
| `STUDIO_DATA_MODE` | `live` | `live` = اتصال حقيقي بسلة · `mock` = محاكاة محلية كاملة · `record` = تسجيل. يُغيَّر أثناء التشغيل من المحرر/`POST /api-studio/mode` أيضاً. |
| `SALLA_STORE_ID` | `1510890315` | معرّف المتجر. |
| `NODE_OPTIONS` | `--max-old-space-size=1536` | سقف كومة الـ JS (ضمن 2GB الحاوية). |
| `STUDIO_VERBOSE` | `0` | `1` = تفاصيل أخطاء المحرك الكاملة (لا تُغرق السجل عادةً). |
| **`STUDIO_ADMIN_BASIC`** | *(فارغة)* | **مصادقة الإدارة** لسطح المحرر وواجهاته: `user:password`. فارغة = معطّلة (تطوير محلي). على أي استضافة عامة: **اضبطها إلزامياً** — بدونها `GET /editor` و`/api-editor/*` و`/api-studio/*` مفتوحة لكل من يصل للخادم (الحارس وحده يوقف CSRF/DNS-rebinding لا الطلب المباشر). المتصفح يطلب الدخول مرة واحدة ثم يُرفق الاعتماد تلقائياً في كل الطلبات بعدها (لكل من الصفحة و`EventSource`). صفحات الزوار `/ar` و`/en` و`/store/v1/*` تبقى مفتوحة دائماً. |
| `HOST` / `PORT` | `0.0.0.0` / `5180` | تُضبط داخل الصورة؛ لا تحتاج تغييراً عادةً. |

---

## 4) المضيف والأصل (cross-origin) — القواعد المُختبَرة

المحرك يفرض **ثلاث طبقات** (مُختبَرة حيّاً — راجع جدول الفحص أدناه):

- **القراءات (GET/HEAD)** تُقيَّد بالمضيف أيضاً (SEC-1 — أُغلق2026-11-27): `/editor` و`/api-editor/*` و`/api-studio/*` و`/__studio/*` ترد403 لأي مضيف غير معرّف — الصفحة والأصول والبيانات كلها.
- **الطلبات المعدِّلة** (POST/PUT/DELETE) طبقتان إضافيتان:

1. **المضيف**: `Host` (وإن وُجد `X-Forwarded-Host`) يجب أن يمر `hostAllowed` — loopback · شبكة خاصة · `*.e2b.app|test|local|localhost` · أو ما في `STUDIO_ALLOWED_HOSTS`.
2. **الأصل**: إن أُرسل `Origin` يجب أن **يطابق** المضيف (`Host` أو `X-Forwarded-Host` إن وُجد) حرفاً بحرف — يمنع CSRF. `Origin: null` مرفوض. `Sec-Fetch-Site: cross-site` مرفوض. غياب `Origin` مسموح (أوامر سطر/سيرفر).
3. **Vite**: نفس المتغيّر يغذّي `server.allowedHosts` — بدونه يرد Vite على أي مضيف عام بـ «Blocked request».

### نتائج الفحص الحي (مُعاد تنفيذها على هذا الكود)

| # | الحالة | النتيجة |
|---|---|---|
| 1 | `GET /ar` + `Host: shop.example.com` (مع القائمة) | ✅ 200 (525KB) — وبدون القائمة: 403 من Vite |
| 2 | `POST /api-studio/mode` + مضيف عام + `Origin` مطابق | ✅ 200 (تمر) |
| 3 | `POST` + `Origin` مخالف للمضيف | ✅ 403 `cross-origin` (CSRF محجوب) |
| 4 | عبر وسيط: `Host: 127.0.0.1` + `X-Forwarded-Host: عام` + `Origin: https://عام` | ✅ 200 (طوبولوجيا الـ proxy مدعومة) |
| 5 | `POST` + `Host: evil.example.com` | ✅ 403 (DNS-rebinding محجوب) |
| 6 | `GET /ar` + مضيف خبيث | ✅ 403 من Vite |
| 7 | `GET /api-editor/state` + `GET /editor` بمضيف خبيث | ✅ **403** (SEC-1 أُغلق — كانا مفتوحين) |
| 8 | HTML خلف `X-Forwarded-Proto: https` | ✅ 9 روابط `https://` وصفر `http://` (لا محتوى مختلط) |
| 9 | `publicOrigin` بترويسات الوسيط | ✅ `https://shop.example.com` |

### قواعد سريعة لواجهتك
- **كل شيء من نفس النطاق** (الصفحة والمحرر والـ API في `https://نطاقك`) → لا تحتاج أي إعداد CORS إضافي؛ هم نفس الأصل.
- نطاق آخر يستدعي `POST /api-studio/*` أو `/api-editor/*` → **سيُرفض 403** بحكم `Origin ≠ Host` (سلوك مقصود، لا تُعطله).
- لتغيير نطاقات مسموحة: عدّل `.env` وأعد `docker compose up -d` (القراءة عند الإقلاع).

---

## 5) خلف reverse proxy (nginx)

```nginx
server {
    listen 443 ssl http2;
    server_name shop.example.com;

    # ssl_certificate ...;

    location / {
        proxy_pass http://127.0.0.1:5180;
        proxy_http_version 1.1;

        # أساسيات: اترك Host كما هو + أخبر المحرك بال,proto العام
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-Host  $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;

        # SSR وبث الصفحة: لا تخزن ولا تقطع
        proxy_buffering off;
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;

        # SSE (/api-editor/events) وبث Vite/HMR عبر websocket
        proxy_set_header Upgrade    $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
```

ملاحظات:
- **`X-Forwarded-Proto: https` إلزامي** ليعمل: بناء الروابط `https://` · إضافة `Secure` لكوكيز الجلسة (`studio_sim`/`token` تقرأ `x-forwarded-proto`) · عدم ظهور محتوى مختلط.
- إن أعاد الوسيط `Host` إلى عنوان داخلي (بعض اللوحات) فلا بأس: الصلاحية تُفحص على `X-Forwarded-Host` أيضاً — لكن **لا تنسَ إدراجه في `STUDIO_ALLOWED_HOSTS`**.
- لا تضع أمام الحاوية `proxy_cache` لمسارات HTML/SSE.
- القراءات كانت مكشوفة (§9) — **أُغلق بـ SEC-1**: كل `GET` للإدارة يرد403 بمضيف غير معرّف. لطبقة إضافية على مستوى nginx (خيارية): `auth_basic` لـ `/editor` و`/api-editor/` — أو الأفضل: اضبط `STUDIO_ADMIN_BASIC` (§3) فيترك المحرك الأمر كله بنفسه.

---

## 6) HTTPS والكوكيز

- كوكيز الجلسة (`studio_sim` HttpOnly · `token`SameSite=Lax) تحمل `Secure` **تلقائياً** عندما يرى الخادم `x-forwarded-proto: https` — بلا إعداد.
- على http مباشر (اختبار محلي) تُكتب بلا `Secure` كي لا تسقط — نفس المنطق.
- الكوكيز لا تُشارَك مع نطاقات أخرى (SameSite=Lax + Path=/) — لا تعديل مطلوب.

---

## 7) خريطة cross-origin الخارجية (سلوك مقصود)

| الاتجاه | الأصل | ماذا يحدث |
|---|---|---|
| الصفحة/المحرر → `/store/v1` و`/__studio` و`/api-*` | **نفس النطاق** | same-origin — بلا CORS |
| SDK سلة (`salla.cart`…) → `api.salla.dev` | مباشر من المتصفح | سلة ترسل `Access-Control-Allow-Origin: *` (مقيس) — لا إعداد لدينا |
| نافذة الدخول `accounts.salla.com` | iframe خارجي | cross-origin مقصود — التبادل عبر `postMessage` بـ`location.origin` فقط |
| بيكنات التحليلات `/_app/e/api/…` | أي أصل | تُجاب محلياً 200 بـ `ACAO: *` (جسم JSON فارغ فقط — لا بيانات) |
| SSR الداخلي → Store API | `127.0.0.1:5180` | loopback داخل الحاوية — لا يمر بروكسي |

---

## 8) الأسرار والبيانات والنسخ الاحتياطي

| القvolume | المسار داخل الحاوية | المحتوى |
|---|---|---|
| `studio-secrets` | `/app/engine/.secrets` | `simulation.json` (سرّ JWT المحاكاة · يُنشأ تلقائياً عند أول استخدام بـ0600) · `studio-config.json` (وضع/متجر) |
| `studio-data` | `/app/engine/data` | `fixtures/` (مُضمّنة أصلاً في الصورة كطبقة أولى) · `theme-state.json` · `uploads/` · `fixtures.backup/` |

```bash
# نسخ احتياطي كامل (مع أسراره — احفظه بأمان)
docker compose exec studio tar czf - -C /app/engine .secrets data > shiboub-backup-$(date +%F).tgz

# تدوير سرّ المحاكاة (أو عند نقل الحاوية من مصدر غير موثوق)
docker compose exec studio rm -f /app/engine/.secrets/simulation.json && docker compose restart studio
```

الصورة نفسها **تحتوي على صفر أسرار** (`.dockerignore` يستثني `.secrets`) — النقل عبر سجل الحاوية/المستودع آمن.

---

## 9) ملاحظات صريحة بعد الرفع

1. **نقاط القراءة (SEC-1) — أُغلقت2026-11-27**: كل `GET /api-studio/sim|status` · `/api-editor/state|export|events` · صفحة `/editor` تفحص المضيف الآن وتُعيد403 لغير المعرّف. **لكن** الحارس وحده لا يوقف طلباً مباشراً بمضيف صحيح (زر CSRF/DNS-rebinding فقط) — لذا على استضافة عامة **اضبط `STUDIO_ADMIN_BASIC`** (§3): بدونها يبقى السطح مقروءاً لمن يصل للمنفذ. اختبار: `curl -i http://نطاقك/api-studio/status` → يجب أن يُعيد401 بعد ضبط المتغيّر.
2. **نافذة الدخول الحقيقية** (accounts.salla.com): سلة لا تثق إلا بـ`localhost` أو نطاقات سلة أو **نطاق متجرك المسجّل** — على نطاقك الحقيقي المسجّل تعمل مباشرة؛ على نطاق غير مسجّل تبقى «جارٍ التحميل» (قرار سلة، لا يُتجاوز من الوسيط). للمحاكاة المحلية استخدم `/editor` على localhost مع `STUDIO_DATA_MODE=mock`.
3. **الإقلاع البارد**: أول طلب HTML يبني وحدات Vite (~30–90 ث) — healthcheck يمنح 90 ثانية قبل `unhealthy`.
4. **السجلات**: `docker compose logs -f studio` — أخطاء `TestimonialsPage window` وتحذيرات Twilight E2 معروفة من المحرك الرسمي (لا تُعالَج هنا).
5. فحوص QA (playwright/zweep) **لا تدخل الصورة** — شغّلها على المضيف بوجود المتصفح، وبيانات الاتصال للحاوية عبر `HOST_PORT`.

---

## 10) فحص سريع بعد الرفع (checklist)

```bash
HOST=shop.example.com   # نطاقك
PORT=5180
ADMIN='-u admin:yourpass'   # نفس STUDIO_ADMIN_BASIC — احذف هذا السطر إن كانت المصادقة معطّلة

# 1) الحاوية صحية
docker compose ps                                   # → healthy

# 2) الصفحة العامة (زائر — بلا سر دائماً)
curl -sI -H "Host: $HOST" http://127.0.0.1:$PORT/ar        # 200

# 3) سطح الإدارة محجوب بدون سر (مع STUDIO_ADMIN_BASIC)
curl -s -o /dev/null -w '%{http_code}\n' \
  -H "Host: localhost" http://127.0.0.1:$PORT/api-studio/status   # → 401
# 3b) وبسر صحيح:
curl -s $ADMIN -H "Host: localhost" \
  http://127.0.0.1:$PORT/api-studio/status | head -c 200          # → JSON

# 4) المضيف الخبيث مرفوض (كتابة — وحتى بسر صحيح)
curl -s -o /dev/null -w '%{http_code}\n' -X POST $ADMIN \
  -H "Host: evil.example.com" -H "Origin: http://evil.example.com" \
  -H 'Content-Type: application/json' -d '{"mode":"live"}' \
  http://127.0.0.1:$PORT/api-studio/mode            # → 403

# 5) نطاقك مسموح (كتابة بمصدر مطابق)
curl -s -X POST $ADMIN -H "Host: $HOST" -H "Origin: https://$HOST" \
  -H 'Content-Type: application/json' -d '{"mode":"live"}' \
  http://127.0.0.1:$PORT/api-studio/mode            # → 200 {"ok":true,...}

# 6) قراءة بمضيف خبيث مرفوضة (SEC-1)
curl -s -o /dev/null -w '%{http_code}\n' $ADMIN \
  -H "Host: evil.example.com" http://127.0.0.1:$PORT/editor       # → 403

# 7) الروابط https خلف الوسيط (أضف الترويسات كما يرسلها ناجكس)
curl -s -H "Host: $HOST" -H "X-Forwarded-Proto: https" \
  -H "X-Forwarded-Host: $HOST" http://127.0.0.1:$PORT/ar \
  | grep -o 'https://'"$HOST" | head -1             # → يطبع الرابط https
```

أخيراً من المتصفح على نطاقك: افتح `/editor`، غيّر لوناً واحفظ، ثم حدّث الصفحة — إن ظهر التعديل فكل الطبقات (المحرر → المسودة → SSR) تعمل خلف الوسيط.

---

## 11) النشر على Render — حادثة `shiboub-tiwg.onrender.com` (2026-11-27)

### الأعراض المبلّغ عنها
- **«فشل الحفظ: HTTP 502»** من المحرر.
- صفحات الثيم `/` و`/ar` ترد `403 Blocked request. This host … is not allowed` من Vite.

### الجذر (مُشخَّص من الإنتاج)
1. المتغيّر `STUDIO_ALLOWED_HOSTS` غير مضبوط على الخدمة → المضيف `shiboub-tiwg.onrender.com` مرفوض.
2. النتيجة: Vite يحجب كل HTML (`/`, `/ar` → 403) · حارس الطلبات المعدِّلة يحجب `POST /api-editor/save` (403 `Host not allowed`).
3. **ومنها الـ502**: فحص صحة Render الافتراضي يقرأ `/` فيرى 403 → علامة الخدمة «غير صحيحة» →بوابة Render ترد **502** على الطلبات (خاصة بعد السبات/الإقلاع البارد على الباقة المجانية).

### الإصلاح (في هذا الإصدار — يعمل بدون أي إعداد)
- `*.onrender.com` أُضيف إلى **قائمتين مدمجتين**: `server.allowedHosts` في `vite-host.mjs` و`hostAllowed` في `editor-api.mjs` (بنفس منطق `*.e2b.app` المنصّة) → أي نشر على Render يعمل فوراً بلا متغيّرات بيئة.
- كان هناك `render.yaml` (مسار صحة `/api-studio/status` + قيم البيئة + باقة `standard_plus` 2GB) — **حُذف من المستودع بقرار المالك** عند الانتقال إلى استضافة أخرى؛ القيم الموثّقة تبقى هنا لأي عودة مستقبلية.
- اختبار انحدار: مضيف `shiboub-tiwg.onrender.com` مقبول في `audit-regressions.test.mjs`.

### ما يُنفَّذ على الخدمة الحالية بعد رفع الكود
1. اربط المستودع بـRender (أو أعد النشر يدوياً) — الرفع التلقائي يكفي، الإصلاح داخل الصورة.
2. **إن كان بإمكانك التعديل**: ضع مسار الفحص `healthCheckPath = /api-studio/status` (أو اتركه `/` — صار 200 بعد الإصلاح).
3. تأكّد من الباقة: **≥ 2GB** (`standard_plus`) — أقل من ذلك يُقتل العامل بـOOM عند أول SSR كامل (المحرك ~1.1–1.3GB).
4. اختبر: `/ar` → 200 · حفظ من المحرر → 200 · `POST /api-studio/mode` بمصدر مطابق → 200.

### ملاحظات Render الخاصة
- **الباقة المجانية/المطفأة بعد الخمول**: أول طلب بعد السبات قد يرد 502 أثناء الإيقاظ (30–60 ث) ثم يعمل — ليس عطباً متكرراً إذا تكرر فقط بعد السبات.
- البيانات (`engine/data` و`.secrets`) في نظام ملفات مؤقت: **تُعاد أول تشغيل بعد كل إعادة نشر** (الـ fixtures مضمّنة في الصورة ✓ · سرّ المحاكاة يُولَّد جديداً ✓ · مسودات المحرر تُفقد — احفظ نسخك من `Export` قبل النشر).
