#!/usr/bin/env node
// فحص دخان لكل مسارات الثيم عبر الاستوديو: الحالة، الحجم، الزمن، وطلبات Store API الفاشلة.
// بوضع record يملأ data/fixtures بكل ما يطلبه المحرك فعليًا.
//   node scripts/crawl.mjs [--base=http://127.0.0.1:5180] [--only=cart,product] [--lang=ar]

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v = 'true'] = a.replace(/^--/, '').split('=');
    return [k, v];
  })
);
const BASE = args.base || 'http://127.0.0.1:5180';
// مضيف غير loopback حتى لا يطبّق المحرك store-base (/dev-xxx) — مثل رابط المعاينة.
const HOST = args.host || 'studio.preview.test';
const L = args.lang || 'ar';

// Resolve on the running server: its editor-selected store/mode is the only source of truth.
const discovery = await fetch(`${BASE}/api-editor/pages?lang=${encodeURIComponent(L)}`);
if (!discovery.ok) throw new Error(`Preview discovery failed: HTTP ${discovery.status}`);
const plan = await discovery.json();
if (!Array.isArray(plan.routes)) throw new Error('Missing dynamic preview route plan');
const ROUTES = plan.routes;
console.log(`Selected store: ${plan.store_id} · ${plan.mode} · ${plan.lang}`);
for (const item of plan.skipped || []) console.log(`SKIP ${item.type}: ${item.reason}`);

const only = args.only ? new Set(args.only.split(',')) : null;
const rows = [];
for (const [name, path] of ROUTES) {
  if (only && !only.has(name)) continue;
  const before = await fetch(`${BASE}/api-studio/requests`).then((r) => r.json()).catch(() => ({ requests: [] }));
  const mark = before.requests.length ? before.requests[before.requests.length - 1].at : '';
  const t0 = Date.now();
  let status = 0;
  let size = 0;
  let location = '';
  let title = '';
  try {
    const r = await fetch(`${BASE}${path}`, { headers: { 'x-forwarded-host': HOST, 'x-forwarded-proto': 'https' }, redirect: 'manual' });
    status = r.status;
    location = r.headers.get('location') || '';
    const html = await r.text();
    size = html.length;
    title = (/<title>([^<]*)<\/title>/.exec(html) || [])[1] || '';
  } catch (err) {
    title = `ERR ${err.message}`;
  }
  const ms = Date.now() - t0;
  const after = await fetch(`${BASE}/api-studio/requests`).then((r) => r.json()).catch(() => ({ requests: [] }));
  const mine = after.requests.filter((q) => q.at > mark);
  const bad = mine.filter((q) => q.status >= 400 || q.source === 'mock-miss' || q.source === 'error');
  rows.push({ name, status, ms, size, api: mine.length, bad: bad.map((b) => `${b.status} ${b.path}`).join(' | '), location, title });
}

const pad = (s, n) => String(s).padEnd(n).slice(0, n);
console.log(`${pad('route', 24)} ${pad('http', 4)} ${pad('ms', 6)} ${pad('KB', 6)} ${pad('api', 3)}  notes`);
for (const r of rows) {
  const notes = [r.location && `→ ${decodeURIComponent(r.location)}`, r.title && `«${r.title}»`, r.bad && `API✗ ${r.bad}`].filter(Boolean).join('  ');
  console.log(`${pad(r.name, 24)} ${pad(r.status, 4)} ${pad(r.ms, 6)} ${pad((r.size / 1024).toFixed(0), 6)} ${pad(r.api, 3)}  ${notes}`);
}
const failed = rows.filter((r) => r.status >= 500 || r.status === 0);
console.log(`\n${rows.length - failed.length}/${rows.length} بدون أخطاء خادم`);
process.exit(failed.length ? 1 : 0);
