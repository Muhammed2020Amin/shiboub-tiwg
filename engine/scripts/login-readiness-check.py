#!/usr/bin/env python3
"""Live, credential-free login smoke test; default identity is the editor's saved store.
Requires Python Playwright + Chromium and a running Studio in live mode.
--store-id temporarily selects through the editor UI, then restores saved config.
--google only starts OAuth; never enters credentials or completes authentication.
"""
import argparse
import json
import os
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen

os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', os.path.expanduser('~/.cache/ms-playwright'))
from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', default='http://localhost:5180')
    parser.add_argument('--store-id', help='Optional temporary selection through editor UI')
    parser.add_argument('--google', action='store_true', help='Start Google OAuth without signing in')
    args = parser.parse_args()
    base = args.base_url.rstrip('/')
    with urlopen(base + '/api-studio/status', timeout=20) as response:
        original = json.load(response)
    if original['mode'] != 'live':
        parser.error('Run Studio in live mode; this check must not confuse mock login with real login.')
    selected = str(args.store_id or original['store_id'])
    if not selected.isdigit():
        parser.error('store-id must contain digits only')
    changed = False
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(args=['--no-sandbox'])
            try:
                context = browser.new_context(viewport={'width': 1440, 'height': 1000})
                editor = context.new_page()
                editor.goto(base + '/editor/', wait_until='domcontentloaded', timeout=90000)
                editor.wait_for_function('()=>document.querySelector("#preview-frame")?.src.includes("_draft=")', timeout=60000)
                if selected != str(original['store_id']):
                    # Restore even when save succeeds but its acknowledgement times out.
                    changed = True
                    editor.locator('#btn-api').click()
                    editor.locator('#api-store-id').fill(selected)
                    editor.locator('input[name="api-mode"][value="live"]').check()
                    editor.locator('#btn-api-save').click()
                editor.wait_for_function('''async id => {
                    const config = await (await fetch('/api-studio/status')).json();
                    return String(config.store_id) === id;
                }''', arg=selected, timeout=30000)
                editor.wait_for_function('''id => {
                    const frame = document.querySelector('#preview-frame');
                    return frame?.contentWindow?.salla?.status === 'ready'
                      && String(frame.contentWindow.salla.config.get('store.id')) === id;
                }''', arg=selected, timeout=90000)
                # Keep editor + iframe open to exercise the original concurrent-page scenario.
                page = context.new_page()
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)[:300]))
                page.goto(base + '/ar', wait_until='domcontentloaded', timeout=90000)
                page.wait_for_function('''id => window.salla?.status === 'ready'
                    && String(window.salla.config.get('store.id')) === id
                    && window.__STUDIO_ROUTER_LIFECYCLE__?.status === 'ready'
                ''', arg=selected, timeout=90000)
                # SDK readiness precedes lazy GlobalModals; absence at that instant is not failure.
                page.wait_for_selector('salla-login-modal', state='attached', timeout=30000)
                page.evaluate('''async () => {
                    await document.querySelector('salla-login-modal').componentOnReady();
                    salla.event.emit('login::open', {withoutReload: true});
                }''')
                frame_element = page.wait_for_selector('iframe[src*="accounts.salla.com"]', state='attached', timeout=30000)
                login = frame_element.content_frame()
                if login is None:
                    raise AssertionError('Accounts iframe did not attach')
                login.get_by_text('تسجيل الدخول', exact=True).first.wait_for(timeout=45000)
                result = {'store_id': selected, 'sdk': 'ready', 'router': 'ready',
                          'login': 'real accounts iframe rendered', 'editor_open': not editor.is_closed(),
                          'credentials_entered': False, 'authentication_completed': False}
                if args.google:
                    google = login.get_by_role('button', name='Login with Google', exact=True)
                    with context.expect_page(timeout=20000) as popup:
                        google.click(timeout=20000)
                    google_page = popup.value
                    google_page.wait_for_url('https://accounts.google.com/**', timeout=45000)
                    url = urlsplit(google_page.url)
                    callback = parse_qs(url.query).get('redirect_uri', [])
                    assert callback == ['https://accounts.salla.com/auth/social-callback/google'], callback
                    # Do not log the OAuth URL/state or any account data.
                    result['google'] = {'host': url.hostname, 'callback': callback[0]}
                    google_page.close()
                result['page_errors'] = errors
                assert not errors, errors
                print(json.dumps(result, ensure_ascii=False, indent=2))
            finally:
                browser.close()
    finally:
        if changed:
            data = json.dumps({'mode': original['mode'], 'store_id': str(original['store_id'])}).encode()
            request = Request(base + '/api-studio/mode', data=data,
                              headers={'Content-Type': 'application/json', 'Origin': base})
            with urlopen(request, timeout=30) as response:
                assert response.status == 200
            print('Restored original Studio store selection.')


if __name__ == '__main__':
    main()
