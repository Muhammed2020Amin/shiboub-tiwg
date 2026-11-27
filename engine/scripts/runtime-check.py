#!/usr/bin/env python3
"""Live regression: early hydration, SPA, transports, and editor draft isolation.
Read-only against Salla: no cart/account mutations, purchases, or OTP requests.
Requires Python Playwright + Chromium. Run with the Studio already in live mode.
"""
import json
import os
from pathlib import Path
import urllib.request
from playwright.sync_api import sync_playwright

BASE = 'http://studio.test:5180'
API = 'http://127.0.0.1:5180'
OUTPUT = Path(os.environ.get('STUDIO_QA_OUTPUT', '/home/user/qa-live/after-fixes/runtime-results.json'))
results = []

def check(condition, name, **details):
    row = {'test': name, 'ok': bool(condition), **details}
    results.append(row)
    print(json.dumps(row, ensure_ascii=False), flush=True)

def ready(page):
    page.wait_for_function('()=>window.__TSR_ROUTER__ && window.__STUDIO__ && window.salla?.status==="ready"', timeout=60000)

with urllib.request.urlopen(API + '/api-studio/status', timeout=20) as r:
    status = json.load(r)
if status['mode'] != 'live':
    raise RuntimeError('This regression must run in live mode; it does not change modes.')

with sync_playwright() as p:
    browser = p.chromium.launch(args=['--no-sandbox', '--host-resolver-rules=MAP studio.test 127.0.0.1', '--disable-gpu', '--renderer-process-limit=2'])
    try:
        for initial in ['/ar', '/ar/x/p95914169', '/ar/x/c1309167683', '/ar/blog', '/ar/cart']:
            context = browser.new_context(viewport={'width': 1366, 'height': 900})
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)[:800]))
            page.goto(BASE + initial, wait_until='domcontentloaded', timeout=90000)
            ready(page)
            # Deliberately no sleep: operations must queue on the committed page.
            page.evaluate('()=>window.__TSR_ROUTER__.navigate({href:"/ar/search?q=chair"})')
            page.wait_for_timeout(500)
            check(not errors and '/ar/search' in page.url, 'early navigation: ' + initial, errors=list(errors), url=page.url)
            context.close()

        context = browser.new_context()
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)[:800]))
        page.on('console', lambda m: errors.append(m.text) if m.type == 'warning' and '[studio]' in m.text else None)
        documents = []
        page.on('response', lambda r: documents.append(r.url) if r.request.resource_type == 'document' and r.frame == page.main_frame else None)
        page.goto(BASE + '/ar', wait_until='domcontentloaded', timeout=90000)
        ready(page)
        page.evaluate('()=>window.__STUDIO__.ready()')
        page.evaluate('()=>{window.__qaRouter=window.__TSR_ROUTER__;window.__qaQuery=window.__TSR_ROUTER__.options.context.queryClient;window.__qaDoc=1}')
        n = len(documents)
        for href in ['/ar/x/c1309167683', '/ar/x/p95914169', '/ar/cart', '/ar/blog', '/ar/search?q=chair', '/en', '/ar']:
            page.evaluate('(href)=>window.__STUDIO__.navigate(href)', href)
        identity = page.evaluate('()=>window.__qaDoc===1 && window.__qaRouter===window.__TSR_ROUTER__ && window.__qaQuery===window.__TSR_ROUTER__.options.context.queryClient')
        check(identity and len(documents) == n and not errors, 'SPA keeps document/router/query client', errors=errors, newDocuments=len(documents)-n)
        page.evaluate('()=>{window.__qaMessages=[];window.addEventListener("message", e=>window.__qaMessages.push(e.data))}')
        page.evaluate('()=>window.__STUDIO__.refresh("qa-read-only")')
        page.wait_for_timeout(100)
        check(page.evaluate('()=>window.__qaDoc===1 && window.__qaRouter===window.__TSR_ROUTER__') and len(documents)==n and not errors, 'in-place refresh without document reload', errors=list(errors))
        page.go_back(); page.wait_for_timeout(400)
        back = '/en' in page.url
        page.go_forward(); page.wait_for_timeout(400)
        check(back and page.url.endswith('/ar'), 'history back/forward')
        probe = page.evaluate('''async()=>{
          const search=await fetch('https://api.salla.dev/store/v1/products/search',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query:'chair'})});
          const recommendations=await fetch('https://api.salla.dev/recommendations/v1/qa-runtime-probe');
          return {mode:window.__STUDIO__.mode(),blocked:window.__studioBlocked.length,
            search:{status:search.status,url:search.url,source:search.headers.get('x-studio-source'),body:(await search.text()).slice(0,500)},
            recommendations:{status:recommendations.status,url:recommendations.url,source:recommendations.headers.get('x-studio-source'),body:(await recommendations.text()).slice(0,500)}}
        }''')
        check(probe['blocked'] == 0 and probe['search']['source'] in ['live','record'] and bool(probe['search']['url']), 'live POST reaches upstream (even when API rejects its payload)', probe=probe['search'])
        check(probe['recommendations']['source'] == 'live', 'recommendations propagate real live response, not mock empty success', probe=probe['recommendations'])
        page.evaluate('()=>window.__STUDIO__.navigate("/ar/x/p95914169")')
        r = page.reload(wait_until='domcontentloaded', timeout=90000)
        ready(page); page.evaluate('()=>window.__STUDIO__.ready()')
        check(r.status == 200 and page.evaluate('()=>window.__qaDoc===undefined'), 'deep-link SSR reload')
        context.close()

        context = browser.new_context(viewport={'width':1440,'height':900})
        page = context.new_page()
        page.goto(BASE + '/editor/', wait_until='domcontentloaded', timeout=90000)
        page.wait_for_function('()=>document.querySelector("#preview-frame")?.src.includes("_draft=")', timeout=60000)
        page.wait_for_selector('#frame-loading', state='hidden', timeout=90000)
        frame = next(f for f in page.frames if '_draft=' in f.url)
        ready(frame); frame.evaluate('()=>window.__STUDIO__.ready()')
        draft = frame.evaluate('()=>window.__STUDIO__.draft()')
        frame.evaluate('()=>window.__qaDoc=1')
        page.click('#pages-dd-btn'); page.click('.pdd-item[data-page="product"]')
        page.wait_for_function(r'()=>/\/p\d+/.test(document.querySelector("#preview-frame").src)', timeout=60000)
        page.wait_for_selector('#frame-loading', state='hidden', timeout=90000)
        frame = next(f for f in page.frames if '_draft=' in f.url)
        ready(frame); frame.evaluate('()=>window.__STUDIO__.ready()')
        page.wait_for_function('()=>document.querySelector("#pages-dd-label").textContent.includes("منتج")', timeout=10000)
        check(frame.evaluate('()=>window.__qaDoc===undefined') and draft == frame.evaluate('()=>window.__STUDIO__.draft()'), 'editor replaces only iframe and preserves draft')
        context.close()
    finally:
        browser.close()
        OUTPUT.parent.mkdir(parents=True, exist_ok=True)
        OUTPUT.write_text(json.dumps(results, ensure_ascii=False, indent=2))

print(f'PASS {sum(r["ok"] for r in results)}/{len(results)}')
raise SystemExit(0 if results and all(r['ok'] for r in results) else 1)
