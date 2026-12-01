#!/usr/bin/env python3
"""DISPOSABLE mock Studio only. Requires a synthetic multi-page product catalog; checks real picker, retry, unsafe links and stale results. Never saves theme state."""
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
    with urlopen(base + '/api-studio/status') as r:
        initial = json.load(r)
    if initial['mode'] != 'mock':
        parser.error('Refusing live/record')
    cases, errors, calls = [], [], []
    mode = {'value': 'normal', 'failed': False}
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1440, 'height': 1000})
        page.on('pageerror', lambda error: errors.append(str(error)[:400]))

        def route_request(route):
            req = route.request
            if req.is_navigation_request() and req.frame != page.main_frame:
                return route.abort()
            if req.headers.get('x-studio-catalog') == '1':
                calls.append({'url': req.url, 'store': req.headers.get('x-studio-store'), 'lang': req.headers.get('lang')})
                if mode['value'] == 'retry' and 'page=2' in req.url and not mode['failed']:
                    mode['failed'] = True
                    return route.fulfill(status=503, content_type='application/json', body='{}')
                if mode['value'] == 'unsafe':
                    return route.fulfill(status=200, content_type='application/json', body=json.dumps({'data': [{'id': 1}], 'cursor': {'next': 'https://evil.example/store/v1/products?page=2'}}))
            return route.continue_()

        page.route('**/*', route_request)
        try:
            page.goto(base + '/editor/', wait_until='domcontentloaded', timeout=90000)
            page.evaluate("async()=>{window.__QA_CORE__=await import('/editor/js/core.js');window.__QA_FIELDS__=await import('/editor/js/fields.js')}")
            page.wait_for_function("()=>window.__QA_CORE__.ED.languages.length>0 && window.__QA_CORE__.ED.state && document.querySelector('#preview-frame').src.includes('_store=')", timeout=90000)
            saved = page.evaluate("async()=>fetch('/api-editor/state').then(r=>r.json()).then(r=>JSON.stringify(r.saved))")

            def open_picker(clear=True):
                page.evaluate("async clear=>{const f=window.__QA_FIELDS__;if(clear)f.clearEntityCache();await f.openPicker([],ids=>window.__QA_PICKED__=ids,{kind:'products'})}", clear)

            open_picker()
            count = page.locator('#pp-grid .pp-card').count()
            assert count > 30, ('Provide a disposable synthetic catalog with 31–100 rows over multiple pages',page.locator('#pp-error').inner_text(),calls)
            assert len(calls) >= 2, calls
            last = page.locator('#pp-grid .pp-card').last
            selected_id = last.get_attribute('data-id')
            last.click()
            page.click('#pp-apply')
            assert page.evaluate('()=>window.__QA_PICKED__') == [selected_id]
            assert all(row['store'] == str(initial['store_id']) for row in calls)
            assert len(set(row['lang'] for row in calls)) == 1
            cases.append('all_recorded_pages_loaded_and_item_beyond_first30_selectable_with_pinned_headers')

            before = len(calls)
            open_picker(clear=False)
            assert len(calls) == before
            page.click('#pp-cancel')
            cases.append('complete_catalog_cache_reused')

            mode['value'] = 'retry'
            open_picker()
            assert page.locator('#pp-apply').is_disabled()
            assert page.locator('#pp-grid .pp-card').count() == 0
            assert '503' in page.locator('#pp-error').inner_text()
            page.get_by_role('button', name='إعادة المحاولة', exact=True).click()
            page.wait_for_function("()=>document.querySelectorAll('#pp-grid .pp-card').length>30", timeout=30000)
            page.click('#pp-cancel')
            cases.append('page2_failure_blocks_partial_selection_and_real_retry_recovers')

            mode['value'] = 'unsafe'
            before = len(calls)
            open_picker()
            assert page.locator('#pp-apply').is_disabled()
            assert page.locator('#pp-grid .pp-card').count() == 0
            assert len(calls) == before + 1
            assert 'الموثوقة' in page.locator('#pp-error').inner_text()
            page.click('#pp-cancel')
            cases.append('malicious_next_URL_rejected_before_any_external_request')

            mode['value'] = 'normal'
            # Invalidate while the real promise is pending; no old result is installed or cached.
            result = page.evaluate('''async()=>{const f=window.__QA_FIELDS__;f.clearEntityCache();const old=f.loadEntities('products');f.clearEntityCache();try{await old;return 'unexpected success'}catch(e){return e.message}}''')
            assert 'سياق' in result
            open_picker()
            assert page.locator('#pp-grid .pp-card').count() == count
            page.click('#pp-cancel')
            cases.append('late_inflight_generation_rejected_and_fresh_load_succeeds')

            # A missing page in mock must not silently replay page one.
            strict = page.evaluate('''async()=>{const c=window.__QA_CORE__,r=await fetch('/store/v1/products?per_page=30&page=999999',{headers:{'x-studio-store':c.ED.storeId,'x-studio-catalog':'1',lang:c.ED.lang,'s-theme-type':'react','s-source':'twilight'}});return r.status}''')
            assert strict == 404, strict
            current_saved = page.evaluate("async()=>fetch('/api-editor/state').then(r=>r.json()).then(r=>JSON.stringify(r.saved))")
            assert current_saved == saved
            cases.append('missing_recorded_page_returns404_and_saved_theme_state_unchanged')
            assert not errors, errors
        finally:
            browser.close()
    print(json.dumps({'cases': cases, 'page_errors': errors, 'catalog_count': count, 'mode': 'mock', 'disposable_data_only': True}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
