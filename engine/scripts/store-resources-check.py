#!/usr/bin/env python3
"""Browser regression for a DISPOSABLE mock Studio only. Creates uploads/accounts/carts/orders, resets only its selected test store. Never run against user data."""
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
        parser.error('--disposable-studio is mandatory: use a throwaway copy, not your saved data')
    base = args.base_url.rstrip('/')
    with urlopen(base + '/api-studio/status', timeout=15) as r:
        initial = json.load(r)
    if initial['mode'] != 'mock':
        parser.error('Only mock mode is allowed; do not use live or record')
    a, b = str(initial['store_id']), args.other_store_id
    if not b.isdigit() or a == b:
        parser.error('Choose a different numeric store ID with fixtures in this throwaway Studio')
    cases, errors = [], []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        try:
            context = browser.new_context(viewport={'width': 1440, 'height': 1000})
            page = context.new_page()
            page.on('pageerror', lambda e: errors.append(str(e)[:300]))
            page.goto(base + '/editor/', wait_until='domcontentloaded', timeout=90000)

            def ready(store):
                page.evaluate("async()=>{window.__QA_CORE__=await import('/editor/js/core.js');}")
                page.wait_for_function('''id=>{const {ED}=window.__QA_CORE__,w=document.querySelector('#preview-frame')?.contentWindow;
                  return ED.storeId===id && w?.salla?.status==='ready' && String(w.salla.config.get('store.id'))===id
                    && w.__STUDIO_ROUTER_LIFECYCLE__?.status==='ready';}''', arg=store, timeout=90000)

            def api(route, body=None, store=None):
                return page.evaluate('''async({route,body,store})=>{const s=await fetch('/api-studio/status').then(r=>r.json());
                  if(s.mode!=='mock')throw new Error('Refusing non-mock operation');
                  const r=await fetch(route,{method:body===null?'GET':'POST',headers:{'content-type':'application/json','x-studio-store':store||s.store_id},body:body===null?undefined:JSON.stringify(body)});
                  return {status:r.status,json:await r.json()};}''', {'route': route, 'body': body, 'store': store})

            def switch(store):
                page.wait_for_function("()=>!window.__QA_CORE__.ED.sending")
                page.click('#btn-api')
                page.wait_for_function("()=>!document.querySelector('#api-status').textContent.includes('جارٍ قراءة الاتصال')")
                page.locator('#api-store-id').fill(store)
                page.locator('input[name=api-mode][value=mock]').check()
                page.click('#btn-api-save')
                page.wait_for_function("id=>window.__QA_CORE__.ED.storeId===id && !document.querySelector('#btn-api-save').disabled", arg=store, timeout=60000)
                page.click('#api-close')
                ready(store)

            def upload(label):
                return page.evaluate('''async label=>{const {uploadImage}=await import('/editor/js/fields.js');
                  return uploadImage(new File([`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><title>${label}</title><rect width="10" height="10" fill="red"/></svg>`],label+'.svg',{type:'image/svg+xml'}));}''', label)

            def gallery():
                page.evaluate("async()=>{const {openGallery}=await import('/editor/js/fields.js');openGallery(()=>{});}")
                page.wait_for_function("()=>window.__QA_CORE__.ED.gallery!==null", timeout=30000)
                urls = page.evaluate("()=>window.__QA_CORE__.ED.gallery.map(i=>i.url)")
                page.click('#gallery-close')
                return urls

            def new_account(label):
                out = api('/store/v1/auth/register', {'first_name': label, 'last_name': 'QA', 'email': f'{label.lower()}{time.time_ns()}@example.test', 'phone': '5'+str(time.time_ns())[-8:], 'country_code': 'SA'})
                assert out['status'] == 200, out
                return out['json']['data']['token']

            ready(a)
            uploaded_a = upload('store-a')['url']
            token_a = new_account('StoreA')
            cart_a = api('/store/v1/cart/latest')['json']['data']['cart']['id']
            plan = api('/api-editor/pages?lang=ar')['json']
            product_id = next(x['sample']['id'] for g in plan['groups'] for x in g['pages'] if x['key'] == 'product')
            added = api(f'/store/v1/cart/{cart_a}/item/{product_id}/add', {'quantity': 1})
            assert added['status'] == 200, added
            name_a = added['json']['data']['cart']['items'][0]['product_name']
            assert api(f'/store/v1/products/favorites/{product_id}', {})['status'] == 200
            assert uploaded_a in gallery()
            switch(b)
            assert uploaded_a not in gallery()
            assert api('/store/v1/auth/user')['status'] == 401
            uploaded_b = upload('store-b')['url']
            token_b = new_account('StoreB')
            cart_b = api('/store/v1/cart/latest')['json']['data']['cart']['id']
            added_b = api(f'/store/v1/cart/{cart_b}/item/{product_id}/add', {'quantity': 1})
            assert added_b['status'] == 200, added_b
            name_b = added_b['json']['data']['cart']['items'][0]['product_name']
            assert name_a != name_b, 'Disposable fixtures must distinguish A/B products even when IDs are the same'
            assert api('/store/v1/products/favorites')['json']['data'] == []
            assert api(f'/store/v1/cart/{cart_a}')['status'] == 404
            assert api('/api-studio/sim/reset', {}, a)['status'] == 409
            switch(a)
            assert api('/store/v1/auth/user')['json']['data']['first_name'] == 'StoreA'
            assert api('/store/v1/cart/latest')['json']['data']['cart']['id'] == cart_a
            assert len(api('/store/v1/products/favorites')['json']['data']) == 1
            urls_a = gallery()
            assert uploaded_a in urls_a and uploaded_b not in urls_a
            # A mock SSR reload must restore the SDK's shared token cookie from store A's private cookie.
            frame = page.locator('#preview-frame').content_frame
            frame_token = frame.locator('body').evaluate("()=>decodeURIComponent(document.cookie.split('; ').find(v=>v.startsWith('token='))?.slice(6)||'')")
            assert frame_token == token_a, 'SDK token did not return to selected store A'
            response = context.request.post(base + '/__studio/checkout?_store=' + a, form={'store_id': a, 'lang': 'ar', 'city': 'QA City', 'street': 'QA Street', 'payment': 'cod', 'allow_estimate': '1'}, max_redirects=0)
            assert response.status == 303, (response.status, response.text()[:300])
            assert len(api('/store/v1/orders')['json']['data']) == 1
            switch(b)
            assert api('/store/v1/orders')['json']['data'] == []
            assert api('/store/v1/auth/user')['json']['data']['first_name'] == 'StoreB'
            assert api('/api-studio/sim/reset', {})['status'] == 200
            switch(a)
            assert api('/store/v1/auth/user')['json']['data']['first_name'] == 'StoreA'
            assert len(api('/store/v1/orders')['json']['data']) == 1
            cases = ['gallery_and_uploads_isolated', 'same_ID_product_cache_isolated', 'guest_and_account_cookies_restored',
                     'wishlist_cart_and_orders_isolated', 'stale_tab_reset_blocked', 'SDK_token_restored_after_mock_SSR', 'reset_B_does_not_touch_A']
            assert not errors, errors
        except Exception:
            print('DIAGNOSTIC',page.evaluate("()=>({store:window.__QA_CORE__?.ED.storeId, error:window.__QA_CORE__?.ED.error,status:document.querySelector('#api-status')?.textContent,field:document.querySelector('#api-store-id')?.value,frame:document.querySelector('#preview-frame')?.src})"), 'page_errors',errors,flush=True)
            raise
        finally:
            browser.close()
    print(json.dumps({'cases': cases, 'page_errors': errors, 'mode': 'mock', 'disposable_data_only': True}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
