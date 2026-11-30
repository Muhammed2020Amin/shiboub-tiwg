#!/usr/bin/env python3
"""Read-only browser regression for editor-selected preview samples (no config/save/sync/customer writes)."""
import argparse
import json
import os
import re
from urllib.parse import urlsplit
from urllib.request import urlopen

os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', os.path.expanduser('~/.cache/ms-playwright'))
from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', default='http://localhost:5180')
    args = parser.parse_args()
    base = args.base_url.rstrip('/')
    with urlopen(base + '/api-editor/pages?lang=ar', timeout=45) as response:
        plan = json.load(response)
    types = {p['key']: p for g in plan['groups'] for p in g['pages']}
    results, errors = [], []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(args=['--no-sandbox'])
        try:
            page = browser.new_page(viewport={'width': 1440, 'height': 1000})
            page.on('pageerror', lambda error: errors.append(str(error)[:300]))
            page.goto(base + '/editor/', wait_until='domcontentloaded', timeout=90000)
            page.wait_for_function('''id => {
              const w = document.querySelector('#preview-frame')?.contentWindow;
              return w?.salla?.status === 'ready' && String(w.salla.config.get('store.id')) === id
                && w.__STUDIO_ROUTER_LIFECYCLE__?.status === 'ready';
            }''', arg=str(plan['store_id']), timeout=90000)
            for key in ['product', 'category', 'brand', 'article', 'author', 'page']:
                expected = types[key]
                page.click('#pages-dd-btn')
                button = page.locator(f'#pages-dd-menu [data-page="{key}"]')
                button.wait_for(state='visible')
                if expected['disabled']:
                    assert button.get_attribute('aria-disabled') == 'true'
                    assert button.get_attribute('title')
                    before = page.locator('#preview-frame').get_attribute('src')
                    button.click(force=True)
                    assert page.locator('#preview-frame').get_attribute('src') == before
                    results.append({'type': key, 'skipped': expected['reason']})
                    continue
                button.click()
                sample_id = expected['sample']['id']
                suffix = expected['path'].split('/')[-1]
                page.wait_for_function('''({id, suffix, key}) => {
                  const frame = document.querySelector('#preview-frame'), w = frame?.contentWindow;
                  return w?.location.pathname.endsWith('/' + suffix)
                    && w.salla?.status === 'ready' && String(w.salla.config.get('store.id')) === id
                    && w.__STUDIO_ROUTER_LIFECYCLE__?.status === 'ready'
                    && document.querySelector('#status-page')?.textContent === key
                    && document.querySelector('#frame-loading')?.hidden;
                }''', arg={'id': str(plan['store_id']), 'suffix': suffix, 'key': key}, timeout=90000)
                frame = next(f for f in page.frames if '_draft=' in f.url)
                if key == 'product':
                    frame.wait_for_selector(f'#product-{sample_id} h1', state='visible', timeout=30000)
                assert urlsplit(frame.url).netloc == urlsplit(base).netloc
                text = frame.locator('body').inner_text()
                assert not re.search(r'Page Not Found|404 Not Found', text, re.I), text[:300]
                assert frame.title().strip()
                results.append({'type': key, 'id': sample_id, 'url': frame.url, 'title': frame.title()})
                if key == 'article' and expected['sample'].get('name'):
                    assert expected['sample']['name'] in text, 'Article sample content did not render'
                if key == 'category':
                    # Public categories can have an encoded id plus a numeric id_; preview must use id_.
                    page.wait_for_function(r'''() => {
                      const s = document.querySelector('#ps-product');
                      return s && [...s.options].every(o => /^\d+$/.test(o.value)) && !s.textContent.includes('جارٍ');
                    }''', timeout=30000)
                    options = page.locator('#ps-product option').evaluate_all('xs => xs.map(x => x.value)')
                    alternative = next((value for value in options if value != sample_id), None)
                    if alternative:
                        page.select_option('#ps-product', alternative)
                        page.wait_for_function('''id => {
                          const w = document.querySelector('#preview-frame')?.contentWindow;
                          return w?.location.pathname.endsWith('/c' + id)
                            && w.__STUDIO_ROUTER_LIFECYCLE__?.status === 'ready'
                            && document.querySelector('#frame-loading')?.hidden;
                        }''', arg=alternative, timeout=90000)
                        results.append({'type': 'category-picker', 'id': alternative, 'numeric_id': True})

            page.click('#pages-dd-btn')
            thankyou = page.locator('#pages-dd-menu [data-page="thankyou"]')
            assert thankyou.get_attribute('aria-disabled') == 'true'
            before = page.locator('#preview-frame').get_attribute('src')
            thankyou.click(force=True)
            assert page.locator('#preview-frame').get_attribute('src') == before
            assert not errors, errors
            print(json.dumps({'store_id': plan['store_id'], 'pages': results, 'thankyou_guarded': True,
                              'page_errors': errors, 'config_changed': False, 'customer_writes': False}, ensure_ascii=False, indent=2))
        finally:
            browser.close()


if __name__ == '__main__':
    main()
