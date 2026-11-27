// تشغيل الثيم كما هو (vite.config.ts الخاص به) لكن داخل Node بدل workerd:
// نحمّل إعداد الثيم، ننزع إضافات Cloudflare/workerd، ونشغّل Vite بوضع middleware
// فتتولى إضافة TanStack Start الـ SSR داخل نفس عملية الاستوديو.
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

export async function createViteHost({ httpServer, onLog = console.log } = {}) {
  const require = createRequire(path.join(THEME_ROOT, 'package.json'));
  const vite = await import(pathToFileURL(require.resolve('vite')).href);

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
  config.plugins.push(studioSsrPlugin(), studioHydrationPlugin());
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
