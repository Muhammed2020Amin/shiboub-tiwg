# syntax=docker/dockerfile:1
# ─────────────────────────────────────────────────────────────────────────────
# حاوية نشر «شيبوب» — استوديو واحد يشغّل الثيم (SSR) + Store API + المحرر.
# الوضع الحي حقيقي بالكامل (لا محاكاة داخل الصورة)؛ الأسرار والبيانات تُركّب
# كأ volumes عند التشغيل — لا تُضمَّن في الصورة أبدًا.
# متطلبات: linux/amd64 أو arm64 · 2GB RAM · منفذ واحد.
# ─────────────────────────────────────────────────────────────────────────────
FROM node:22-bookworm-slim

# 1) Node ≥ 22.22 (engines) — تحقق صريح وقت البناء بدل اعتماد على سطوع الوسم.
RUN node -e "const v=process.versions.node.split('.').map(Number); \
  if (v[0]<22 || (v[0]===22 && v[1]<22)) { \
    console.error('المشروع يتطلب Node >= 22.22 — الصورة أقدمت: '+process.version); \
    process.exit(1); }"

# 2) pnpm ثابت الإصدار (نفس ما اختُبر محليًا: 10.18.3) — npm global أثبت من corepack دون شبكة خاصة.
RUN npm install -g pnpm@10.18.3

WORKDIR /app

# 3) جذر workspace: ملفات القفل أولًا لطبقة كاش مستقلة عن تغيّر الشيفرة.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# 4) تبعيات المحرك (tailwind لبناء editor.css) — بلا تبعيات وقت التشغيل:
#    محرّك الاستوديو يستورد من جذر /app عبر صعود المسار.
COPY engine/package.json engine/package-lock.json ./engine/
RUN cd engine && npm ci

# 5) الشيفرة كاملة — .dockerignore يستثني الأسرار والبيانات المتغيّرة وnode_modules.
COPY . .

# 6) مستخدم غير جذر + صلاحيات الكتابة على data/ و.secrets/ (الملفات تُنشأ عند أول حفظ بـ 0600).
RUN mkdir -p engine/data engine/.secrets \
  && chown -R node:node /app
USER node

WORKDIR /app/engine

ENV HOST=0.0.0.0 \
    PORT=5180 \
    NODE_OPTIONS=--max-old-space-size=1536

EXPOSE 5180

# الإقلاع البارد يبني ~700 وحدة Vite — منح 90 ثانية قبل اعتبار الحاوية مريضة.
# مع STUDIO_ADMIN_BASIC يُرفق طلب الفحص بيانات الدخول (وإلا401 = غير صحيحة).
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD ["node", "-e", "const h=process.env.STUDIO_ADMIN_BASIC?{authorization:'Basic '+Buffer.from(process.env.STUDIO_ADMIN_BASIC).toString('base64')}:undefined;fetch('http://127.0.0.1:'+(process.env.PORT||5180)+'/api-studio/status',{headers:h}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "studio.mjs"]
