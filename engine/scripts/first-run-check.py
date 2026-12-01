#!/usr/bin/env python3
"""Disposable unconfigured Studio only. Completes setup in mock mode, never syncs or writes customers."""
import argparse
import json
import os
from urllib.request import urlopen
from playwright.sync_api import sync_playwright

os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', os.path.expanduser('~/.cache/ms-playwright'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', default='http://localhost:5182')
    parser.add_argument('--store-id', required=True, help='ID for synthetic fixtures already installed in the disposable Studio')
    parser.add_argument('--disposable-studio', action='store_true')
    args = parser.parse_args()
    if not args.disposable_studio:
        parser.error('--disposable-studio is mandatory; this test intentionally saves the disposable configuration')
    base = args.base_url.rstrip('/')
    with urlopen(base + '/api-studio/status') as response:
        before = json.load(response)
    if before.get('store_id') or not before.get('configuration_required'):
        parser.error('Refusing already configured Studio')
    cases, errors, blocked, mode_writes, preselection_store_requests = [], [], [], [], []
    state = {'selected': False, 'fail_next': True}
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        context = browser.new_context(viewport={'width': 1280, 'height': 900})
        page = context.new_page()
        stale = context.new_page()
        for tab in [page, stale]:
            tab.on('pageerror', lambda error: errors.append(str(error)))

        def guard(route):
            req = route.request
            if req.is_navigation_request() and req.frame.parent_frame is not None:
                return route.abort()
            if '/store/v1/' in req.url and not state['selected']:
                preselection_store_requests.append(req.url)
            if '/api-studio/mode' in req.url and req.method == 'POST':
                body = req.post_data_json
                assert body['mode'] == 'mock' and body['store_id'] == args.store_id and body['initial_setup'] is True
                mode_writes.append(body)
                if state['fail_next']:
                    state['fail_next'] = False
                    return route.fulfill(status=503, content_type='application/json', body='{"error":"synthetic retry check"}')
                state['selected'] = True
                return route.continue_()
            if req.method not in ['GET', 'HEAD', 'OPTIONS'] and ('/store/v1/' in req.url or '/api-studio/sync' in req.url):
                blocked.append(req.url)
                return route.abort()
            return route.continue_()

        context.route('**/*', guard)
        try:
            page.goto(base + '/ar', wait_until='networkidle')
            stale.goto(base + '/editor', wait_until='networkidle')
            assert page.url.endswith('/editor')
            assert page.locator('#setup-store').input_value() == ''
            assert page.locator('#setup-mode').input_value() == 'mock'
            assert not preselection_store_requests
            cases.append('fresh_boot_redirects_to_blank_store_form_without_store_API_or_demo_selection')
            page.fill('#setup-store', '0')
            page.click('#setup-submit')
            assert 'موجبًا' in page.locator('#setup-error').inner_text()
            assert not mode_writes
            cases.append('invalid_zero_ID_rejected_without_configuration_write')
            page.fill('#setup-store', args.store_id)
            page.click('#setup-submit')
            page.wait_for_function("()=>document.querySelector('#setup-error').textContent.includes('synthetic retry check')")
            assert not page.locator('#setup-submit').is_disabled()
            cases.append('save_error_is_visible_and_retry_stays_available')
            page.click('#setup-submit')
            page.wait_for_selector('#btn-api', timeout=90000)
            page.evaluate("async()=>{window.__QA__=await import('/editor/js/core.js')}")
            page.wait_for_function('id=>window.__QA__.ED.storeId===id && window.__QA__.ED.languages.length>0', arg=args.store_id, timeout=90000)
            status = page.evaluate("async()=>fetch('/api-studio/status').then(r=>r.json())")
            assert status['store_id'] == args.store_id and status['mode'] == 'mock' and not status['configuration_required']
            cases.append('successful_mock_setup_starts_editor_with_the_selected_store')
            assert stale.locator('#setup-form').count() == 1
            stale.fill('#setup-store', '999999999')
            stale.click('#setup-submit')
            stale.wait_for_selector('#btn-api', timeout=90000)
            assert len(mode_writes) == 2  # The second tab reads selection and reloads; never overwrites it.
            assert stale.evaluate("async()=>fetch('/api-studio/status').then(r=>r.json()).then(r=>r.store_id)") == args.store_id
            cases.append('stale_setup_tab_adopts_existing_selection_without_overwriting_it')
            saved = page.evaluate("async()=>fetch('/api-editor/state').then(r=>r.json()).then(r=>JSON.stringify(r.saved))")
            page.reload(wait_until='domcontentloaded')
            page.wait_for_selector('#btn-api', timeout=90000)
            page.evaluate("async()=>{window.__QA__=await import('/editor/js/core.js')}")
            page.wait_for_function('id=>window.__QA__.ED.storeId===id', arg=args.store_id, timeout=90000)
            assert page.locator('#setup-form').count() == 0
            assert page.evaluate("async()=>fetch('/api-editor/state').then(r=>r.json()).then(r=>JSON.stringify(r.saved))") == saved
            assert not errors, errors
            assert not blocked, blocked
            cases.append('reload_skips_setup_and_preserves_saved_theme_state')
        finally:
            browser.close()
    print(json.dumps({'cases': cases, 'page_errors': errors, 'customer_or_sync_writes': blocked, 'mock_only': True,
                      'configuration_posts': len(mode_writes), 'store_requests_before_selection': preselection_store_requests,
                      'storefront_iframe_skipped': True}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
