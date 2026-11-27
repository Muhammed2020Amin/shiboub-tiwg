# النشر المجاني على Oracle Cloud (بديل Render) — دليل كامل

> **لماذا هذا الدليل:** باقة Render المجانية **512MB أُثبت بحدتها أنها لا تحمل المحرك** (سجل Events حرفياً: `Ran out of memory (used over 512MB)`) — المحرك يحتاج **~1.3GB** أثناء SSR. المسار المجاني الوحيد الذي يكفي دائماً هو **Oracle Cloud Always Free ARM** (حتى **24GB** مجاناً مدى الحياة) — والصورة والدوكر جاهزان (`Dockerfile` + `docker-compose.yml`).
>
> المتطلبات: حساب Oracle (مجاني · يحتاج بطاقة للتحقق · بدون خصم) ·5–10 دقائق.

---

## 1) إنشاء الحساب والخادم

1. **التسجيل**: [cloud.oracle.com](https://cloud.oracle.com) → Start for Free → أكمل البيانات (تُخصم ~$1 ويُعاد، أو تحقق بالبطاقة فقط — **لا خصم شهري**).
   - إن طلب «Upgrade to Pay as you go» فهو شرط للوصول إلى Always Free — اختره (يبقى $0 ضمن الحدود).
2. **المنطقة**: عند إنشاء الخادم إن قال «Out of capacity» جرّب منطقة/توافرية (availability domain) أخرى — سعة ARM متغيرة. مقترحات: جدة، الرياض، أبوظبي، فرانكفورت، أشبورن.
3. **إنشاء الخادم**: Menu → **Compute → Instances → Create Instance**
   | الإعداد | القيمة |
   |---|---|
   | Image | **Ubuntu 24.04 (aarch64)** (أو22.04) |
   | Shape | **VM.Standard.A1.Flex** (ARM — Always Free) |
   | OCPU / RAM | **2 OCPU / 4GB** تكفي بسخاء (الحد المجاني:4 OCPU/24GB — لا تتجاوزه) |
   | SSH key | الصق مفتاحك العام (`~/.ssh/id_ed25519.pub`) |
4. **فتح المنفذ**: بعد الإنشاء → Instance → **Subnet → Default Security List → Add Ingress Rules**:
   - Source `0.0.0.0/0` · Protocol TCP · Destination Port **8080** (منفذ التطبيق).
   - (22 للـSSH مفتوح افتراضياً — قيّده بـ`<your-ip>/32` إن أردت).

---

## 2) التثبيت والتشغيل (كل الأوامر على الخادم)

```bash
# 1) Docker
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu   ثم ادخل جلسة جديدة: exit ثم ssh مرة أخرى

# 2) استنساخ المشروع (بتوكن GitHub — نفس توكنك، لا يُرفع لأي مكان)
git clone https://github.com/Muhammed2020Amin/shiboub-tiwg.git
cd shiboub-tiwg

# 3) البيئة — أضف IP العام للخادم + مصادقة الإدارة (خطوتان حاسمتان)
IP=$(curl -s ifconfig.me); echo "الخادم: http://$IP:8080"
ADMIN_PASS=$(openssl rand -hex 12); echo "سر المحرر (احفظه في مدير كلمات السر): admin:$ADMIN_PASS"
cat > .env <<EOF
HOST_PORT=8080
STUDIO_ALLOWED_HOSTS=$IP
STUDIO_DATA_MODE=live
SALLA_STORE_ID=1510890315
STUDIO_VERBOSE=0
STUDIO_ADMIN_BASIC=admin:$ADMIN_PASS
EOF

# 4) البناء والتشغيل
docker compose up -d --build
docker compose ps          # → healthy بعد30–90 ثانية (إقلاع بارد)

# 5) الفحص
curl -sI "http://$IP:8080/ar"                          # 200 — الزائر بلا سر
curl -s -o /dev/null -w '%{http_code}\n' \
  "http://$IP:8080/api-studio/status"                  # 401 — الإدارة بلا سر محجوبة
curl -s -u "admin:$ADMIN_PASS" \
  "http://$IP:8080/api-studio/status"                  # {"ok":true,...} — بسر صحيح
```

افتح المتصفح: `http://<IP>:8080/editor` للتحرير (يطلب اسم المستخدم/كلمة السر مرة واحدة: `admin` وسرّك) · `http://<IP>:8080/ar` للمعاينة (لا سر أبداً).

> **لماذا `STUDIO_ADMIN_BASIC`:** الحارس المضيف/الأصل يوقف CSRF وDNS-rebinding، لكنه **لا يوقف طلباً مباشراً بمضيف صحيح** — بدون المصادقة كان `/api-studio/sim` يسلّم رموز OTP والجلسات لكل من يصل للمنفذ. القيود الأربع (المحرر + `/api-editor/*` + `/api-studio/*`) خلف الـ Basic، وصفحات الزوار مفتوحة. `curl` القديم بلا `-u` سيُعيد401 — توقّعه.

> **لماذا `STUDIO_ALLOWED_HOSTS=$IP`:** المضيف العام (الـIP) يجب أن يمر في قائمتي Vite والحارس — بدونه ترد الصفحات403 والحفظ403 (نفس أصل عطل Render — الإصلاح المدمج يغطي `*.onrender.com` فقط، وكل مستضيف جديد يُعرف عبر هذا المتغيّر).

---

## 3) قيود وحلول مهمة (اقرأها)

| الموضوع | الحقيقة | الحل |
|---|---|---|
| **نافذة الدخول الحقيقية** (accounts.salla.com) | سلة لا تثق إلا بـ`localhost` أو **نطاق متجرك المسجّل** — رابط IP لا يُثق به → النافذة تبقى «جارٍ التحميل» (قرار سلة) | **الدخول الحقيقي**: استخدم نطاقاً لك (الخطوة4) · **أو** اعمل `STUDIO_DATA_MODE=mock` (محاكاة كاملة تعمل من أي مكان) · **أو** من جهازك عبر SSH محلياً `ssh -L 5180:localhost:8080 ubuntu@<IP>` ثم `http://localhost:5180` |
| **HTTPS** | بدون نطاق = http فقط (يكفي للتجربة) | مع نطاق: Caddy (`caddy reverse_proxy` + تلقائي TLS) — انظر §5 |
| **الذاكرة** |4GB لك وحده — المحرك ~1.3GB | `docker stats` للمراقبة · لا تتجاوز حد Always Free |
| **البيانات مؤقتة؟** | لا! خادمك أصلي: `engine/data` و`.secrets` تبقى بين إعادة التشغيل | نسخ احتياطي: `docker compose exec studio tar czf - -C /app/engine .secrets data > backup.tgz` |
| **بناء ARM** | مغطّى: lockfiles تحتوي `linux-arm64` (49 مرجعاً لـesbuild/rollup/sharp) | إن فشل `--frozen-lockfile` نادراً: `pnpm install` يدوياً داخل الحاوية و**أخبرني** |

---

## 4) التحديثات والحياة اليومية

```bash
cd shiboub-tiwg
git pull origin main
docker compose up -d --build     # إعادة بناء وتشغيل بالكود الجديد
docker compose logs -f studio    # المتابعة
```

---

## 5) (اختياري) نطاق + HTTPS مجاناً عبر Caddy

```bash
sudo apt install -y caddy
# /etc/caddy/Caddyfile:
#   shop.example.com {
#       reverse_proxy localhost:8080
#   }
sudo systemctl reload caddy
```
- وجّه سجل A من نطاقك إلى IP الخادم.
- بعدئنٍ: ضبط `.env` → `STUDIO_ALLOWED_HOSTS=shop.example.com` ثم `docker compose up -d`.
- **مكسب إضافي**: إن كان **نطاق متجرك المسجّل لدى سلة** هو نفسه → **نافذة الدخول الحقيقية تعمل** (سلة تثق بنطاقها المسجّل).

---

## 6) مسار احتياطي إن لم ترد خادماً افتراضياً: جهازك + نفق مجاني

الاستوديو يعمل أصلاً على جهازك — لمشاركته مؤقتاً:
```bash
# على جهازك (مع تشغيل الاستوديو):
cloudflared tunnel --url http://localhost:5180
# → يعطيك رابطاً مثل https://xxxx.trycloudflare.com
# ثم شغّل الاستوديو بـ (الرابط النفق = عام ⇒ المصادقة إلزامية):
STUDIO_ALLOWED_HOSTS=xxxx.trycloudflare.com \
STUDIO_ADMIN_BASIC=admin:$(openssl rand -hex 12) node engine/studio.mjs
# ⚠️ اطبع السر واحفظه — ستحتاجه عند أول فتح لـ /editor
```
- مجاناً وفوري — لكنه يعمل **مادام جهازك مفتوحاً** (ليس استضافة دائمة).

---

## 7) الخدمة على Render القديمة

- لا حاجة لها بعد النقل — **احذفها أو أوقفها** من لوحة Render (توفير ضجيج OOM المتكرر). حذف الخدمة **لا يحذف** مستودع GitHub.
- إصلاح `*.onrender.com` يبقى في الكود (إن عدت إليها لاحقاً بباقة2GB ستعمل مباشرة).

---

## 8) أخبرني حين تجهز

أعطني **الرابط العام** (`http://<IP>:8080`) بعد `docker compose up` وسأتحقق بنفسي من هنا: الصفحة200 · الحفظ200 · المضيف الخبيث403 · الحالة — كما فعلت مع Render.
