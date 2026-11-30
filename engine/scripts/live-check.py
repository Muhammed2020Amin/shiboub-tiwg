#!/usr/bin/env python3
"""اختبار التحديث الحي: مسودة ← SSE ← invalidate في المكان (بلا إعادة تحميل)، ثم الحفظ.

  PLAYWRIGHT_BROWSERS_PATH=~/.cache/ms-playwright python3 scripts/live-check.py

الخطوات:
 1) مسودة أولى (لون + topnav + تخطيط) ثم فتح /ar?_draft=…  ← هل رسمها SSR؟
 2) مسودة ثانية من داخل الصفحة  ← هل تحدّثت الصفحة دون reload وخلال كم؟
 3) تبويب ثانٍ بلا مسودة  ← يجب ألا يتأثر (العزل).
 4) حذف المسودة  ← تعود الصفحة للمحفوظ.
"""
import json, time, sys, urllib.request
from playwright.sync_api import sync_playwright

BASE = 'http://studio.test:5180'
API = 'http://127.0.0.1:5180'
DRAFT = 'livecheck_' + str(int(time.time()))[-8:] + 'abcdef'
H = {'content-type': 'application/json', 'x-forwarded-host': 'studio.test:5180', 'origin': BASE}

def post(path, body):
    req = urllib.request.Request(API + path, data=json.dumps(body).encode(), headers=H, method='POST')
    return json.loads(urllib.request.urlopen(req).read())

def get(path):
    req = urllib.request.Request(API + path, headers={'x-forwarded-host': 'studio.test:5180'})
    return json.loads(urllib.request.urlopen(req).read())

H['x-studio-store'] = str(get('/api-studio/status')['store_id'])
blocks = get('/api-editor/store-blocks?lang=ar')['blocks']
layout = [{'id': f'b-{i:02d}', 'path': b['path'], 'fields': {k: v for k, v in b.items() if k != 'path'}} for i, b in enumerate(blocks)]

STATE_JS = """() => ({
  primary: getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim(),
  bodyClass: document.body.className,
  blocks: [...document.querySelectorAll('[data-home-block]')].map(e => e.getAttribute('data-home-block') + ':' + (e.querySelector('[class]')?.className || '').split(' ')[0]).slice(0, 12),
  marker: window.__liveMarker || null,
})"""

ok = True
def check(cond, label):
    global ok
    ok &= bool(cond)
    print(('  ✓ ' if cond else '  ✗ ') + label)

with sync_playwright() as p:
    b = p.chromium.launch(args=['--host-resolver-rules=MAP studio.test 127.0.0.1', '--no-sandbox'])
    ctx = b.new_context(viewport={'width': 1280, 'height': 900})
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)[:300]))

    print('1) مسودة أولى ثم تحميل الصفحة')
    post('/api-editor/preview-state', {'draftId': DRAFT, 'revision': 1, 'state': {
        'settings': {'topnav_is_dark': False}, 'color': {'primary': '#0d9488'},
        'home': {'enabled': True, 'layout': layout}}})
    page.goto(f'{BASE}/ar?_draft={DRAFT}', wait_until='domcontentloaded', timeout=120000)
    page.wait_for_function('() => window.__TSR_ROUTER__ && window.__STUDIO__', timeout=60000)
    page.wait_for_timeout(2500)
    s1 = page.evaluate(STATE_JS)
    print('   ', json.dumps(s1, ensure_ascii=False)[:300])
    check(s1['primary'] == '#0d9488', 'SSR/الترطيب باللون من المسودة')
    check('topnav-is-dark' not in s1['bodyClass'], 'topnav_is_dark=false من المسودة')
    check(page.evaluate('() => window.__STUDIO__.draft()') == DRAFT, 'المسودة محفوظة في sessionStorage للتبويب')

    print('2) مسودة ثانية ← تحديث في المكان')
    page.evaluate('() => { window.__liveMarker = "same-document"; }')
    rev_layout = list(reversed(layout))
    t0 = time.time()
    post('/api-editor/preview-state', {'draftId': DRAFT, 'revision': 2, 'state': {
        'settings': {'topnav_is_dark': True}, 'color': {'primary': '#7c3aed'},
        'home': {'enabled': True, 'layout': rev_layout}}})
    try:
        page.wait_for_function("() => getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim() === '#7c3aed'", timeout=15000)
        dt = time.time() - t0
    except Exception:
        dt = None
    page.wait_for_timeout(800)
    s2 = page.evaluate(STATE_JS)
    print('   ', json.dumps(s2, ensure_ascii=False)[:300])
    check(dt is not None, f'اللون تغيّر حيًا ({dt:.2f}s)' if dt else 'اللون لم يتغير')
    check(s2['marker'] == 'same-document', 'بلا إعادة تحميل (نفس المستند)')
    check('topnav-is-dark' in s2['bodyClass'], 'topnav_is_dark=true حيًا')
    check(s2['blocks'] and s1['blocks'] and s2['blocks'][0].split(':')[1] != s1['blocks'][0].split(':')[1], 'ترتيب عناصر الرئيسية انعكس حيًا')

    print('3) تبويب آخر بلا مسودة (العزل)')
    other = ctx.new_page()
    other.goto(f'{BASE}/ar', wait_until='domcontentloaded', timeout=120000)
    other.wait_for_function('() => window.__TSR_ROUTER__', timeout=60000)
    other.wait_for_timeout(1500)
    so = other.evaluate(STATE_JS)
    check(so['primary'] not in ('#7c3aed', '#0d9488'), f'التبويب الآخر يرى المحفوظ ({so["primary"]})')
    other.close()

    print('4) حذف المسودة ← العودة للمحفوظ')
    post('/api-editor/discard', {'draftId': DRAFT})
    try:
        page.wait_for_function("() => !['#7c3aed','#0d9488'].includes(getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim())", timeout=15000)
        reverted = True
    except Exception:
        reverted = False
    check(reverted, 'الصفحة عادت للمحفوظ بعد حذف المسودة')

    check(not errors, f'بلا أخطاء صفحة ({len(errors)})')
    for e in errors[:5]:
        print('     ', e)
    b.close()

print('\nالنتيجة:', 'نجاح' if ok else 'فشل')
sys.exit(0 if ok else 1)
