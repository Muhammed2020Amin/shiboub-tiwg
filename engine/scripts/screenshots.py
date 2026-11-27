#!/usr/bin/env python3
"""صور كاملة لصفحات الثيم والمحرر عبر الاستوديو (بأي وضع بيانات: mock/live/record).

  PLAYWRIGHT_BROWSERS_PATH=~/.cache/ms-playwright python3 scripts/screenshots.py [--out=DIR] [--editor-only]

الزائر: كل الصفحات + نافذة الدخول. العميل (حساب محاكاة + طلب محاكاة): السلة، الدفع، الشكر،
الطلبات، تفاصيل الطلب، المفضلة، الملف الشخصي. المحرر (تصميم shiboub-twig): الرئيسية/المكوّن/المكتبة/الصفحات/المواضع/التصميم/القوائم/الحالات/API/التوافق، ليلي وفاتح.
لا يُكتب شيء إلى سلة (الحساب والسلة والطلب محاكاة محلية).
"""
import json, os, re, sys, time, urllib.parse, urllib.request
from qa_safety import require_mode
if '--editor-only' not in sys.argv:
    require_mode('mock')  # Full album creates simulated accounts and orders; never run against Live.
from playwright.sync_api import sync_playwright

args = dict(a.lstrip('-').split('=', 1) for a in sys.argv[1:] if '=' in a)
OUT = os.path.expanduser(args.get('out', '~/project/screenshots-live'))
BASE = 'http://studio.test:5180'
API = 'http://127.0.0.1:5180'
H = {'content-type': 'application/json', 'x-forwarded-host': 'studio.test:5180', 'origin': BASE}
os.makedirs(OUT, exist_ok=True)
manifest = []


def req(method, path, body=None, extra=None, raw=False):
    data = None if body is None else (body if raw else json.dumps(body).encode())
    r = urllib.request.Request(API + path, data=data, headers={**H, **(extra or {})}, method=method)
    return json.loads(urllib.request.urlopen(r, timeout=60).read())


def settle(page, full=True):
    """ينتظر الترطيب ثم يمرّر الصفحة كلها لتحميل الصور الكسولة."""
    page.wait_for_function('() => window.__TSR_ROUTER__ && window.salla', timeout=120000)
    page.wait_for_timeout(1500)
    if full:
        h = page.evaluate('() => document.documentElement.scrollHeight')
        y = 0
        while y < h:
            y += 600
            page.evaluate(f'window.scrollTo(0, {y})')
            page.wait_for_timeout(180)
            h = page.evaluate('() => document.documentElement.scrollHeight')
        page.wait_for_timeout(1200)
        page.evaluate('window.scrollTo(0, 0)')
    page.wait_for_timeout(1200)


# صناديق 2GB: الاستوديو (Vite+SSR) ~800-900MB في الذروة + Chromium أثناء لقطة صفحة كاملة تجاوزا الذاكرة
# فقتل OOM الاستوديو. عزل المواقع يعطي youtube/google إطارات بعمليات مستقلة — نطفئه ونحدّ ذاكرة JS للعارض.
CHROME_ARGS = ['--host-resolver-rules=MAP studio.test 127.0.0.1', '--no-sandbox',
               '--disable-features=site-per-process,IsolateOrigins', '--renderer-process-limit=2',
               '--js-flags=--max-old-space-size=384', '--disable-gpu', '--disable-extensions']


def shot(page, name, title, url=None, full=True, wait=None):
    if url:
        resp = page.goto(BASE + url, wait_until='domcontentloaded', timeout=180000)
        status = resp.status if resp else 0
    else:
        status = 200
    if wait:
        wait(page)
    elif url and not url.startswith('/__studio') and not url.startswith('/editor'):
        settle(page, full)
    file = os.path.join(OUT, f'{len(manifest) + 1:02d}-{name}.png')
    page.screenshot(path=file, full_page=full)
    manifest.append({'file': os.path.basename(file), 'title': title, 'url': url or page.url.replace(BASE, ''), 'status': status})
    print(f'  {len(manifest):02d} {status} {title}  ({page.url.replace(BASE, "")})')



def editor_shots(b):
    """لقطات محرر الثيم: السمة الليلية (افتراضي محرر Twig) ثم الفاتحة. مسودة فقط — لا حفظ."""
    print('المحرر')
    ed = b.new_context(viewport={'width': 1600, 'height': 1000}, locale='ar-SA')
    ed.add_init_script("try { localStorage.setItem('ed-chrome-theme', 'dark'); localStorage.removeItem('ed-device'); sessionStorage.removeItem('ed-tab'); } catch {}")
    e = ed.new_page()
    e.on('dialog', lambda d: d.accept())
    def ready(path_re=r'\/ar'):
        e.wait_for_function(f"() => /{path_re}/.test(document.querySelector('#preview-frame').src)", timeout=60000)
        e.wait_for_selector('#frame-loading', state='hidden', timeout=180000)
        e.wait_for_timeout(4500)
    e.goto(BASE + '/editor/', wait_until='domcontentloaded', timeout=120000)
    e.wait_for_selector('#home-elements .element-item', timeout=90000)
    ready()
    shot(e, 'editor-home', 'المحرر — عناصر الرئيسية وهيكل الصفحة (ليلي)', full=False)
    e.locator('#home-elements .element-item').first.locator('.el-act--edit').click()
    e.wait_for_selector('#ce-body .setting-row', timeout=10000)
    e.wait_for_timeout(1500)
    shot(e, 'editor-component', 'المحرر — تحرير مكوّن (حقول twilight.json)', full=False)
    e.click('#btn-ce-back')
    e.click('#btn-add-element')
    e.wait_for_selector('#library-grid .library-item', timeout=10000)
    e.wait_for_timeout(1200)
    shot(e, 'editor-library', 'المحرر — مكتبة المكوّنات (مخصص + مدمج)', full=False)
    e.click('#btn-close-library')
    e.click('#pages-dd-btn')
    e.wait_for_timeout(500)
    shot(e, 'editor-pages', 'المحرر — قائمة الصفحات (26 صفحة)', full=False)
    e.click('.pdd-item[data-page="product"]')
    ready(r'\/p\d+')
    e.wait_for_selector('#ps-hook option', state='attached', timeout=30000)
    e.locator('#product-structure').scroll_into_view_if_needed()
    e.wait_for_timeout(800)
    shot(e, 'editor-product-hooks', 'المحرر — صفحة منتج: المواضع والأقسام المضافة', full=False)
    e.click('.etab[data-tab="design"]')
    e.wait_for_timeout(1500)
    shot(e, 'editor-design', 'المحرر — خيارات التصميم (الهوية والألوان)', full=False)
    e.locator('#design-settings').scroll_into_view_if_needed()
    e.wait_for_timeout(600)
    shot(e, 'editor-design-settings', 'المحرر — إعدادات twilight.json (مجموعات)', full=False)
    e.click('.etab[data-tab="menus"]')
    e.wait_for_selector('#menu-editor-main .menu-item-row', timeout=30000)
    e.wait_for_timeout(800)
    shot(e, 'editor-menus', 'المحرر — قوائم المتجر (هيدر/فوتر)', full=False)
    e.click('.etab[data-tab="states"]')
    e.wait_for_selector('#sim-box .stat-line', timeout=30000)
    e.wait_for_timeout(800)
    shot(e, 'editor-states', 'المحرر — المعاينة والنشر (HMR + إحصاءات + محاكاة)', full=False)
    e.click('#btn-api')
    e.wait_for_function("() => !/جارٍ/.test(document.querySelector('#api-status').textContent)", timeout=30000)
    e.wait_for_timeout(600)
    shot(e, 'editor-api', 'المحرر — مصدر البيانات (محلي/حي/تسجيل + مزامنة)', full=False)
    e.keyboard.press('Escape')
    e.click('#btn-compat')
    e.wait_for_selector('#compat-list .compat-row:not(.is-busy)', timeout=60000)
    e.wait_for_timeout(600)
    shot(e, 'editor-compat', 'المحرر — فحص التوافق قبل الرفع', full=False)
    e.keyboard.press('Escape')
    # السمة الفاتحة
    e.click('#btn-ed-theme')
    e.click('.etab[data-tab="home"]')
    e.click('#device-switch [data-device=mobile]')
    e.wait_for_timeout(2500)
    shot(e, 'editor-mobile-light', 'المحرر — معاينة الجوال (سمة فاتحة)', full=False)
    e.click('#device-switch [data-device=desktop]')
    e.click('.etab[data-tab="preferences"]')
    e.check('input[name="preview-lang"][value="en"]')
    ready(r'\/en')
    shot(e, 'editor-en-light', 'المحرر — إعدادات المعاينة + الإنجليزية (فاتح)', full=False)
    ed.close()


if '--editor-only' in sys.argv:
    # إعادة لقطات المحرر فقط: تُبقى لقطات المتجر من manifest الحالي وتُستبدل لقطات editor-*
    old = json.load(open(os.path.join(OUT, 'manifest.json')))
    for sh in old['shots']:
        if re.match(r'^\d+-editor-', sh['file']):
            try: os.remove(os.path.join(OUT, sh['file']))
            except FileNotFoundError: pass
        else:
            manifest.append(sh)
    with sync_playwright() as p:
        b = p.chromium.launch(args=CHROME_ARGS)
        editor_shots(b)
        b.close()
    json.dump({'mode': old['mode'], 'taken_at': old['taken_at'], 'editor_taken_at': time.strftime('%Y-%m-%d %H:%M'), 'shots': manifest}, open(os.path.join(OUT, 'manifest.json'), 'w'), ensure_ascii=False, indent=2)
    print(f'\n{len(manifest)} صورة ← {OUT}')
    sys.exit(0)

with sync_playwright() as p:
    b = p.chromium.launch(args=CHROME_ARGS)
    mode = req('GET', '/api-studio/status')['mode']
    print(f'وضع البيانات: {mode}')

    # ── الزائر ──
    print('الزائر')
    guest = b.new_context(viewport={'width': 1440, 'height': 900}, locale='ar-SA', device_scale_factor=1)
    g = guest.new_page()
    for name, title, url in [
        ('home-ar', 'الرئيسية (عربي)', '/ar'),
        ('home-en', 'الرئيسية (إنجليزي)', '/en'),
        ('product', 'صفحة منتج (نفد المخزون)', '/ar/x/p677709975'),
        ('product-instock', 'صفحة منتج متوفر', '/ar/x/p95914169'),
        ('product-options', 'صفحة منتج بخيارات', '/ar/x/p73203761'),
        ('category', 'تصنيف', '/ar/%D8%A7%D9%83%D8%B3%D8%B3%D9%88%D8%B1%D8%A7%D8%AA/c1309167683'),
        ('products', 'كل المنتجات (الأحدث)', '/ar/products?source=latest'),
        ('offers', 'العروض', '/ar/products?source=offers'),
        ('search', 'نتائج البحث', '/ar/search?q=%D9%83%D8%B1%D8%B3%D9%8A'),
        ('brands', 'العلامات التجارية', '/ar/brands'),
        ('brand', 'علامة تجارية', '/ar/brands/1146128145'),
        ('blog', 'المدونة', '/ar/blog'),
        ('blog-article', 'مقال', '/ar/blog/-/a-1141563175'),
        ('testimonials', 'آراء العملاء', '/ar/testimonials'),
        ('reviews', 'تقييمات المنتجات', '/ar/reviews'),
        ('not-found', 'صفحة غير موجودة (404)', '/ar/this-page-does-not-exist'),
    ]:
        try:
            shot(g, name, title, url)
        except Exception as e:
            print(f'  ✗ {title}: {str(e)[:120]}')

    g.goto(BASE + '/ar', wait_until='domcontentloaded')
    settle(g, full=False)
    g.evaluate('() => salla.event.dispatch("login::open")')
    g.wait_for_selector('iframe[src*="/__studio/accounts"]', timeout=20000)
    g.wait_for_timeout(2000)
    shot(g, 'login-modal', 'نافذة الدخول (محاكاة محلية)', full=False)
    fr = g.frame_locator('iframe[src*="/__studio/accounts"]')
    fr.locator('#phone').fill('555123456')
    fr.locator('#go').click()
    fr.locator('#code').wait_for(timeout=10000)
    g.wait_for_timeout(800)
    shot(g, 'login-otp', 'نافذة الدخول — رمز التحقق', full=False)
    guest.close()

    # ── العميل (حساب محاكاة) ──
    print('العميل')
    phone = '5' + str(int(time.time()))[-8:]
    req('POST', '/store/v1/auth/mobile/verify', {'phone': phone, 'code': '1111'})
    tok = req('POST', '/store/v1/auth/register', {'phone': phone, 'code': '1111', 'first_name': 'سارة', 'last_name': 'العتيبي', 'email': f'sara{phone[-4:]}@example.com'})['data']['token']
    A = {'authorization': 'Bearer ' + tok}
    cid = req('GET', '/store/v1/cart/latest', extra=A)['data']['cart']['id']
    for pid, q in [(95914169, 2), (1476761769, 1), (478424551, 1)]:
        try:
            req('POST', f'/store/v1/cart/{cid}/item/{pid}/add', {'quantity': q}, A)
        except Exception as e:
            print('   add', pid, e)
    for pid in (95914169, 2106933489):
        try:
            req('POST', f'/store/v1/products/favorites/{pid}', {}, A)
        except Exception:
            pass

    # دخول حقيقي من نافذة سلة (SDK يقرأ التوكن من تخزينه لا من الكوكي — كوكي وحده = زائر).
    cust = b.new_context(viewport={'width': 1440, 'height': 900}, locale='ar-SA')
    c = cust.new_page()
    c.goto(BASE + '/ar', wait_until='domcontentloaded', timeout=180000)
    settle(c, full=False)
    c.evaluate('() => salla.event.dispatch("login::open")')
    c.wait_for_selector('iframe[src*="/__studio/accounts"]', timeout=20000)
    lf = c.frame_locator('iframe[src*="/__studio/accounts"]')
    lf.locator('#phone').fill(phone)
    lf.locator('#go').click()
    lf.locator('#code').fill('1111')
    with c.expect_navigation(timeout=60000):
        lf.locator('#go').click()
    settle(c, full=False)
    print('   دخول:', c.evaluate('() => [salla.config.isUser(), salla.config.get("user.first_name")]'))
    shot(c, 'cart', 'السلة (عميل مسجّل)', '/ar/cart')
    shot(c, 'checkout', 'صفحة الدفع (محاكاة)', f'/__studio/checkout?cart={cid}&lang=ar', wait=lambda pg: pg.wait_for_timeout(800))
    c.fill('input[name=street]', 'حي الياسمين، شارع الأمير سلطان')
    with c.expect_navigation(url=re.compile(r'/thankyou/\d+'), timeout=120000):
        c.click('button[type=submit]')
    settle(c)
    oid = re.search(r'/thankyou/(\d+)', c.url).group(1)
    shot(c, 'thankyou', f'صفحة الشكر (طلب {oid})')
    for name, title, url in [
        ('orders', 'طلباتي', '/ar/account/orders'),
        ('order-detail', 'تفاصيل الطلب', f'/ar/account/orders/{oid}'),
        ('wishlist', 'المفضلة', '/ar/account/wishlist'),
        ('profile', 'الملف الشخصي', '/ar/account/profile'),
    ]:
        try:
            shot(c, name, title, url)
        except Exception as e:
            print(f'  ✗ {title}: {str(e)[:120]}')

    # ── الجوال ──
    cust.close()  # تحرير الذاكرة (sandbox بـ 2GB) قبل لقطات الجوال
    print('الجوال')
    mob = b.new_context(viewport={'width': 390, 'height': 844}, locale='ar-SA', device_scale_factor=1.5, is_mobile=True, has_touch=True)
    m = mob.new_page()
    shot(m, 'mobile-home', 'الرئيسية — جوال', '/ar')
    shot(m, 'mobile-product', 'منتج — جوال', '/ar/x/p95914169')
    mob.close()

    # ── المحرر (تصميم shiboub-twig) ──
    editor_shots(b)
    b.close()

json.dump({'mode': mode, 'taken_at': time.strftime('%Y-%m-%d %H:%M'), 'shots': manifest}, open(os.path.join(OUT, 'manifest.json'), 'w'), ensure_ascii=False, indent=2)
print(f'\n{len(manifest)} صورة ← {OUT}')
