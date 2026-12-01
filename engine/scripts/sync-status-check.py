#!/usr/bin/env python3
"""DISPOSABLE mock Studio only: actual editor presentation with intercepted synthetic sync statuses/SSE. Never starts a real sync or writes merchant data."""
import argparse
import json
import os
from urllib.request import urlopen

os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', os.path.expanduser('~/.cache/ms-playwright'))
from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', default='http://localhost:5182')
    parser.add_argument('--disposable-studio', action='store_true')
    args = parser.parse_args()
    if not args.disposable_studio:
        parser.error('--disposable-studio is mandatory')
    base = args.base_url.rstrip('/')
    with urlopen(base + '/api-studio/status') as response:
        initial = json.load(response)
    if initial['mode'] != 'mock':
        parser.error('Refusing live/record')
    store = str(initial['store_id'])
    fixture = {'state': 'running', 'phase': 'preparing', 'store_id': store, 'total': 0, 'done': 0, 'saved': 0}
    errors, writes, cases = [], [], []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1440, 'height': 1000})
        page.add_init_script("window.EventSource=class extends EventTarget {constructor(){super();window.__QA_ES__=this}close(){}}")
        page.on('pageerror', lambda error: errors.append(str(error)[:400]))

        def guard(route):
            req = route.request
            if req.is_navigation_request() and req.frame != page.main_frame:
                return route.abort()
            if req.method not in ['GET', 'HEAD', 'OPTIONS'] and ('/store/v1/' in req.url or '/api-studio/sync' in req.url):
                writes.append(req.url)
                return route.abort()
            if req.url.split('?')[0] == base + '/api-studio/status':
                return route.fulfill(status=200, content_type='application/json', body=json.dumps({**initial, 'sync': fixture}))
            if req.url.split('?')[0] == base + '/api-studio/sync':
                return route.fulfill(status=200, content_type='application/json', body=json.dumps({'sync': fixture, 'backups': [], 'upstream': initial.get('upstream', {})}))
            return route.continue_()

        page.route('**/*', guard)
        try:
            page.goto(base + '/editor/', wait_until='domcontentloaded', timeout=90000)
            page.evaluate("async()=>{window.__QA_CORE__=await import('/editor/js/core.js');window.__QA_CHROME__=await import('/editor/js/chrome.js')}")
            page.wait_for_function("()=>window.__QA_CORE__.ED.languages.length>0 && window.__QA_ES__", timeout=90000)
            saved = page.evaluate("async()=>fetch('/api-editor/state').then(r=>r.json()).then(r=>JSON.stringify(r.saved))")
            page.click('#btn-api')
            page.wait_for_function("()=>!document.querySelector('#api-status').textContent.includes('جارٍ قراءة الاتصال')")
            assert page.locator('#btn-api-sync').is_disabled()
            assert 'جارٍ التحقق' in page.locator('#api-sync').inner_text()
            cases.append('preparation_phase_visible_and_sync_button_disabled')

            fixture.update(state='partial', phase='finished', total=10, done=10, saved=12, succeeded=7, expected=2, failed_routes=1,
                           reason='نتيجة جزئية للاختبار', errors=[{'route': '<img src=x onerror=alert(1)>', 'status': 403}],
                           results=[{'route':'product:fr','path':'/fr/old/p1','final_path':'/fr/new/p1','status':200,'outcome':'success','redirects':[{'status':301,'from':'/fr/old/p1','to':'/fr/new/p1'}]}],
                           warnings=[{'code': 'NO_RESPONSES_SAVED', 'message': 'قيد تغطية تجريبي'}], unavailable=[{'type': 'thankyou'}])
            page.evaluate('()=>window.__QA_CHROME__.refreshStatus()')
            text = page.locator('#api-sync').inner_text()
            assert 'اكتملت جزئيًا' in text
            assert 'نجاح 7' in text and 'حالات متوقعة 2' in text and 'صفحات فاشلة 1' in text
            assert page.locator('#api-sync details').count() == 3
            assert 'نتائج الصفحات والتحويلات' in text
            assert page.locator('#api-sync img').count() == 0
            assert not page.locator('#btn-api-sync').is_disabled()
            cases.append('partial_summary_counts_errors_warnings_and_escaped_details')

            fixture.update(state='done', errors=[], warnings=[], reason=None, failed_routes=0)
            page.evaluate('()=>window.__QA_CHROME__.refreshStatus()')
            assert 'اكتملت جزئيًا' not in page.locator('#api-sync').inner_text()
            assert 'اكتملت' in page.locator('#api-sync').inner_text()
            fixture.update(state='failed', succeeded=0, saved=0, reason='فشل التحويلات', failed_routes=10)
            page.evaluate('()=>window.__QA_CHROME__.refreshStatus()')
            assert 'فشلت' in page.locator('#api-sync').inner_text()
            assert 'فشل التحويلات' in page.locator('#api-sync [role=alert]').inner_text()
            cases.append('done_and_failed_are_not_conflated_with_partial')

            fixture.update(store_id='999999999', state='partial')
            page.evaluate('()=>window.__QA_CHROME__.refreshStatus()')
            assert 'وليست المتجر المحدد' in page.locator('#api-sync').inner_text()
            cases.append('last_sync_from_another_store_is_explicitly_labeled')

            fixture.update(store_id=store, state='running', phase='crawling')
            page.evaluate('()=>window.__QA_CHROME__.refreshStatus()')
            before = page.evaluate('()=>JSON.stringify(window.__QA_CORE__.ED.status.sync)')
            page.evaluate("()=>window.__QA_ES__.dispatchEvent(new MessageEvent('sync-progress',{data:JSON.stringify({store_id:'999999999',state:'done',saved:999})}))")
            assert page.evaluate('()=>JSON.stringify(window.__QA_CORE__.ED.status.sync)') == before
            cases.append('foreign_store_SSE_cannot_replace_current_store_progress')

            fixture.update(state='partial', phase='finished', saved=12, reason='نتيجة جزئية')
            page.evaluate("data=>window.__QA_ES__.dispatchEvent(new MessageEvent('sync-progress',{data:JSON.stringify(data)}))", fixture)
            page.wait_for_function("()=>window.__QA_CORE__.ED.status.sync.state==='partial'")
            assert 'جزئيًا' in page.locator('#toast').inner_text()
            current = page.evaluate("async()=>fetch('/api-editor/state').then(r=>r.json()).then(r=>JSON.stringify(r.saved))")
            assert current == saved
            assert not writes, writes
            assert not errors, errors
            cases.append('partial_SSE_notification_and_saved_state_preserved_without_real_sync')
        finally:
            browser.close()
    print(json.dumps({'cases': cases, 'page_errors': errors, 'real_sync_or_customer_writes': writes, 'synthetic_statuses_only': True}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
