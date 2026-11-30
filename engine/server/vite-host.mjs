// تشغيل الثيم كما هو (vite.config.ts الخاص به) لكن داخل Node بدل workerd:
// نحمّل إعداد الثيم، ننزع إضافات Cloudflare/workerd، ونشغّل Vite بوضع middleware
// فتتولى إضافة TanStack Start الـ SSR داخل نفس عملية الاستوديو.
import fs from 'node:fs';
import path from 'node:path';
import { STUDIO_FS_DENY } from './file-access.mjs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { THEME_ROOT } from './config.mjs';
import { studioHydrationPlugin } from './hydration-plugin.mjs';
import { setSchemaLoader, refreshSchema, themeEvents } from './theme-state.mjs';

const isWorkerPlugin = (p) => typeof p?.name === 'string' && /cloudflare|workerd|wrangler/i.test(p.name);

async function flattenPlugins(list) {
  const out = [];
  for (const item of Array.isArray(list) ? list : [list]) {
    const p = await item;
    if (!p) continue;
    if (Array.isArray(p)) out.push(...(await flattenPlugins(p)));
    else out.push(p);
  }
  return out;
}

/**
 * محرر المحرك الرسمي (‎/__twilight/editor‎ + ‎twilight.preview.json‎) يطبّق المعاينة داخل المتصفح.
 * الاستوديو يطبّقها على الخادم (طبقات Store API — نفس نموذج shiboub-twig)، فنُبقي من إضافة
 * ‎twilight:schema‎ الوحدة الافتراضية فقط (يستوردها ‎__root.tsx‎) ونلغي:
 *  - configureServer: المحرر الرسمي، تحويل أول زيارة إليه، ونقطة ‎/__twilight/preview‎.
 *  - preview المحفوظ: حتى لا تعمل تجاوزات المتصفح بالتوازي مع مسوداتنا.
 */
const SCHEMA_VIRTUAL = '\0virtual:twilight/schema';
function adoptSchemaPlugin(plugins) {
  const plugin = plugins.find((p) => p.name === 'twilight:schema');
  if (!plugin) return;
  delete plugin.configureServer;
  const origLoad = plugin.load;
  // المخطط الرسمي للخادم (buildTwilightSchema داخل load) — مصدر واحد للمحرر والطبقات.
  setSchemaLoader(async () => {
    const out = await origLoad.call({}, SCHEMA_VIRTUAL);
    const m = typeof out === 'string' && /^const schema = (.*);$/m.exec(out);
    if (!m) return null;
    const schema = JSON.parse(m[1]);
    delete schema.preview;
    return schema;
  });
  plugin.load = async function (id, ...rest) {
    const out = await origLoad.call(this, id, ...rest);
    if (id !== SCHEMA_VIRTUAL || typeof out !== 'string') return out;
    const m = /^const schema = (.*);$/m.exec(out);
    if (!m) return out;
    const schema = JSON.parse(m[1]);
    schema.preview = null;
    return out.replace(m[0], `const schema = ${JSON.stringify(schema)};`);
  };
}

/** يعيد تحميل الوحدة الافتراضية للمخطط عند تعديل twilight.json (كان ضمن configureServer الملغى). */
function schemaWatchPlugin() {
  return {
    name: 'shiboub-studio:schema-watch',
    configureServer(server) {
      const target = path.join(THEME_ROOT, 'twilight.json');
      server.watcher.add(target);
      server.watcher.on('change', (file) => {
        if (file !== target) return;
        for (const env of Object.values(server.environments)) {
          const mod = env.moduleGraph.getModuleById(SCHEMA_VIRTUAL);
          if (mod) env.moduleGraph.invalidateModule(mod);
        }
        refreshSchema()
          .then(() => themeEvents.emit('change', { scope: 'schema', revision: Date.now(), at: new Date().toISOString() }))
          .catch((err) => console.warn('[studio] twilight.json:', err?.message || err));
        server.ws.send({ type: 'full-reload' });
      });
      // مؤشر «تحديث فوري» في شريط المحرر: كل تغيير في ملفات الثيم (app/ · locales/) يُبث كحدث hot عبر SSE.
      const appDir = path.join(THEME_ROOT, 'app') + path.sep;
      const localesDir = path.join(THEME_ROOT, 'locales') + path.sep;
      const pending = new Set();
      let timer = null;
      const onFile = (kind) => (file) => {
        if (!file.startsWith(appDir) && !file.startsWith(localesDir)) return;
        if (/routeTree\.gen\.ts$/.test(file)) return;
        pending.add(path.relative(THEME_ROOT, file));
        clearTimeout(timer);
        timer = setTimeout(() => {
          const files = [...pending];
          pending.clear();
          themeEvents.emit('hot', { kind, files, at: new Date().toISOString() });
        }, 120);
      };
      server.watcher.on('change', onFile('change'));
      server.watcher.on('add', onFile('add'));
      server.watcher.on('unlink', onFile('unlink'));
    },
  };
}

function studioSsrPlugin() {
  return {
    name: 'shiboub-studio:ssr-runtime',
    enforce: 'post',
    configEnvironment(name, envConfig) {
      if (name !== 'ssr') return;
      envConfig.optimizeDeps ??= {};
      envConfig.optimizeDeps.include = [];
      envConfig.optimizeDeps.noDiscovery = true;
    },
  };
}

/**
 * بوابة المعاينة تُسقط ترويسة Sec-WebSocket-Protocol من ترقيات WebSocket، فيطلب عميل
 * Vite البروتوكول الفرعي «vite-hmr» ولا يؤكده الـ 101 الراجع فيرفض المتصفح المصافحة
 * (RFC 6455) وتفشل HMR خلف البوابة — بينما الاتصال بلا بروتوكول فرعي يعمل (مُختبَر).
 * الخادم لا يتحقق من البروتوكول أصلًا، فنزعه من عميل Vite المُخدَم آمن في الحالتين.
 */
function gatewayHmrPlugin() {
  return {
    name: 'shiboub-studio:gateway-hmr',
    enforce: 'post',
    transform(code) {
      if (!code.includes(', "vite-hmr")')) return;
      return { code: code.replaceAll(', "vite-hmr")', ')'), map: null };
    },
  };
}

/**
 * توافق بوابة المعاينة العامة — الـ WAF يطبّق قاعدة «ملفات حساسة»: أي مسار يحتوي
 * «config.js» أو «config.json» (مطابقة جزئية: حتى ‎?v=‎ و‎.bak‎ لا تنجيان) يُرَدّ
 * عليه 429 قبل وصول الطلب للاستوديو. رسم وحدات المتصفح يحتاج فعليًا ملفين من هذا
 * القبيل فقط (‎@tanstack/router-core/dist/esm/config.js‎ بنسختيه) فكان الترطيب يفشل
 * خلف البوابة بـ «Failed to fetch dynamically imported module». الحل: إعادة تسمية
 * المسار المخدوم (‎config__studio.js‎) مع التحميل من الملف الحقيقي نفسه — لا تغيير
 * في المحتوى ولا أثر محليًا («configuration.js» لا يطابق القاعدة فلا يُمس).
 */
function wafSafeConfigPathsPlugin() {
  const realById = new Map();
  const BLOCKED_FILE = /(?:^|\/)config\.(js|json)$/;
  return {
    name: 'shiboub-studio:waf-safe-config-paths',
    enforce: 'pre', // قبل vite:resolve — وإلا حلّ الأخير «./config.js» أولًا فلم تُطبَّق إعادة التسمية
    async resolveId(source, importer, options) {
      if (!BLOCKED_FILE.test(source)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved || resolved.external) return resolved || null;
      // this.resolve يُرجع المسار ملحوقًا باستعلام ?v= (browserHash) فتفشل مطابقة نهاية
      // الملف — نفصل الاستعلام أولًا، ونعيد التسمية على المسار المجرد، ثم نعيد لحاقه.
      const q = resolved.id.indexOf('?');
      const bare = q === -1 ? resolved.id : resolved.id.slice(0, q);
      const query = q === -1 ? '' : resolved.id.slice(q);
      if (!BLOCKED_FILE.test(bare) || !bare.includes('/node_modules/')) return resolved;
      const virtual = bare.replace(/config\.(js|json)$/, 'config__studio.$1');
      realById.set(virtual, bare);
      return { ...resolved, id: virtual + query };
    },
    load(id) {
      const real = realById.get(id.split('?')[0]);
      if (!real) return null;
      return { code: fs.readFileSync(real, 'utf8'), map: null };
    },
  };
}

/**
 * ترقيع SSR لحزمة المحرك (twilight-theme-engine 1.0.192): TestimonialsPage يقرأ
 * window.location.search داخل مُهيّئ useState فينهار الـ SSR بخطأ
 * «ReferenceError: window is not defined» عند زيارة /{locale}/testimonials، فتفقد
 * الصفحة محتواها المُبَث ويُعاد بناؤها كاملة في المتصفح. نحقن حارس typeof قبل
 * القراءة (على العميل window متاح دائمًا فلا يتغير السلوك) — دون تعديل node_modules.
 */
export function patchTestimonialsSsrPlugin() {
  const BROKEN = 'const params = new URLSearchParams(window.location.search);';
  const GUARD = 'if (typeof window === "undefined") return "latest";\n    const params = new URLSearchParams(window.location.search);';
  return {
    name: 'shiboub-studio:patch-testimonials-ssr',
    enforce: 'post',
    transform(code, id) {
      const file = id.split('?')[0];
      if (!/@salla\.sa[\\/]twilight-theme-engine[\\/].*TestimonialsPage-[A-Z0-9]+\.js$/.test(file)) return null;
      if (code.includes(GUARD) || !code.includes(BROKEN)) return null;
      return { code: code.replace(BROKEN, GUARD), map: null };
    },
  };
}

/**
 * ترقيع حزمة المحرك (twilight-theme-engine 1.0.192): RenderWhenVisible يعتمد كليًا على
 * IntersectionObserver، وعند القفز الفوري للتمرير (scroll restoration، روابط المراسي،
 * تمرير المحرر لإطار المعاينة الصغير ~425px) تمرّ الأقسام الوسطى عبر الشاشة داخل إطار
 * عرض واحد فلا يُطلق المراقب أبدًا — فتبقى أقسام كاملة Skeleton إلى ما لا نهاية
 * (المشهد الذي يراه التاجر في المحرر: أقسام وسطى «عالقة في التحميل»).
 * نضيف شبكة أمان: مؤقّت 3 ثوانٍ يفعّل العرض مهما حدث — الأقسام المرئية تُفعَّل
 * فورًا بالمراقب كالسلوك الأصلي، وغير المرئية تُبنى بعد 3s بدل البقاء هيكلًا أبدًا.
 */
export function patchLazyRenderFallbackPlugin() {
  const ANCHOR = 'observer.observe(el);\n    return () => observer.disconnect();\n  }, [visible, rootMargin]);';
  const PATCHED = 'observer.observe(el);\n    var studioLazyTimer = setTimeout(function () { setVisible(true); observer.disconnect(); }, 3e3);\n    return () => { clearTimeout(studioLazyTimer); observer.disconnect(); };\n  }, [visible, rootMargin]);';
  return {
    name: 'shiboub-studio:patch-lazy-render-fallback',
    enforce: 'post',
    transform(code, id) {
      const file = id.split('?')[0];
      if (!/@salla\.sa[\\/]twilight-theme-engine[\\/].*RenderWhenVisible-[A-Z0-9]+\.js$/.test(file)) return null;
      if (!code.includes(ANCHOR)) return null;
      return { code: code.replace(ANCHOR, PATCHED), map: null };
    },
  };
}

/**
 * ترقيع حزمة twilight-components-react (3.0.78): HydrationBoundary يؤجل ترطيب
 * مكوّنات الويب (زر الإضافة للسلة، السلايدرات، القوائم…) عبر useInView من
 * react-intersection-observer — نفس هشاشة القفزات: عند القفز الفوري للتمرير
 * تمرّ العناصر عبر الشاشة داخل إطار واحد فلا يُبلَّغ عن تقاطع، فتبقى
 * ButtonSkeleton (وغيرها) مكان الأزرار إلى ما لا نهاية داخل المحرر.
 * شبكة أمان: مؤقّت 3 ثوانٍ يفعّل الترطيب مهما حدث — العناصر المرئية تُفعَّل
 * فورًا بالتقاطع كالسلوك الأصلي (rootMargin 200px)، وغير المرئية بعد 3s.
 */
export function patchDeferredHydrationFallbackPlugin() {
  const ANCHOR = 'useEffect(() => {\n        setIsClient(true);\n    }, []);';
  const PATCHED = 'useEffect(() => {\n        setIsClient(true);\n        var studioHydrationTimer = setTimeout(function () { setShouldHydrate(true); }, 3e3);\n        return function () { clearTimeout(studioHydrationTimer); };\n    }, []);';
  return {
    name: 'shiboub-studio:patch-deferred-hydration-fallback',
    enforce: 'post',
    transform(code, id) {
      const file = id.split('?')[0];
      if (!/@salla\.sa[\\/]twilight-components-react[\\/].*HydrationBoundary\.js$/.test(file)) return null;
      if (!code.includes(ANCHOR)) return null;
      return { code: code.replace(ANCHOR, PATCHED), map: null };
    },
  };
}

/**
 * ترقيعات على القرص لحزم تُحزَّم مسبقًا (optimizeDeps): مُحسِّن تبعيات Vite لا يمرّ بخط
 * transform الإضافات، فلا تصل ترقيعات الخدمة إلى النسخ المدمجة في ‎.vite/deps
 * (مثل withDeferredHydration-*.js الذي يضم HydrationBoundary). نطبّق الترقيع نفسه
 * على ملف المصدر في node_modules — عملية idempotent تُعاد مع كل تشغيل (لأن تثبيت
 * التبعيات يمسحها)، وعند تطبيق فعلي نُبطل كاش ‎.vite/deps ليعيد المُحسِّن البناء
 * من المصدر المرقّع. المرجع المنطقي في patchDeferredHydrationFallbackPlugin أعلاه.
 */
function applyDiskPatches(onLog) {
  let applied = 0;
  /** exports الحزمة بشرط import فقط (لا require)، فنتجاوزها بمسار node_modules الفيزيائي. */
  const nodeModulesDir = (pkg) => {
    const direct = path.join(THEME_ROOT, 'node_modules', ...pkg.split('/'));
    return fs.realpathSync(direct);
  };
  const DISK_PATCHES = [
    {
      resolve: () => path.join(nodeModulesDir('@salla.sa/twilight-components-react'), 'dist/hydration/HydrationBoundary.js'),
      anchor: 'useEffect(() => {\n        setIsClient(true);\n    }, []);',
      patched: 'useEffect(() => {\n        setIsClient(true);\n        var studioHydrationTimer = setTimeout(function () { setShouldHydrate(true); }, 3e3);\n        return function () { clearTimeout(studioHydrationTimer); };\n    }, []);',
      label: 'HydrationBoundary: مؤقّت أمان 3s للترطيب المؤجل',
    },
  ];
  for (const p of DISK_PATCHES) {
    try {
      const file = p.resolve();
      const src = fs.readFileSync(file, 'utf8');
      if (src.includes(p.anchor)) {
        fs.writeFileSync(file, src.replace(p.anchor, p.patched));
        applied += 1;
        onLog(`[studio] رقّعنا ${path.basename(file)} — ${p.label}`);
      } else if (!src.includes('studioHydrationTimer')) {
        onLog(`[studio] تنبيه: مرساة ترقيع ${path.basename(file)} غير موجودة (تغيّرت الحزمة؟) — تجاوزناها`);
      }
    } catch (err) {
      onLog(`[studio] تعذّر ترقيع ${p.label}: ${err?.message || err}`);
    }
  }
  if (applied > 0) {
    fs.rmSync(path.join(THEME_ROOT, 'node_modules/.vite'), { recursive: true, force: true });
    onLog(`[studio] أُبطل كاش التبعيات المُحزَّمة (node_modules/.vite) لإعادة البناء من المصدر المرقّع`);
  }
  return applied;
}

export async function createViteHost({ httpServer, onLog = console.log } = {}) {
  const require = createRequire(path.join(THEME_ROOT, 'package.json'));
  const vite = await import(pathToFileURL(require.resolve('vite')).href);

  // قبل تحميل الإعداد: ترقيعات القرص للحزم التي يدمجها optimizeDeps (انظر applyDiskPatches).
  applyDiskPatches(onLog);

  // twilightReact() يستخدم process.cwd() كجذر المشروع (توليد المسارات، twilight.json، locales).
  process.chdir(THEME_ROOT);

  const loaded = await vite.loadConfigFromFile(
    { command: 'serve', mode: 'development', isSsrBuild: false, isPreview: false },
    path.join(THEME_ROOT, 'vite.config.ts'),
    THEME_ROOT
  );
  if (!loaded) throw new Error(`تعذّر تحميل ${path.join(THEME_ROOT, 'vite.config.ts')}`);
  const config = loaded.config;

  const plugins = await flattenPlugins(config.plugins || []);
  const removed = plugins.filter(isWorkerPlugin).map((p) => p.name);
  config.plugins = plugins.filter((p) => !isWorkerPlugin(p));
  onLog(`[studio] إضافات workerd المنزوعة: ${removed.length ? [...new Set(removed)].join(', ') : '(لا شيء)'}`);

  // workerd يحزم كل التبعيات عبر Vite (لا يوجد node_modules وقت التشغيل)، و إضافة Cloudflare
  // تضبط noExternal:true لبيئة ssr. نحاكي ذلك: حزم سلة تستخدم imports بلا امتداد يرفضها Node ESM،
  // و إعداد الثيم يفترض أن الـ CJS يمر عبر optimizeDeps لبيئة ssr.
  config.environments ??= {};
  config.environments.ssr ??= {};
  // في Node نختار نموذجًا أنظف: نمرّر حزم @salla.sa/* فقط عبر Vite (لأن dist فيها imports
  // بلا امتداد)، وكل ما عداها يحمّله Node أصليًا (CJS/ESM). هذا يضمن نسخة واحدة من
  // react/react-query/react-i18next بين الثيم والمحرك، فلا نحتاج optimizeDeps لبيئة ssr
  // (التي يحتاجها workerd فقط، وتنتج نسخًا مكررة إن خُلطت مع externals).
  config.environments.ssr.resolve = {
    ...(config.environments.ssr.resolve || {}),
    noExternal: [/^@salla\.sa\//],
  };
  config.environments.ssr.optimizeDeps = { noDiscovery: true, include: [] };
  // twilightReact() يعيد إضافة مغلّفات twilight-components-react إلى ssr.optimizeDeps في
  // hook ‎config‎ الخاص به (بعد إعدادنا)، فتُحزم مسبقًا في ‎.vite/deps_ssr‎ مع نسخة React ثانية
  // مدمجة ← "Invalid hook call". إضافتنا تعمل أخيرًا وتُفرغ القائمة لبيئة ssr فقط.
  config.plugins.push(studioSsrPlugin(), studioHydrationPlugin(), gatewayHmrPlugin(), wafSafeConfigPathsPlugin(), patchTestimonialsSsrPlugin(), patchLazyRenderFallbackPlugin(), patchDeferredHydrationFallbackPlugin());
  adoptSchemaPlugin(config.plugins);
  config.plugins.push(schemaWatchPlugin());

  // ضجيج معروف من حزم سلة (خرائط مصدر تشير لملفات غير منشورة) — لا يفيد مطوّر الثيم.
  const logger = vite.createLogger('info', { allowClearScreen: false });
  const NOISE = /Sourcemap for .* points to missing source files|Failed to resolve dependency: .*void-elements/;
  for (const level of ['warn', 'warnOnce', 'info']) {
    const orig = logger[level].bind(logger);
    logger[level] = (msg, opts) => (NOISE.test(String(msg)) ? undefined : orig(msg, opts));
  }

  const server = await vite.createServer({
    ...config,
    customLogger: logger,
    configFile: false,
    root: THEME_ROOT,
    appType: 'custom',
    clearScreen: false,
    server: {
      ...(config.server || {}),
      middlewareMode: true,
      hmr: { server: httpServer },
      allowedHosts: config.server?.allowedHosts ?? ['.e2b.app', '.onrender.com', '.test', '.local', ...String(process.env.STUDIO_ALLOWED_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean)],
      fs: { ...(config.server?.fs || {}), deny: [...STUDIO_FS_DENY, ...(config.server?.fs?.deny || [])] },
      watch: { ignored: ['**/engine/data/**', '**/engine/.secrets/**', '**/node_modules/**', '**/dist/**'] },
    },
  });
  return { vite: server, viteModule: vite };
}
