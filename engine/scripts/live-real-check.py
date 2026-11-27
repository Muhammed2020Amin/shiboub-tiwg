#!/usr/bin/env python3
"""فحص «الوضع الحي حقيقي بلا محاكاة» في متصفح فعلي — كالمحرك الرسمي.

يتحقق أن كل تفاعل الزائر يصل إلى سلة نفسها (api.salla.dev / accounts.salla.com) لا إلى محاكاة محلية:
  1) الإعدادات: store.api = api.salla.dev، login.url = accounts.salla.com، الزائر guest من سلة.
  2) إضافة للسلة من زر صفحة المنتج ← طلب SDK إلى api.salla.dev (سلة حقيقية برقم من سلة).
  3) صفحة السلة تعرض البند من سلة (cart/{id} عبر الوكيل الشفاف، المصدر live).
  4) تبديل العملة من نافذة اللغة والعملة الرسمية (salla-localization-modal) ← الأسعار بالعملة الجديدة.
  5) تبديل اللغة من النافذة نفسها ← /en.
  6) البحث ← نتائج من سلة.
  7) نافذة الدخول ← iframe ‏accounts.salla.com الحقيقي يُحمَّل ويطلب سلة مباشرة.
  8) لا طلب واحد إلى المحاكاة (/__studio/accounts، x-studio-source: sim، 409 LOCAL_SIMULATION_ONLY).

الاستعمال (الاستوديو يعمل بـ STUDIO_DATA_MODE=live):
  PLAYWRIGHT_BROWSERS_PATH=~/.cache/ms-playwright python3 scripts/live-real-check.py
"""
import json
import re
import sys
import urllib.request

from qa_safety import require_opt_in
require_opt_in('STUDIO_QA_ALLOW_LIVE_WRITES')
from playwright.sync_api import sync_playwright

# localhost تحديدًا (كـ salla theme dev): نافذة الدخول الحقيقية (accounts.salla.com) لا تثق إلا بصفحة أم على
# localhost أو نطاقات سلة أو نطاق متجر مسجّل — على أي مضيف آخر تبقى «Loading...» (قيد أمني في سلة نفسها).
# المحرك يحوّل localhost إلى /dev-<username>/… (اصطلاحه للتطوير المحلي).
BASE = 'http://localhost:5180'
PRODUCT = '/ar/x/p95914169'  # متوفر
ARGS = ['--no-sandbox',
        '--disable-features=site-per-process,IsolateOrigins', '--renderer-process-limit=2',
        '--js-flags=--max-old-space-size=384', '--disable-gpu']

results = []


def check(ok, label, detail=''):
    results.append(bool(ok))
    print(f"  {'✓' if ok else '✗'} {label}{(' — ' + detail) if detail else ''}")


def status():
    r = urllib.request.Request('http://127.0.0.1:5180/api-studio/status', headers={'x-forwarded-host': 'studio.test:5180'})
    return json.loads(urllib.request.urlopen(r, timeout=30).read())


def salla_price(currency, lang):
    """سعر المنتج كما تعيده سلة نفسها لهذه العملة (عبر الوكيل الشفاف) — مرجع المقارنة."""
    r = urllib.request.Request(f'http://127.0.0.1:5180/store/v1/products/{PRODUCT.rsplit("p", 1)[1]}/details',
                               headers={'x-forwarded-host': 'studio.test:5180', 'currency': currency, 'accept-language': lang,
                                        'accept': 'application/json', 's-source': 'twilight', 's-theme-type': 'react',
                                        'user-agent': 'Mozilla/5.0 (studio live-real-check)'})
    return json.loads(urllib.request.urlopen(r, timeout=30).read())['data']['price']


def fmt(n):
    return f'{n:g}'


def ready(page):
    page.wait_for_function('() => window.__TSR_ROUTER__ && window.salla && salla.config && salla.config.get("store.id")', timeout=120000)
    page.wait_for_timeout(1500)


mode = status().get('mode')
print(f'وضع البيانات: {mode}')
if mode == 'mock':
    print('هذا الفحص للوضع الحي — شغّل الاستوديو بـ STUDIO_DATA_MODE=live')
    sys.exit(2)

with sync_playwright() as p:
    b = p.chromium.launch(args=ARGS)
    ctx = b.new_context(viewport={'width': 1366, 'height': 900}, locale='ar-SA')
    page = ctx.new_page()
    net = []  # (method, url, status, source)

    def on_response(r):
        u = r.url
        if 'api.salla.dev' in u or '/store/v1/' in u or 'accounts.salla.com' in u or '/__studio/' in u:
            try:
                src = r.headers.get('x-studio-source', '')
            except Exception:
                src = ''
            net.append((r.request.method, u, r.status, src))

    page.on('response', on_response)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)[:160]))

    # 1) الإعدادات
    print('1) الإعدادات من سلة')
    page.goto(BASE + PRODUCT, wait_until='domcontentloaded', timeout=180000)
    ready(page)
    cfg = page.evaluate('''() => ({ api: salla.config.get("store.api"), login: salla.config.get("login.url"),
        mode: salla.config.get("login.mode"), type: salla.config.get("user.type"), store: salla.config.get("store.id") })''')
    check(cfg['api'].startswith('https://api.salla.dev/store/v1'), 'store.api = api.salla.dev (SDK يكلّم سلة مباشرة)', cfg['api'])
    check(cfg['login'] == 'https://accounts.salla.com', 'login.url = accounts.salla.com (نافذة الدخول الحقيقية)', cfg['login'])
    check(cfg['type'] == 'guest', 'الزائر guest كما تعيده سلة', str(cfg['type']))
    check('/dev-' in page.url, 'المضيف localhost بمسار المحرك /dev-<username>/ كـ salla theme dev', page.url.replace(BASE, ''))

    # 2) إضافة للسلة من زر الصفحة
    print('2) إضافة للسلة (زر صفحة المنتج)')
    n0 = len(net)
    clicked = page.evaluate('''() => {
        const btn = [...document.querySelectorAll('button')].find(b => /أضف إلى السلة|Add to cart/i.test(b.textContent || '') && b.offsetParent);
        if (!btn) return false; btn.click(); return true; }''')
    check(clicked, 'وُجد زر «أضف إلى السلة» ونُقر')
    page.wait_for_timeout(6000)
    adds = [x for x in net[n0:] if x[0] == 'POST' and re.search(r'/cart/\d+/item/95914169', x[1])]
    real_add = [x for x in adds if 'api.salla.dev' in x[1]]
    check(real_add and real_add[-1][2] == 200, 'طلب الإضافة ذهب إلى api.salla.dev وردّ 200',
          (real_add[-1][1].split('/store/v1')[1] + f' → {real_add[-1][2]}') if real_add else str(adds))
    cart_id = page.evaluate('() => { const c = salla.storage.get("cart"); return c && (c.id || c); }')
    check(cart_id and re.fullmatch(r'\d{10,}', str(cart_id)), 'رقم السلة من سلة الحقيقية', str(cart_id))

    # 3) صفحة السلة
    print('3) صفحة السلة')
    page.goto(BASE + '/ar/cart', wait_until='domcontentloaded', timeout=180000)
    ready(page)
    page.wait_for_timeout(4000)
    has_item = page.evaluate('() => /كرسي/.test(document.querySelector("main")?.innerText || document.body.innerText)')
    check(has_item, 'البند المضاف ظاهر في صفحة السلة')
    cart_reads = [x for x in net if x[0] == 'GET' and re.search(rf'/cart/{cart_id}(\?|$)', x[1])]
    check(cart_reads and all(x[2] == 200 for x in cart_reads) and all(x[3] in ('live', '') for x in cart_reads),
          f'cart/{cart_id} يُقرأ من سلة (المصدر live لا sim)', ', '.join(f"{x[2]}/{x[3] or 'direct'}" for x in cart_reads[-3:]))

    # 4+5) العملة واللغة من نافذة اللغة والعملة الرسمية
    print('4) العملة و5) اللغة (salla-localization-modal)')
    page.goto(BASE + PRODUCT, wait_until='domcontentloaded', timeout=180000)
    ready(page)
    sar, usd = salla_price('SAR', 'ar'), salla_price('USD', 'en')
    text_before = page.evaluate('() => document.querySelector("main")?.innerText || ""')
    check(fmt(sar) in text_before.replace('٠', '0'), f'سعر المنتج على الصفحة = سعر سلة بالريال ({fmt(sar)})')
    # كما يفعل الزائر: زر العملة في الشريط العلوي ← نافذة salla-localization-modal ← USD + English ← «موافق»
    page.evaluate('''() => { const b = [...document.querySelectorAll('button.site-header__topnav-action')].find(b => /SAR|ر\\.س/.test(b.textContent)); b && b.click(); }''')
    opened, picked = 'ok', 'ok'
    try:
        page.wait_for_selector('select[name="currency"]', state='visible', timeout=30000)
        page.select_option('select[name="currency"]', 'USD')
        page.get_by_text('English', exact=True).last.click()
        page.get_by_role('button', name=re.compile('موافق|OK|Confirm')).last.click()
    except Exception as e:
        picked = str(e)[:120]
    check(opened == 'ok' and picked == 'ok', 'نافذة اللغة والعملة: اختيرت USD + English وضُغط «موافق»', picked if picked != 'ok' else '')
    try:
        page.wait_for_url(re.compile(r'/en(/|\?|$)'), timeout=60000)
    except Exception:
        pass
    ready(page)
    page.wait_for_timeout(2500)
    cookies = {c['name']: c['value'] for c in ctx.cookies(BASE)}
    check(cookies.get('s-curr') == 'USD', 'كوكي s-curr = USD (كتبه SDK سلة)', str(cookies.get('s-curr')))
    check(re.search(r'/en(/|\?|$)', page.url), 'اللغة تبدلت إلى /en', page.url.replace(BASE, ''))
    text_after = page.evaluate('() => document.querySelector("main")?.innerText || ""')
    m = re.search(re.escape(fmt(usd)) + r'\s*(USD|\$)|(USD|\$)\s*' + re.escape(fmt(usd)), text_after)
    check(m, f'السعر بعد التبديل = سعر سلة بالدولار ({fmt(sar)} SAR → {fmt(usd)} USD)', m.group(0) if m else 'غير موجود')
    # إعادة العملة
    page.evaluate('() => { salla.cookie.set("s-curr", "SAR"); }')

    # 6) البحث
    print('6) البحث')
    page.goto(BASE + '/ar/search?q=%D9%83%D8%B1%D8%B3%D9%8A', wait_until='domcontentloaded', timeout=180000)
    ready(page)
    page.wait_for_timeout(3000)
    found = page.evaluate('() => document.querySelectorAll("main a[href*=\\"/p\\"]").length')
    check(found > 0, 'نتائج بحث «كرسي» من سلة', f'{found} رابط منتج')

    # 7) نافذة الدخول الحقيقية
    print('7) نافذة الدخول')
    page.evaluate('() => salla.event.dispatch("login::open")')
    frame = None
    for _ in range(40):
        page.wait_for_timeout(500)
        frame = next((f for f in page.frames if f.url.startswith('https://accounts.salla.com')), None)
        if frame:
            break
    check(frame is not None, 'iframe ‏accounts.salla.com فُتح داخل نافذة الدخول', frame.url[:80] if frame else 'لا iframe')
    if frame:
        try:
            frame.wait_for_selector('input', timeout=30000)
            n_inputs = frame.evaluate('() => document.querySelectorAll("input").length')
        except Exception as e:
            n_inputs = 0
        check(n_inputs > 0, 'نموذج الدخول من سلة ظاهر (حقول إدخال)', f'{n_inputs} حقل')
    acc = [x for x in net if 'accounts.salla.com' in x[1]]
    check(acc and acc[0][2] < 400, 'accounts.salla.com أجاب', f'{acc[0][2]}' if acc else '—')

    # 8) لا محاكاة
    print('8) لا محاكاة')
    sim = [x for x in net if re.search(r'/__studio/(accounts|checkout)', x[1]) or x[3] == 'sim' or x[2] == 409]
    check(not sim, 'لا طلب واحد إلى المحاكاة المحلية', str(sim[:3]) if sim else f'{len(net)} طلب فُحص')
    direct = sum(1 for x in net if 'api.salla.dev' in x[1])
    proxied = sum(1 for x in net if '/store/v1/' in x[1] and 'api.salla.dev' not in x[1])
    print(f'     طلبات SDK مباشرة إلى سلة: {direct} · طلبات المحرك عبر الوكيل الشفاف: {proxied}')
    if errors:
        print('     أخطاء صفحة:', errors[:3])
    b.close()

ok = all(results)
print(f"\n{'نجاح' if ok else 'فشل'}: {sum(results)}/{len(results)}")
sys.exit(0 if ok else 1)
