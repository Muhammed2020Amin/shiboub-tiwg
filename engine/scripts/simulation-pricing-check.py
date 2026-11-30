#!/usr/bin/env python3
"""DISPOSABLE mock-only browser/API check. Creates local accounts/carts/orders and pricing overrides. Never use saved user data."""
import argparse
import json
import os
import time
from urllib.request import urlopen

os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', os.path.expanduser('~/.cache/ms-playwright'))
from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', default='http://localhost:5182')
    parser.add_argument('--other-store-id', required=True)
    parser.add_argument('--disposable-studio', action='store_true')
    args = parser.parse_args()
    if not args.disposable_studio:
        parser.error('--disposable-studio is mandatory')
    base = args.base_url.rstrip('/')
    with urlopen(base + '/api-studio/status', timeout=15) as response:
        initial = json.load(response)
    if initial['mode'] != 'mock':
        parser.error('Refusing live/record; use a throwaway mock Studio')
    a, b = str(initial['store_id']), args.other_store_id
    if not b.isdigit() or a == b:
        parser.error('Choose a different numeric store ID with owned fixtures in this disposable Studio')
    cases, errors = [], []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        context = browser.new_context(viewport={'width': 1440, 'height': 1000})
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)[:300]))
        # The editor UI is real; this check does not need another memory-heavy SSR storefront.
        page.route('**/*', lambda route: route.abort() if route.request.is_navigation_request() and route.request.frame != page.main_frame else route.continue_())

        def api(route, body=None, store=None, headers=None):
            return page.evaluate('''async({route,body,store,headers})=>{
              const r=await fetch(route,{method:body===null?'GET':'POST',headers:{'content-type':'application/json',
                ...(store===false?{}:{'x-studio-store':store}),...headers},body:body===null?undefined:JSON.stringify(body)});
              return {status:r.status,json:await r.json()};
            }''', {'route': route, 'body': body, 'store': a if store is None else store, 'headers': headers or {}})

        def open_editor(store):
            page.goto(base + '/editor/', wait_until='domcontentloaded', timeout=90000)
            page.evaluate("async()=>{window.__QA_CORE__=await import('/editor/js/core.js')}")
            page.wait_for_function("id=>window.__QA_CORE__.ED.storeId===id && !!window.__QA_CORE__.ED.state", arg=store, timeout=60000)
            page.click('[data-tab=states]')
            page.wait_for_selector('#sim-pricing-form', timeout=30000)

        try:
            open_editor(a)
            assert api('/api-studio/sim/commerce', {'overrides': {}}, store=False)['status'] == 428
            assert api('/api-studio/sim/commerce', {'overrides': {}}, store=b)['status'] == 409
            assert api('/api-studio/sim/commerce', {'overrides': {'tax_rate_percent': -1}})['status'] == 400
            assert context.request.post(base + '/api-studio/sim/commerce', data={'overrides': {}}, headers={'origin': 'https://evil.example', 'x-studio-store': a}).status == 403
            cases.append('pricing_write_guards_missing428_stale409_invalid400_cross_origin403')

            # Start without assumptions and discover a real fixture product, never a hard-coded product ID.
            assert api('/api-studio/sim/commerce', {'overrides': {}})['status'] == 200
            products = api('/store/v1/products')['json']['data']
            product = next(row for row in products if row.get('is_require_shipping') and row.get('is_taxable') and row.get('quantity', 0) > 0)
            registered = api('/store/v1/auth/register', {'first_name': 'Pricing', 'last_name': 'QA', 'email': f'pricing{time.time_ns()}@example.test'})
            assert registered['status'] == 200, registered
            cart = api('/store/v1/cart/latest')['json']['data']['cart']['id']
            added = api(f"/store/v1/cart/{cart}/item/{product['id']}/add", {'quantity': 1})
            assert added['status'] == 200, added
            unknown = added['json']['data']['cart']
            assert unknown['pricing']['tax']['status'] == 'unavailable', unknown
            assert unknown['pricing']['shipping']['amount'] is None, unknown
            storefront = context.new_page()
            storefront.on('pageerror', lambda error: errors.append(str(error)[:300]))
            storefront.goto(base + '/ar/cart', wait_until='domcontentloaded', timeout=90000)
            storefront.wait_for_function("()=>window.__STUDIO_ROUTER_LIFECYCLE__?.status==='ready'", timeout=90000)
            assert storefront.locator('#studio-mock-pricing-notice').is_visible()
            storefront.evaluate("()=>window.__STUDIO_ROUTER_LIFECYCLE__.router.navigate({to:'/ar'})")
            storefront.wait_for_function("()=>!document.querySelector('#studio-mock-pricing-notice')", timeout=30000)
            storefront.close()
            cases.append('actual_storefront_cart_notice_visible_and_removed_on_client_navigation')
            checkout_url = base + '/__studio/checkout?_store=' + a
            checkout = context.new_page()
            checkout.on('pageerror', lambda error: errors.append(str(error)[:300]))
            checkout.goto(checkout_url, wait_until='domcontentloaded', timeout=30000)
            assert checkout.locator('input[name=allow_estimate][required]').count() == 1
            assert 'غير متاح — لا يُفترض أنه مجاني' in checkout.content()
            checkout.close()
            form = {'store_id': a, 'lang': 'ar', 'city': 'QA City', 'street': 'QA Street', 'payment': 'cod'}
            rejected = context.request.post(checkout_url, form=form, max_redirects=0)
            assert rejected.status == 422, rejected.text()[:1000]
            cases.append('unknown_tax_shipping_are_explicit_and_estimate_requires_consent')

            # Exercise the actual editor form, including 0/false vs empty semantics and provenance.
            open_editor(a)
            page.fill('#sim-pricing-currency', unknown['currency'])
            page.fill('#sim-pricing-tax_rate_percent', '10')
            page.select_option('#sim-pricing-prices_include_tax', 'true')
            page.select_option('#sim-pricing-shipping_taxable', 'false')
            page.fill('#sim-pricing-shipping_cost', '7')
            page.fill('#sim-pricing-free_shipping_min', '')
            page.click('#sim-pricing-form button[type=submit]')
            page.wait_for_function("async()=>{const d=await fetch('/api-studio/sim').then(r=>r.json());return d.commerce.tax_rate_percent===10 && d.commerce.shipping_cost===7}")
            assert page.input_value('#sim-pricing-tax_rate_percent') == '10'
            cart_view = api(f'/store/v1/cart/{cart}')['json']['data']['cart']
            assert cart_view['pricing']['complete'], cart_view
            assert cart_view['real_shipping_cost'] == 7
            assert cart_view['pricing']['sources']['tax_rate_percent'] == 'local-override'
            mismatch = 'USD' if cart_view['currency'] != 'USD' else 'KWD'
            assert api('/store/v1/cart/latest', headers={'currency': mismatch})['status'] == 409
            cases.append('real_editor_form_persists_explicit_store_scoped_values_and_rejects_currency_mixing')

            posted = context.request.post(checkout_url, form=form, max_redirects=0)
            assert posted.status == 303, posted.text()[:1000]
            order_id = posted.headers['location'].rstrip('/').split('/')[-1]
            original_order = api('/store/v1/orders/' + order_id)['json']['data']
            assert original_order['pricing']['complete']
            assert original_order['currency'] == cart_view['currency']
            assert api('/api-studio/sim/commerce', {'overrides': {'currency': 'KWD', 'tax_rate_percent': 5, 'shipping_cost': 1.234}})['status'] == 200
            assert api('/store/v1/orders/' + order_id)['json']['data'] == original_order
            cases.append('order_snapshot_immutable_after_currency_and_policy_change')

            assert api('/api-studio/mode', {'mode': 'mock', 'store_id': b})['status'] == 200
            open_editor(b)
            assert api('/api-studio/sim/commerce', {'overrides': {'currency': 'JPY', 'tax_rate_percent': 0, 'shipping_cost': 0}}, store=b)['status'] == 200
            assert api('/api-studio/sim', store=b)['json']['commerce']['digits'] == 0
            assert api('/api-studio/sim/commerce', {'overrides': {}}, store=a)['status'] == 409
            assert api('/api-studio/mode', {'mode': 'mock', 'store_id': a}, store=b)['status'] == 200
            open_editor(a)
            assert page.input_value('#sim-pricing-currency') == 'KWD'
            assert page.input_value('#sim-pricing-shipping_cost') == '1.234'
            cases.append('switch_A_B_A_restores_own_overrides_and_currency_precision')

            # No storefront is loaded while testing the live-mode mutation barrier.
            assert api('/api-studio/mode', {'mode': 'live'})['status'] == 200
            assert api('/api-studio/sim/commerce', {'overrides': {}})['status'] == 409
            assert api('/api-studio/mode', {'mode': 'mock'})['status'] == 200
            cases.append('live_mode_rejects_mock_pricing_changes')
            assert not errors, errors
        finally:
            context.request.post(base + '/api-studio/mode', data={'mode': 'mock', 'store_id': a}, headers={'origin': base})
            browser.close()
    print(json.dumps({'cases': cases, 'page_errors': errors, 'mode': 'mock', 'disposable_data_only': True}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
