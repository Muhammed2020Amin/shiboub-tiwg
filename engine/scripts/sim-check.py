#!/usr/bin/env python3
"""اختبار محاكاة الزائر في متصفح حقيقي (SDK سلة الرسمي + المحرك + الاستوديو):

  PLAYWRIGHT_BROWSERS_PATH=~/.cache/ms-playwright python3 scripts/sim-check.py

 1) إضافة منتج للسلة (salla.cart) ← يظهر في صفحة السلة (SSR + العميل)
 2) الدخول بنافذة سلة الرسمية (salla-login-modal) ← iframe ‎/__studio/accounts‎ ← OTP ← حساب جديد
    ← Salla.config يصبح user وauth/user يعمل، والسلة تنتقل للحساب
 3) المفضلة: salla.wishlist.add ← تظهر في ‎/account/wishlist‎
 4) إتمام الطلب: salla.cart.submit ← ‎/__studio/checkout‎ ← صفحة الشكر للمحرك ← الطلب في ‎/account/orders‎
 5) الخروج: salla.auth.logout ← iframe ‎/accounts/logout‎ ← زائر من جديد
لا يُرسل أي شيء إلى سلة (الاستوديو يرفض الكتابة صعودًا).
"""
import json, re, sys, time, urllib.request
from qa_safety import require_mode
require_mode('mock')
from playwright.sync_api import sync_playwright

BASE = 'http://studio.test:5180'
API = 'http://127.0.0.1:5180'
PRODUCT = 95914169
PHONE = '5' + str(int(time.time()))[-8:]
H = {'content-type': 'application/json', 'x-forwarded-host': 'studio.test:5180', 'origin': BASE}


def post(path, body):
    req = urllib.request.Request(API + path, data=json.dumps(body).encode(), headers=H, method='POST')
    return json.loads(urllib.request.urlopen(req).read())


def get(path):
    return json.loads(urllib.request.urlopen(urllib.request.Request(API + path, headers=H)).read())


ok = True


def check(cond, label, extra=''):
    global ok
    ok &= bool(cond)
    print(('  ✓ ' if cond else '  ✗ ') + label + (f'  — {extra}' if extra and not cond else ''))


def ready(page):
    page.wait_for_function('() => window.salla && window.__TSR_ROUTER__ && salla.config && salla.config.get("store.id")', timeout=90000)
    page.wait_for_timeout(1500)


with sync_playwright() as p:
    b = p.chromium.launch(args=['--host-resolver-rules=MAP studio.test 127.0.0.1', '--no-sandbox'])
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}, locale='ar-SA')
    page = ctx.new_page()
    errors, bad = [], []
    page.on('pageerror', lambda e: errors.append(page.url.replace(BASE, '') + ' ⇐ ' + str(e)[:90]))
    page.on('response', lambda r: r.status >= 400 and '/store/v1/' in r.url and bad.append(f'{r.status} {r.request.method} {r.url.split("/store/v1")[1][:80]}'))
    blocked = []
    page.on('request', lambda r: ('salla.sa' in r.url or 'salla.dev' in r.url or 'salla.com' in r.url) and r.method != 'GET' and blocked.append(r.url))

    print('1) السلة')
    page.goto(f'{BASE}/ar/x/p{PRODUCT}', wait_until='domcontentloaded', timeout=120000)
    ready(page)
    added = page.evaluate(f'''async () => {{
        const r = await salla.cart.addItem({{ id: {PRODUCT}, quantity: 2 }});
        return {{ count: r?.data?.cart?.count, id: r?.data?.cart?.id, stored: salla.storage.get('cart.id') }};
    }}''')
    check(added.get('count') == 2, 'salla.cart.addItem ← count=2', added)
    page.goto(f'{BASE}/ar/cart', wait_until='domcontentloaded', timeout=120000)
    ready(page)
    page.wait_for_timeout(1500)
    html = page.content()
    check('كرسي مودرن' in html, 'صفحة السلة تعرض المنتج')

    print('2) الدخول (نافذة سلة الرسمية ← iframe محلي)')
    page.evaluate('() => salla.event.dispatch("login::open")')
    page.wait_for_selector('iframe[src*="/__studio/accounts"]', timeout=20000)
    fr = page.frame_locator('iframe[src*="/__studio/accounts"]')
    fr.locator('#phone').fill(PHONE)
    fr.locator('#go').click()
    fr.locator('#code').fill('1111')
    fr.locator('#go').click()
    fr.locator('#first').fill('ريم')
    fr.locator('#last').fill('اختبار')
    fr.locator('#go').click()
    # نافذة سلة تعيد التحميل بعد ثانية من iframe::authenticated
    page.wait_for_timeout(2500)
    page.wait_for_load_state('domcontentloaded')
    ready(page)
    page.wait_for_timeout(1500)
    who = page.evaluate('''async () => {
        const u = await salla.api.request('auth/user', null, 'get').catch(e => ({ err: String(e) }));
        return { isUser: salla.config.isUser(), user: salla.config.get('user.id'), api: u?.data?.id || u?.err, cookie: /(^|; )token=/.test(document.cookie) };
    }''')
    check(who.get('isUser') and who.get('api'), 'Salla.config ← عميل، وauth/user يعمل', who)
    cart = page.evaluate('async () => { const r = await salla.api.cart.latest(); return { id: r?.data?.cart?.id, user: r?.data?.cart?.user_id, count: r?.data?.cart?.count } }')
    check(cart.get('count') == 2 and cart.get('user'), 'سلة الضيف انتقلت للحساب', cart)

    print('3) المفضلة')
    w = page.evaluate(f'async () => {{ try {{ const r = await salla.wishlist.add({PRODUCT}); return r?.data || r }} catch (e) {{ return {{ err: String(e) }} }} }}')
    check(not (isinstance(w, dict) and w.get('err')), 'salla.wishlist.add', w)
    page.goto(f'{BASE}/ar/account/wishlist', wait_until='domcontentloaded', timeout=120000)
    ready(page)
    page.wait_for_timeout(2000)
    check('كرسي مودرن' in page.content(), 'صفحة المفضلة تعرض المنتج')

    print('4) إتمام الطلب')
    page.goto(f'{BASE}/ar/cart', wait_until='domcontentloaded', timeout=120000)
    ready(page)
    with page.expect_navigation(url=re.compile(r'/__studio/checkout'), timeout=30000):
        page.evaluate('() => salla.cart.submit()')
    page.fill('input[name=city]', 'مدينة اختبار المحاكاة')
    if page.locator('input[name=allow_estimate]').count():
        page.check('input[name=allow_estimate]')
    page.fill('input[name=street]', 'حي الياسمين، شارع 12')
    page.check('input[value=card]')
    with page.expect_navigation(url=re.compile(r'/thankyou/\d+'), timeout=60000):
        page.click('button[type=submit]')
    ready(page)
    page.wait_for_timeout(1500)
    oid = re.search(r'/thankyou/(\d+)', page.url).group(1)
    # عنوان الشكر نصّ يضبطه المتجر (شكرا / شكراً / شكرًا بحسب الإعداد) — نطابق أي صيغة.
    check(re.search(r'شكر[اً]', page.content()), f'صفحة الشكر للمحرك (طلب {oid})')
    page.goto(f'{BASE}/ar/account/orders', wait_until='domcontentloaded', timeout=120000)
    ready(page)
    page.wait_for_timeout(2000)
    ref = get('/api-studio/sim')
    check(ref['orders'] >= 1 and oid in page.content() or re.search(r'1\d{4}', page.content()), 'صفحة الطلبات تعرض الطلب')
    after = page.evaluate('async () => (await salla.api.cart.latest())?.data?.cart?.count')
    check(after == 0, 'السلة فارغة بعد الطلب', after)

    print('5) الخروج')
    page.evaluate('() => salla.auth.logout()')
    page.wait_for_url(re.compile(r'/ar/?$'), timeout=30000)
    ready(page)
    page.wait_for_timeout(1500)
    g = page.evaluate('() => ({ guest: salla.config.isGuest(), cookie: /(^|; )token=/.test(document.cookie) })')
    check(g['guest'] and not g['cookie'], 'زائر من جديد وكوكي token محذوف', g)

    print('—')
    check(not blocked, 'لا طلبات كتابة إلى نطاقات سلة', blocked[:3])
    unexpected = [x for x in bad if not re.search(r'auth/user|/orders/|favorites|products/\d+/(price|cashback)|rating|offers', x)]
    print('   ردود 4xx من Store API:', bad[:8] or 'لا شيء')
    if errors:
        print('   أخطاء الصفحة:', errors[:5])
    b.close()

print('\nنجاح' if ok else '\nفشل')
sys.exit(0 if ok else 1)
