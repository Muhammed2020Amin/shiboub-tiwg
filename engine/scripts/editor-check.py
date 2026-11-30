#!/usr/bin/env python3
"""اختبار محرر الثيم (/editor/ — تصميم shiboub-twig) من المتصفح: واجهة ← مسودة ← طبقات API ← تحديث الإطار.

  cd dev && PLAYWRIGHT_BROWSERS_PATH=$HOME/.cache/ms-playwright python3 scripts/editor-check.py

يحفظ الحالة المحفوظة قبل البدء ويعيدها في النهاية (import) حتى لا يترك أثرًا في dev/data.
"""
import json, sys, time, urllib.request
from qa_safety import require_opt_in
require_opt_in('STUDIO_QA_ALLOW_LOCAL_PERSIST')
from playwright.sync_api import sync_playwright

BASE = 'http://studio.test:5180'
API = 'http://127.0.0.1:5180'
H = {'content-type': 'application/json', 'x-forwarded-host': 'studio.test:5180', 'origin': BASE}
SHOT = '/home/user/project/_ref/new-editor-shots/check-final.png'

def get(path):
    req = urllib.request.Request(API + path, headers={'x-forwarded-host': 'studio.test:5180'})
    return json.loads(urllib.request.urlopen(req).read())

def post(path, body):
    req = urllib.request.Request(API + path, data=json.dumps(body).encode(), headers=H, method='POST')
    return json.loads(urllib.request.urlopen(req).read())

H['x-studio-store'] = str(get('/api-studio/status')['store_id'])
ORIGINAL = get('/api-editor/state')['saved']
ok = True

def check(cond, label, extra=''):
    global ok
    ok &= bool(cond)
    print(('  ✓ ' if cond else '  ✗ ') + label + (f'  [{extra}]' if extra and not cond else ''))

FRAME_STATE = """() => ({
  primary: getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim(),
  font: getComputedStyle(document.documentElement).getPropertyValue('--font-main').trim(),
  bodyClass: document.body.className,
  blocks: document.querySelectorAll('[data-home-block]').length,
  marker: window.__edMarker || null,
})"""
ED = "(expr) => import('/editor/js/core.js').then((m) => { const ED = m.ED; return eval(expr); })"

def ed(page, expr):
    return page.evaluate(ED, expr)

def preview(page):
    for _ in range(200):
        f = next((fr for fr in page.frames if '_draft=' in fr.url), None)
        if f: return f
        page.wait_for_timeout(100)
    raise RuntimeError('لا إطار معاينة')

def wait_ready(page, path_re):
    page.wait_for_function(f"() => /{path_re}/.test(document.querySelector('#preview-frame').src)", timeout=60000)
    page.wait_for_selector('#frame-loading', state='hidden', timeout=180000)
    f = preview(page)
    f.wait_for_function('() => window.__TSR_ROUTER__ && window.__STUDIO__', timeout=120000)
    return f

try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--host-resolver-rules=MAP studio.test 127.0.0.1', '--no-sandbox'])
        page = b.new_context(viewport={'width': 1440, 'height': 900}).new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append('editor: ' + str(e)[:300]))
        page.on('console', lambda m: m.type == 'error' and m.page and m.location.get('url', '').find('/editor/') >= 0 and errors.append('console: ' + m.text[:200]))
        page.on('response', lambda r: r.status >= 400 and r.frame == page.main_frame and errors.append(f'http {r.status}: {r.url}'))
        page.on('dialog', lambda d: d.accept())

        print('1) تحميل المحرر والإطار')
        t0 = time.time()
        page.goto(f'{BASE}/editor/', wait_until='domcontentloaded')
        frame = wait_ready(page, r'\/ar')
        print(f'   الإطار جاهز خلال {time.time()-t0:.1f}s  ·  {frame.url}')
        page.wait_for_selector('#home-elements .element-item', timeout=60000)
        n_el = page.locator('#home-elements .element-item').count()
        check(n_el >= 3, f'عناصر الرئيسية من المتجر: {n_el}')
        check('محرر' in page.locator('#meta-theme-name').inner_text(), 'اسم الثيم: ' + page.locator('#meta-theme-name').inner_text())
        check('Twilight' in page.locator('#meta-version').inner_text(), 'نسخة المحرك: ' + page.locator('#meta-version').inner_text())
        check(page.locator('#live-badge-text').inner_text().strip() not in ('', '…'), 'شارة المصدر: ' + page.locator('#live-badge-text').inner_text())
        check(page.locator('#editor-tabs .etab').count() == 6, 'ستة تبويبات في الشريط الجانبي (كمحرر Twig)')
        page.wait_for_function("() => document.querySelector('#pages-dd-label').textContent.includes('الرئيسية')", timeout=30000)
        check(True, 'رسالة location من الإطار ← قائمة الصفحات: الرئيسية')
        check(page.locator('#status-saved').inner_text() == 'محفوظ', 'الحالة الأولى: ' + page.locator('#status-saved').inner_text())
        frame.evaluate('() => { window.__edMarker = 1 }')

        print('2) خيارات التصميم: اللون والخط والإعدادات')
        page.click('.etab[data-tab="design"]')
        page.wait_for_selector('#design-colors .color-hex', timeout=10000)
        page.locator('#design-colors .color-hex').first.fill('#2563eb')
        frame.wait_for_function("() => getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim() === '#2563eb'", timeout=20000)
        check(frame.evaluate(FRAME_STATE)['marker'] == 1, 'اللون يُطبّق في المكان بلا إعادة تحميل')
        check('غير محفوظ' in page.locator('#status-saved').inner_text(), 'الحالة بعد التعديل: ' + page.locator('#status-saved').inner_text())
        check('is-dirty' in (page.locator('#btn-save').get_attribute('class') or ''), 'زر الحفظ يشير لتعديلات معلّقة')
        page.locator('#design-fonts select').first.select_option('Cairo')
        frame.wait_for_function("() => /Cairo/.test(getComputedStyle(document.documentElement).getPropertyValue('--font-main'))", timeout=20000)
        check(True, 'الخط Cairo طُبّق: ' + frame.evaluate(FRAME_STATE)['font'])
        row = page.locator('#design-settings .setting-row[data-field=topnav_is_dark]')
        check(row.count() == 1, 'حقل topnav_is_dark ضمن مجموعات twilight.json')
        before = 'topnav-is-dark' in frame.evaluate(FRAME_STATE)['bodyClass']
        row.locator('label.ed-switch').click()
        frame.wait_for_function(f"() => document.body.classList.contains('topnav-is-dark') === {'false' if before else 'true'}", timeout=20000)
        check(True, f'topnav-is-dark: {before} → {not before}')
        check(ed(page, "Object.hasOwn(ED.state.settings, 'topnav_is_dark')"), 'الإعداد سُجّل كتجاوز في المسودة')
        page.locator('#design-settings .setting-row[data-field=header_layout] select').select_option('lite')
        page.wait_for_timeout(250)
        check(page.locator('#design-settings .setting-row[data-field=enable_more_menu]').count() == 0, 'الشرط: enable_more_menu مخفي مع lite')
        page.locator('#design-settings .setting-row[data-field=header_layout] select').select_option('default')
        page.wait_for_timeout(250)
        check(page.locator('#design-settings .setting-row[data-field=enable_more_menu]').count() == 1, 'الشرط: enable_more_menu ظاهر مع default')

        print('3) عناصر الرئيسية: إخفاء، تعديل حقول، إضافة من المكتبة')
        page.click('.etab[data-tab="home"]')
        page.wait_for_timeout(300)
        nb = frame.evaluate(FRAME_STATE)['blocks']
        page.locator('#home-elements .element-item').last.locator('.el-act--eye').click()
        frame.wait_for_function(f"() => document.querySelectorAll('[data-home-block]').length === {nb - 1}", timeout=30000)
        check(True, f'إخفاء عنصر: {nb} → {nb-1} في الصفحة')
        check(ed(page, 'ED.state.home.enabled && ED.state.home.layout.length') == n_el, 'أول تعديل حوّل عناصر المتجر إلى تخطيط محلي بنفس العدد')
        check(page.locator('#home-elements .element-item.is-hidden-el').count() == 1, 'العنصر المخفي معلَّم في القائمة')
        page.locator('#home-elements .element-item').first.locator('.el-act--edit').click()
        page.wait_for_selector('#ce-body .setting-row', timeout=10000)
        check('تعديل' in page.locator('#ce-title').inner_text(), 'صفحة تعديل العنصر: ' + page.locator('#ce-title').inner_text())
        title_in = page.locator('#ce-body .repeater__item [data-field=title] input').first
        title_in.fill('عنوان من المحرر ✓')
        frame.wait_for_function("() => document.body.textContent.includes('عنوان من المحرر ✓')", timeout=30000)
        check(True, 'تعديل عنوان شريحة يظهر في الصفحة')
        page.click('#btn-ce-back')
        page.click('#btn-add-element')
        page.wait_for_selector('#library-grid .library-item', timeout=10000)
        nlib = page.locator('#library-grid .library-item').count()
        check(nlib >= 10, f'مكتبة المكوّنات: {nlib} (مخصص + مدمج)')
        page.fill('#library-search', 'store-features')
        page.wait_for_timeout(200)
        page.locator('#library-grid .library-item').first.click()
        page.wait_for_timeout(400)
        check(page.locator('#home-elements .element-item').count() == n_el + 1, 'إضافة «مميزات المتجر» إلى الرئيسية')
        check(frame.evaluate(FRAME_STATE)['marker'] == 1, 'لا إعادة تحميل طوال التعديلات')

        print('4) قوائم المتجر')
        page.click('.etab[data-tab="menus"]')
        page.wait_for_selector('#menu-editor-main .menu-item-row input', timeout=30000)
        page.locator('#menu-editor-main .menu-item-row input').first.fill('رابط من المحرر')
        frame.wait_for_function("() => document.body.textContent.includes('رابط من المحرر')", timeout=30000)
        check(True, 'تعديل عنوان في القائمة الرئيسية يظهر في الهيدر')
        check(ed(page, "Array.isArray(ED.state.menus.header.ar)"), 'القائمة صارت طبقة محلية (menus.header.ar)')

        print('5) الحفظ والتراجع')
        page.keyboard.press('Control+s')
        page.wait_for_function("() => document.querySelector('#status-saved').textContent.startsWith('محفوظ')", timeout=15000)
        saved = get('/api-editor/state')['saved']
        check(saved['color'].get('primary') == '#2563eb' and saved['font'] and saved['font']['name'] == 'Cairo', 'المحفوظ يحوي اللون والخط')
        check(saved['home']['enabled'] and len(saved['home']['layout']) == n_el + 1, f'المحفوظ يحوي التخطيط ({len(saved["home"]["layout"] or [])})')
        check((saved.get('menus') or {}).get('header', {}).get('ar', [{}])[0].get('title') == 'رابط من المحرر', 'المحفوظ يحوي القائمة (store-overrides.json)')
        page.click('.etab[data-tab="design"]')
        page.locator('#design-colors .color-hex').first.fill('#dc2626')
        frame.wait_for_function("() => getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim() === '#dc2626'", timeout=20000)
        page.click('#btn-undo')
        frame.wait_for_function("() => getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim() === '#2563eb'", timeout=20000)
        check(True, 'التراجع يعيد اللون في الإطار')

        print('6) صفحة منتج: أقسام مضافة لموضع (hooks)')
        page.click('#pages-dd-btn')
        page.click('.pdd-item[data-page="product"]')
        frame = wait_ready(page, r'\/p\d+')
        page.wait_for_function("() => document.querySelector('#pages-dd-label').textContent.includes('منتج')", timeout=30000)
        page.click('.etab[data-tab="home"]')
        page.wait_for_selector('#ps-hook option', state='attached', timeout=20000)
        check(page.locator('#ps-hook option').count() >= 3, f'مواضع صفحة المنتج: {page.locator("#ps-hook option").count()}')
        page.wait_for_function("() => document.querySelectorAll('#ps-product option').length > 1", timeout=60000)
        check(True, f'قائمة المنتجات للتخصيص: {page.locator("#ps-product option").count()}')
        page.click('#ps-add')
        page.wait_for_selector('#library-grid .library-item', timeout=10000)
        page.fill('#library-search', 'store-features')
        page.wait_for_timeout(200)
        page.locator('#library-grid .library-item').first.click()
        hook = page.locator('#ps-hook').input_value()
        page.wait_for_timeout(500)
        check(ed(page, f"(ED.state.hooks['{hook}']?.all || []).length") == 1, f'قسم مضاف لكل المنتجات في {hook}')
        frame.wait_for_function("() => document.body.textContent.includes('شحن سريع')", timeout=30000)
        check(True, 'القسم المضاف ظاهر في صفحة المنتج')

        print('7) الجهاز واللغة والنوافذ')
        page.click('#device-switch [data-device=mobile]')
        page.wait_for_timeout(900)  # انتقال العرض (transition) في CSS المحرر
        # offsetWidth = مقاس التخطيط الحقيقي (الإطار يُصغَّر بصريًا فقط بـ transform للملاءمة)
        w = page.evaluate("() => document.querySelector('#preview-frame').offsetWidth")
        check(340 <= w <= 430, f'عرض الجوال: {w:.0f}px')
        page.click('#device-switch [data-device=desktop]')
        page.click('#btn-compat')
        page.wait_for_selector('#compat-list .compat-row:not(.is-busy)', timeout=60000)
        check(page.locator('#compat-list .compat-row').count() >= 6, 'فحص التوافق: ' + page.locator('#compat-foot').inner_text())
        page.keyboard.press('Escape')
        page.click('#btn-api')
        page.wait_for_function("() => !/جارٍ/.test(document.querySelector('#api-status').textContent)", timeout=30000)
        check(page.locator('input[name=api-mode]:checked').count() == 1, 'نافذة مصدر البيانات: ' + page.locator('#api-status').inner_text())
        page.keyboard.press('Escape')
        page.click('.etab[data-tab="preferences"]')
        # إطار الجوال والتابلت: الإطار خارج العرض — الصفحة 390px في الحالتين.
        # مع إطار الجهاز مخفيًا تصبح المعاينة «بطاقة»: بطانة بسُمك --frame-w حول الصفحة (لا حدّ شعري).
        FW = "() => { const f = document.querySelector('#preview-frame'); return [f.offsetWidth, f.clientWidth]; }"
        page.click('#device-switch [data-device=mobile]'); page.wait_for_timeout(900)
        on = page.evaluate(FW)
        page.click('label.ed-switch[for=device-bezel-toggle]'); page.wait_for_timeout(900)
        off = page.evaluate(FW)
        pad = page.evaluate("() => parseFloat(getComputedStyle(document.querySelector('#preview-frame')).getPropertyValue('--frame-w')) || 0")
        check(on[1] == 390 and off[1] == 390 and off[0] == round(390 + 2 * pad) and on[0] > 390,
              f'إطار الجهاز: ظاهر {on} ← مخفي {off} (الصفحة 390px في الحالتين، بطانة البطاقة {pad:.0f}px)')
        check(page.evaluate("() => localStorage.getItem('ed-device-bezel')") == 'off', 'خيار الإطار يُحفظ في المتصفح')
        page.click('label.ed-switch[for=device-bezel-toggle]')
        page.click('#device-switch [data-device=desktop]')
        page.check('input[name="preview-lang"][value="en"]')
        frame = wait_ready(page, r'\/en\/')
        check(True, 'تبديل اللغة من الإعدادات: ' + frame.url.split('?')[0])
        page.screenshot(path=SHOT)

        real = [e for e in errors if 'favicon' not in e]
        check(not real, f'أخطاء المحرر: {len(real)}', '; '.join(real[:5]))
        b.close()
finally:
    post('/api-editor/import', {'state': ORIGINAL})
    print('   أُعيدت الحالة المحفوظة الأصلية')

print('\nنجاح' if ok else '\nفشل')
sys.exit(0 if ok else 1)
