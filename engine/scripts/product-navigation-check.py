#!/usr/bin/env python3
"""Credential-free browser regression: editor-selected store -> product card -> local product page."""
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
    parser.add_argument('--product-id', help='Optional product already visible on the home page')
    parser.add_argument('--wait-for-selector', help='Optional late app/snippet content to include in link checks')
    args = parser.parse_args()
    if args.product_id and not args.product_id.isdigit():
        parser.error('product-id must contain digits only')
    base = args.base_url.rstrip('/')
    with urlopen(base + '/api-studio/status', timeout=20) as response:
        config = json.load(response)
    store_id = str(config['store_id'])
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(args=['--no-sandbox'])
        try:
            context = browser.new_context(viewport={'width': 1440, 'height': 1000})
            page = context.new_page()
            page.goto(base + '/editor/', wait_until='domcontentloaded', timeout=90000)
            page.wait_for_function('''id => {
                const win = document.querySelector('#preview-frame')?.contentWindow;
                return win?.salla?.status === 'ready'
                  && String(win.salla.config.get('store.id')) === id
                  && win.__STUDIO_ROUTER_LIFECYCLE__?.status === 'ready';
            }''', arg=store_id, timeout=90000)
            frame = next(frame for frame in page.frames if '_draft=' in frame.url)
            selector = f'a[href*="/p{args.product_id}"]' if args.product_id else 'a[href*="/p"]'
            frame.wait_for_function(r'''id => [...document.querySelectorAll('a[href]')].some(a => {
                const match = /\/p(\d+)(?:[/?#]|$)/.exec(a.getAttribute('href') || '');
                return match && (!id || match[1] === id)
                    && a.getClientRects().length && a.getBoundingClientRect().width > 0;
            })''', arg=args.product_id, timeout=45000)
            if args.wait_for_selector:
                frame.wait_for_selector(args.wait_for_selector, state='attached', timeout=45000)
            # Include banner/offer links and custom card layouts, not only the engine's default card.
            cards = frame.locator('a[href*="/p"]')
            links = cards.evaluate_all('xs=>xs.map(x=>({href:x.getAttribute("href"),resolved:x.href,target:x.target,visible:!!x.getClientRects().length && x.getBoundingClientRect().width>0}))')
            local_origin = frame.evaluate('location.origin')
            products = [link for link in links if re.search(r'/p\d+(?:[/?#]|$)', link['href'] or '')]
            assert products, 'No product card links found'
            external = [link for link in products if urlsplit(link['resolved']).netloc != urlsplit(local_origin).netloc
                        or urlsplit(link['resolved']).scheme != urlsplit(local_origin).scheme]
            assert not external, f'Product links escape Studio: {external[:3]}'
            candidates = [link for link in products if link['visible']
                          and (not args.product_id or re.search(r'/p' + args.product_id + r'(?:[/?#]|$)', link['href']))]
            assert candidates, 'No visible product link'
            candidates.sort(key=lambda link: link['target'] == '_blank')
            target = frame.locator(f'a[href={json.dumps(candidates[0]["href"])}]:visible').first
            href = target.get_attribute('href')
            match = re.search(r'/p(\d+)(?:[/?#]|$)', href or '')
            assert match, href
            product_id = match.group(1)
            failures = []
            page.on('pageerror', lambda error: failures.append(str(error)[:300]))
            if candidates[0]['target'] == '_blank':
                with context.expect_page(timeout=20000) as popup:
                    target.click(timeout=20000)
                destination = popup.value
                destination.on('pageerror', lambda error: failures.append(str(error)[:300]))
            else:
                target.click(timeout=20000)
                destination = frame
            destination.wait_for_url(re.compile(r'/p' + product_id + r'(?:[?#]|$)'), timeout=45000)
            destination.wait_for_function('''id => window.salla?.status === 'ready'
                && String(window.salla.config.get('store.id')) === id
                && window.__STUDIO_ROUTER_LIFECYCLE__?.status === 'ready'
                && !!document.getElementById('studio-runtime-config')
            ''', arg=store_id, timeout=90000)
            destination.wait_for_selector(f'#product-{product_id} h1', state='visible', timeout=45000)
            product_name = destination.locator(f'#product-{product_id} h1').inner_text()
            assert product_name.strip(), 'Product page has no title'
            destination.wait_for_function('name => document.title.includes(name)', arg=product_name.strip(), timeout=20000)
            assert urlsplit(destination.url).netloc == urlsplit(local_origin).netloc, destination.url
            assert page.url.startswith(base + '/editor'), page.url
            assert not failures, failures
            print(json.dumps({'store_id': store_id, 'product_id': product_id,
                              'checked_product_links': len(products), 'external_product_links': len(external),
                              'destination': destination.url, 'title': destination.title(),
                              'studio_runtime': True, 'editor_preserved': True}, ensure_ascii=False, indent=2))
        finally:
            browser.close()


if __name__ == '__main__':
    main()
