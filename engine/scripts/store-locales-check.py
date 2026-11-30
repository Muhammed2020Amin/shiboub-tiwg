#!/usr/bin/env python3
"""DISPOSABLE mock Studio only. Checks store-derived language controls, RTL, translations and query/hash preservation. Creates a draft, never saves it."""
import argparse
import json
import os
from urllib.parse import urlencode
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
        parser.error('--disposable-studio is mandatory; use owned synthetic locale fixtures, not user data')
    base = args.base_url.rstrip('/')
    with urlopen(base + '/api-studio/status') as r:
        initial = json.load(r)
    if initial['mode'] != 'mock':
        parser.error('Refusing live/record')
    a, b = str(initial['store_id']), args.other_store_id
    if not b.isdigit() or a == b:
        parser.error('Choose a second numeric store ID')
    errors, cases = [], []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        context = browser.new_context(viewport={'width': 1440, 'height': 1000})
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)[:400]))
        page.route('**/*', lambda route: route.abort() if route.request.is_navigation_request() and route.request.frame != page.main_frame else route.continue_())

        def api(route, body=None, store=None):
            return page.evaluate('''async({route,body,store})=>{const r=await fetch(route,{method:body===null?'GET':'POST',headers:{'content-type':'application/json','x-studio-store':store,...(route.startsWith('/store/v1/')?{'x-studio-draft':window.__QA_CORE__.ED.draftId}:{})},body:body===null?undefined:JSON.stringify(body)});return {status:r.status,json:await r.json()}}''', {'route': route, 'body': body, 'store': store or a})

        def ready(store):
            page.evaluate("async()=>{window.__QA_CORE__=await import('/editor/js/core.js')}")
            page.wait_for_function("id=>window.__QA_CORE__.ED.storeId===id && window.__QA_CORE__.ED.languages.length>0 && document.querySelector('#preview-frame').src.includes('_store='+id)", arg=store, timeout=90000)

        def switch(store):
            page.click('#btn-api')
            page.wait_for_function("()=>!document.querySelector('#api-status').textContent.includes('جارٍ قراءة الاتصال') && !window.__QA_CORE__.ED.sending")
            page.fill('#api-store-id', store)
            page.check('input[name=api-mode][value=mock]')
            page.click('#btn-api-save')
            page.wait_for_function("id=>window.__QA_CORE__.ED.storeId===id && !document.querySelector('#btn-api-save').disabled", arg=store, timeout=90000)
            page.click('#api-close')
            ready(store)

        try:
            search = '?source=offers&q=a%26b&filter=red&filter=blue&intended_to=%2Fen%2Fcart#reviews'
            page.goto(base + '/editor/?' + urlencode({'path': '/en/products' + search}), wait_until='domcontentloaded', timeout=90000)
            ready(a)
            langs = page.evaluate('()=>window.__QA_CORE__.ED.languages')
            supported = [row for row in langs if row['supported']]
            assert len(supported) >= 2, 'Provide at least two enabled/supported fixture languages for store A'
            expected = 'en' if any(row['code'] == 'en' for row in supported) else supported[0]['code']
            assert page.evaluate('()=>window.__QA_CORE__.ED.lang') == expected
            assert page.evaluate('()=>window.__QA_CORE__.ED.path') == '/' + expected + '/products' + search
            page.click('[data-tab=preferences]')
            controls = page.locator('input[name=preview-lang]').evaluate_all('(els)=>els.map(el=>el.value)')
            assert controls == [row['code'] for row in langs], (controls, langs)
            cases.append('object_shaped_store_languages_not_implicit_ar_en_and_initial_locale_selection')

            target = next(row['code'] for row in supported if row['code'] != expected)
            page.check(f'input[name=preview-lang][value={target}]')
            page.wait_for_function("lang=>window.__QA_CORE__.ED.path.startsWith('/'+lang+'/')", arg=target, timeout=30000)
            path = page.evaluate('()=>window.__QA_CORE__.ED.path')
            assert path == '/' + target + '/products' + search, path
            localized = page.evaluate("()=>window.__QA_CORE__.localPath('/en/search?q=a%26b&filter=x&filter=y#top')")
            assert localized == '/' + target + '/search?q=a%26b&filter=x&filter=y#top'
            cases.append('language_switch_and_localPath_preserve_search_duplicates_intended_to_and_hash')

            page.evaluate('''async({lang,other})=>{const c=window.__QA_CORE__;c.commit(s=>{s.menus.header[lang]=[{id:'lang-one',title:'Locale one',url:'/'+lang}];s.menus.header[other]=[{id:'lang-two',title:'Locale two',url:'/'+other}]});await c.flush()}''', {'lang': target, 'other': expected})
            assert api('/store/v1/menus/header?lang=' + target)['json']['data'][0]['title'] == 'Locale one'
            assert api('/store/v1/menus/header?lang=' + expected)['json']['data'][0]['title'] == 'Locale two'
            cases.append('third_language_menu_overlays_are_separate_and_draft_only')

            # One real storefront at a time, independent of the aborted editor iframe.
            for row in supported:
                storefront = context.new_page()
                storefront.on('pageerror', lambda error: errors.append(str(error)[:400]))
                storefront.goto(base + '/' + row['code'], wait_until='domcontentloaded', timeout=90000)
                storefront.wait_for_function("()=>window.__STUDIO_ROUTER_LIFECYCLE__?.status==='ready'", timeout=90000)
                direction = storefront.locator('html').get_attribute('dir')
                assert direction == row['dir'], (row, direction)
                storefront.close()
            cases.append('actual_official_storefront_hydrates_in_each_locale_with_correct_direction')

            switch(b)
            other_langs = page.evaluate('()=>window.__QA_CORE__.ED.languages')
            assert [row['code'] for row in other_langs] != [row['code'] for row in langs], 'Use different language settings for store B'
            assert page.locator('input[name=preview-lang]').evaluate_all('(els)=>els.map(el=>el.value)') == [row['code'] for row in other_langs]
            switch(a)
            assert page.locator('input[name=preview-lang]').evaluate_all('(els)=>els.map(el=>el.value)') == [row['code'] for row in langs]
            assert api('/api-editor/store-info?lang=' + target)['json']['store_id'] == a
            assert not errors, errors
            cases.append('A_B_A_switch_reloads_own_languages_without_cross_store_reuse')
        finally:
            context.request.post(base + '/api-studio/mode', data={'mode': 'mock', 'store_id': a}, headers={'origin': base})
            browser.close()
    print(json.dumps({'cases': cases, 'page_errors': errors, 'mode': 'mock', 'disposable_data_only': True}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
