#!/usr/bin/env python3
"""فحص متصفح حقيقي لصفحة عبر الاستوديو: الترطيب (hydration)، أخطاء الكونسول، طلبات الشبكة
(Store API المحلي مقابل الخارجي)، وحالة SDK سلة. يحفظ لقطة شاشة.

  PLAYWRIGHT_BROWSERS_PATH=~/.cache/ms-playwright python3 scripts/browser-check.py /ar [--shot out.png] [--mobile]

يستخدم مضيفًا غير loopback (studio.test ← 127.0.0.1) حتى يتصرف المحرك كما في رابط المعاينة.
"""
import argparse, json, sys, time
from collections import Counter
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument('path', nargs='?', default='/ar')
ap.add_argument('--port', default='5180')
ap.add_argument('--shot', default='')
ap.add_argument('--mobile', action='store_true')
ap.add_argument('--wait', type=float, default=6.0)
ap.add_argument('--eval', default='', help='JS expression to evaluate after load (prints result)')
a = ap.parse_args()

url = f'http://studio.test:{a.port}{a.path}'
console, errors, reqs, failed, bad = [], [], [], [], []

with sync_playwright() as p:
    b = p.chromium.launch(args=[f'--host-resolver-rules=MAP studio.test 127.0.0.1', '--no-sandbox'])
    ctx = b.new_context(
        viewport={'width': 390, 'height': 844} if a.mobile else {'width': 1366, 'height': 900},
        locale='ar-SA',
        is_mobile=a.mobile,
    )
    page = ctx.new_page()
    page.on('console', lambda m: console.append((m.type, m.text[:400])))
    page.on('pageerror', lambda e: errors.append((str(e) + ' @ ' + (e.stack or '')[:900]) if hasattr(e,'stack') else str(e)))
    page.on('request', lambda r: reqs.append((r.method, r.url, r.resource_type)))
    page.on('response', lambda r: bad.append((r.status, r.url[:200])) if r.status >= 400 else None)
    page.on('requestfailed', lambda r: failed.append((r.url[:160], r.failure)))
    t0 = time.time()
    resp = page.goto(url, wait_until='domcontentloaded', timeout=120000)
    try:
        page.wait_for_load_state('networkidle', timeout=a.wait * 1000 + 15000)
    except Exception:
        pass
    page.wait_for_timeout(a.wait * 1000)
    state = page.evaluate("""() => ({
      title: document.title,
      lang: document.documentElement.lang, dir: document.documentElement.dir,
      sallaStatus: window.salla?.status ?? null,
      sdkApi: window.salla?.config?.get?.('store.api') ?? null,
      runtimeEnv: window.__SALLA_RUNTIME_ENV__ ?? null,
      reactRoot: !!document.querySelector('#root, body')?.__reactContainer$ || Object.keys(document).some(k => k.startsWith('__reactContainer')),
      hydratedLinks: document.querySelectorAll('a[href]').length,
      products: document.querySelectorAll('[class*="product-card"], custom-salla-product-card, .s-product-card-entry').length,
    })""")
    extra = page.evaluate(a.eval) if a.eval else None
    if a.shot:
        page.screenshot(path=a.shot, full_page=False)
    b.close()

print(f'URL {url}  HTTP {resp.status if resp else "?"}  {time.time()-t0:.1f}s')
print('STATE', json.dumps(state, ensure_ascii=False))
if extra is not None:
    print('EVAL', json.dumps(extra, ensure_ascii=False)[:2000])
local_api = [r for r in reqs if '/store/v1/' in r[1] and 'studio.test' in r[1]]
external = Counter(r[1].split('/')[2] for r in reqs if 'studio.test' not in r[1] and r[1].startswith('http'))
print(f'REQUESTS total={len(reqs)} local-store-api={len(local_api)}')
for m, u, _ in local_api[:40]:
    print('  API', m, u.split('/store/v1')[1][:140])
print('EXTERNAL HOSTS', dict(external.most_common(15)))
real_api = [r for r in reqs if 'api.salla.dev' in r[1]]
if real_api:
    print('!! direct api.salla.dev calls:', len(real_api))
    for m, u, _ in real_api[:10]:
        print('   ', m, u[:160])
print('FAILED', len(failed))
for u, f in failed[:15]:
    print('  ', f, u)
print('HTTP >=400', len(bad))
for st, u in bad[:15]:
    print('  ', st, u)
print('PAGE ERRORS', len(errors))
for e in errors[:10]:
    print('  ', e[:1500])
errs = [c for c in console if c[0] in ('error', 'warning')]
print('CONSOLE errors/warnings', len(errs))
for t, m in errs[:25]:
    print('  ', t, m.replace('\n', ' ')[:300])
