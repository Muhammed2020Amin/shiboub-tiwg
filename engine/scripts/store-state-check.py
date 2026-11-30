#!/usr/bin/env python3
"""Opt-in local config/draft test: A -> B -> A, stale tab, reload recovery. No saved-state or Salla customer writes."""
import argparse
import json
import os
from urllib.request import Request, urlopen

os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', os.path.expanduser('~/.cache/ms-playwright'))
from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', default='http://localhost:5180')
    parser.add_argument('--other-store-id', required=True)
    parser.add_argument('--allow-config-switch', action='store_true', help='Explicit permission to temporarily switch local config; restored in finally')
    args = parser.parse_args()
    if not args.allow_config_switch:
        parser.error('--allow-config-switch is required; this test temporarily changes local config and drafts')
    if not args.other_store_id.isdigit():
        parser.error('other-store-id must be numeric')
    base = args.base_url.rstrip('/')

    def call(route, body=None, store=None):
        headers = {'content-type': 'application/json', 'origin': base}
        if store:
            headers['x-studio-store'] = store
        request = Request(base + route, data=json.dumps(body).encode() if body is not None else None,
                          headers=headers, method='POST' if body is not None else 'GET')
        with urlopen(request, timeout=30) as response:
            return json.load(response)

    selected = call('/api-studio/status')
    store_a, store_b = str(selected['store_id']), args.other_store_id
    if store_a == store_b:
        parser.error('Choose a second store different from the currently selected one')
    originals = {store_a: call('/api-editor/state')['saved']}
    drafts, cases, errors = {}, [], []
    browser = None
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(args=['--no-sandbox'])
            try:
                context = browser.new_context(viewport={'width': 1440, 'height': 1000})
                page = context.new_page()
                page.on('pageerror', lambda error: errors.append(str(error)[:300]))
                page.goto(base + '/editor/', wait_until='domcontentloaded', timeout=90000)

                def ready(target, store):
                    target.evaluate("async()=>{window.__QA_CORE__=await import('/editor/js/core.js');}")
                    target.wait_for_function('''id => {
                      const {ED}=window.__QA_CORE__;
                      const w=document.querySelector('#preview-frame')?.contentWindow;
                      return ED.storeId===id && w?.salla?.status==='ready'
                        && String(w.salla.config.get('store.id'))===id
                        && w.__STUDIO_ROUTER_LIFECYCLE__?.status==='ready';
                    }''', arg=store, timeout=90000)

                def ed(target, expression):
                    return target.evaluate('''async expr => { const m=await import('/editor/js/core.js'); return eval(expr); }''', expression)

                def switch(store):
                    page.bring_to_front()
                    page.click('#btn-api')
                    page.wait_for_function("()=>!document.querySelector('#api-status').textContent.includes('جارٍ قراءة الاتصال')")
                    page.locator('#api-store-id').fill(store)
                    page.locator(f'input[name=api-mode][value="{selected["mode"]}"]').check()
                    page.click('#btn-api-save')
                    page.wait_for_function('''id => { const {ED}=window.__QA_CORE__;
                      return ED.storeId===id && ED.status?.store_id===id && !document.querySelector('#btn-api-save').disabled;
                    }''', arg=store, timeout=60000)
                    page.click('#api-close')
                    ready(page, store)
                    drafts[store] = ed(page, 'm.ED.draftId')

                def color(value):
                    page.bring_to_front()
                    page.evaluate('''async value => {const m=await import('/editor/js/core.js');
                      m.commit(s=>{s.color.primary=value;}); await m.flush();}''', value)
                    page.wait_for_function('''value => {
                      const w=document.querySelector('#preview-frame')?.contentWindow;
                      return w && w.getComputedStyle(w.document.documentElement).getPropertyValue('--color-primary').trim()===value;
                    }''', arg=value, timeout=45000)

                ready(page, store_a)
                drafts[store_a] = ed(page, 'm.ED.draftId')
                other_tab = context.new_page()
                # Keep the stale editor real, but skip its unnecessary second storefront on small QA runners.
                other_tab.route('**/*', lambda route: route.abort() if route.request.is_navigation_request() and route.request.frame.parent_frame else route.continue_())
                other_tab.on('pageerror', lambda error: errors.append(str(error)[:300]))
                other_tab.goto(base + '/editor/', wait_until='domcontentloaded', timeout=90000)
                other_tab.evaluate("async()=>{window.__QA_CORE__=await import('/editor/js/core.js');}")
                other_tab.wait_for_function("id=>window.__QA_CORE__.ED.storeId===id && !!window.__QA_CORE__.ED.state", arg=store_a, timeout=60000)
                color('#2468ac')
                switch(store_b)
                originals[store_b] = call('/api-editor/state')['saved']
                assert ed(page, 'm.ED.state') == originals[store_b], 'Store B inherited state from A'
                assert ed(page, 'm.ED.history.length') == 0, 'Undo history crossed stores'
                stale = other_tab.evaluate('''async()=>{const m=await import('/editor/js/core.js');
                  const r=await fetch('/api-editor/save',{method:'POST',headers:{'content-type':'application/json','x-studio-store':m.ED.storeId},body:JSON.stringify({state:{store:{name:'must never be saved'}}})});return r.status;}''')
                assert stale == 409, stale
                cases.append({'case': 'stale_tab_write_blocked', 'status': stale})
                color('#ac6824')
                switch(store_a)
                assert ed(page, 'm.ED.state.color.primary') == '#2468ac', 'A draft not restored'
                assert ed(page, 'm.isDirty()'), 'A unsaved draft incorrectly marked saved'
                cases.append({'case': 'A_draft_restored', 'store': store_a})
                switch(store_b)
                assert ed(page, 'm.ED.state.color.primary') == '#ac6824', 'B draft not restored'
                cases.append({'case': 'B_draft_restored', 'store': store_b})
                switch(store_a)
                # Drop only this test draft to exercise browser recovery after server draft loss.
                call('/api-editor/discard', {'draftId': drafts[store_a]}, store_a)
                page.reload(wait_until='domcontentloaded', timeout=90000)
                ready(page, store_a)
                assert ed(page, 'm.ED.state.color.primary') == '#2468ac'
                page.evaluate("async()=>{const m=await import('/editor/js/core.js');await m.flush();}")
                cases.append({'case': 'reload_recovery_after_server_draft_loss', 'ok': True})
                assert not errors, errors
            finally:
                browser.close()
                browser = None
    finally:
        # Close tabs first, then change context to remove only IDs created by this test.
        if browser:
            browser.close()
        try:
            for store, draft_id in drafts.items():
                call('/api-studio/mode', {'store_id': store, 'mode': selected['mode']})
                call('/api-editor/discard', {'draftId': draft_id}, store)
                assert call('/api-editor/state')['saved'] == originals[store], f'Saved state changed for {store}'
        finally:
            call('/api-studio/mode', {'store_id': store_a, 'mode': selected['mode']})
    print(json.dumps({'cases': cases, 'saved_states_unchanged': True, 'config_restored': store_a,
                      'page_errors': errors, 'salla_customer_writes': False}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
