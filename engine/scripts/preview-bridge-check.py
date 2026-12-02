#!/usr/bin/env python3
"""Real browser regression for acknowledged editor updates without SSE delivery.
DISPOSABLE configured mock Studio only: writes drafts and saved local state,
restores the original saved state in finally. Never run during real editing.
Requires Python Playwright + Chromium. No upstream writes or config changes.
"""
import argparse
import asyncio
import json
from pathlib import Path
from urllib.parse import urlsplit
from playwright.async_api import async_playwright


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', required=True)
    parser.add_argument('--allow-local-persist', action='store_true')
    parser.add_argument('--output-dir')
    args = parser.parse_args()
    if not args.allow_local_persist:
        parser.error('--allow-local-persist required; use a disposable idle mock Studio')
    base = args.base_url.rstrip('/')
    origin = urlsplit(base)
    results, errors = [], []
    original = None

    def report(name):
        results.append({'test': name, 'ok': True})
        print(json.dumps(results[-1]), flush=True)

    async with async_playwright() as p:
        browser = await p.chromium.launch(args=['--no-sandbox', f'--host-resolver-rules=MAP {origin.hostname} 127.0.0.1'])
        context = await browser.new_context(viewport={'width': 1440, 'height': 1000})
        # Keep native sockets OPEN, but prevent hello/theme-change delivery to
        # preview handlers. This models silent loss, not a reconnect we already test.
        await context.add_init_script('''(() => {
          window.__bridgeDocument=String(Date.now())+Math.random(); window.__bridgeDropped=0;
          window.__bridgeMessages=[];window.addEventListener('message',e=>{if(e.data?.type==='studio:editor')__bridgeMessages.push(e.data.message)});
          const Native=window.EventSource;
          window.EventSource=class extends Native {
            constructor(url, options) { super(url, options); window.__bridgeEvents=this; }
            addEventListener(type, listener, options) {
              if (window.parent!==window && ['hello','theme-change'].includes(type))
                return super.addEventListener(type, () => { window.__bridgeDropped++; }, options);
              return super.addEventListener(type, listener, options);
            }
          };
        })();''')
        async def guard(route):
            req = route.request
            if urlsplit(req.url).netloc != origin.netloc and req.method not in ('GET', 'HEAD', 'OPTIONS'):
                return await route.abort()
            await route.continue_()
        await context.route('**/*', guard)
        editor = await context.new_page()
        editor.on('pageerror', lambda error: errors.append(str(error)))
        gates = []
        async def ready_frame():
            await editor.wait_for_function('document.querySelector("#preview-frame")?.src.includes("_draft=")', timeout=90000)
            await editor.wait_for_selector('#frame-loading', state='hidden', timeout=90000)
            target = await (await editor.query_selector('#preview-frame')).content_frame()
            await target.wait_for_function('window.__STUDIO_ROUTER_LIFECYCLE__?.status==="ready" && !!window.__STUDIO__', timeout=90000)
            await editor.evaluate('async()=>{window.C=await import("/editor/js/core.js")}')
            await asyncio.wait_for(target.evaluate('()=>__STUDIO__.refresh("test-settle")'), 30)
            return target
        async def settled():
            await editor.wait_for_function('!C.ED.sending && JSON.stringify(C.ED.state)===C.ED.lastSentJson', timeout=15000)
        async def edit(code):
            await editor.evaluate('C.commit(s=>{' + code + '})')
            await settled()
        async def dark(target):
            return await target.evaluate('document.querySelector("footer.store-footer").className.includes("bg-[#0E0F0F]")')
        async def expect_dark(target, value):
            await target.wait_for_function('(v)=>document.querySelector("footer.store-footer").className.includes("bg-[#0E0F0F]")===v', arg=value, timeout=15000)
        try:
            status = await (await editor.request.get(base + '/api-studio/status')).json()
            if status.get('mode') != 'mock' or not status.get('store_id'):
                raise RuntimeError('Disposable configured mock Studio required; refusing live/record state')
            await editor.goto(base + '/editor/', wait_until='domcontentloaded', timeout=90000)
            preview = await ready_frame()
            original = await editor.evaluate('structuredClone(C.ED.saved)')
            doc = await preview.evaluate('__bridgeDocument')
            print('preview ready; testing acknowledgement bridge', flush=True)
            before = await dark(preview)
            await editor.evaluate('async()=>{(await import("/editor/js/chrome.js")).gotoTab("design")}')
            toggle = editor.locator('#design-settings [data-field="footer_is_dark"] input')
            await toggle.set_checked(not before, force=True)
            await expect_dark(preview, not before)
            saved = await (await editor.request.get(base + '/api-editor/state', headers={'x-studio-store': str(status['store_id'])})).json()
            assert saved['saved'] == original
            report('actual UI toggle updates without SSE delivery; unsaved draft stays private')

            layout = await preview.evaluate('document.querySelector("header.site-header").className.includes("site-header--default")?"lite":"default"')
            await editor.locator('#design-settings [data-field="header_layout"] select').select_option(layout)
            await preview.wait_for_function('(v)=>document.querySelector("header.site-header").className.includes("site-header--"+v)', arg=layout, timeout=15000)
            report('actual UI dropdown updates without save or document reload')

            await edit("s.home={enabled:true,layout:[{id:'bridge-one',path:'store-features',fields:{features:[{icon:'sicon-star',title:'BRIDGE_ADDED',description:'test'}]}}]}")
            await preview.wait_for_function('document.body.innerText.includes("BRIDGE_ADDED")', timeout=15000)
            await edit("s.home.layout[0].fields.features[0].title='BRIDGE_EDITED'")
            await preview.wait_for_function('document.body.innerText.includes("BRIDGE_EDITED")', timeout=15000)
            await edit("s.home.layout.push({id:'bridge-two',path:'store-features',fields:{features:[{icon:'sicon-star',title:'BRIDGE_SECOND',description:'test'}]}});s.home.layout.reverse()")
            await preview.wait_for_function('document.body.innerText.indexOf("BRIDGE_SECOND") < document.body.innerText.indexOf("BRIDGE_EDITED") && document.body.innerText.includes("BRIDGE_EDITED")', timeout=15000)
            await edit('s.home.layout[1].visible=false')
            await preview.wait_for_function('!document.body.innerText.includes("BRIDGE_EDITED")', timeout=15000)
            report('home add/edit/reorder/hide renders from accepted drafts without SSE or saving')

            await edit("s.color.primary='#654321';s.customization.css='.store-footer{border-top:17px solid rgb(1,2,3)!important}'")
            await preview.wait_for_function('getComputedStyle(document.documentElement).getPropertyValue("--color-primary").trim()==="#654321" && getComputedStyle(document.querySelector("footer")).borderTopWidth==="17px"', timeout=15000)
            report('theme color and custom CSS repaint in-place without SSE')

            save_layout = 'lite' if layout == 'default' else 'default'
            await editor.evaluate('async(layout)=>{C.commit(s=>{s.settings.header_layout=layout});await C.save();if(C.ED.error)throw Error(C.ED.error)}', save_layout)
            await preview.wait_for_function('(v)=>document.querySelector("header.site-header").className.includes("site-header--"+v)', arg=save_layout, timeout=15000)
            await expect_dark(preview, not before)
            saved = await (await editor.request.get(base + '/api-editor/state', headers={'x-studio-store': str(status['store_id'])})).json()
            assert saved['saved']['settings']['footer_is_dark'] == (not before)
            report('save succeeds with SSE blocked and the preview keeps the saved appearance')

            await edit('s.settings.footer_is_dark=' + json.dumps(before))
            await expect_dark(preview, before)
            await editor.evaluate('async()=>{await C.discard();if(C.ED.error)throw Error(C.ED.error)}')
            await expect_dark(preview, not before)
            report('discard restores saved appearance without a subsequent draft write or SSE')

            # Hold the acknowledgement AFTER the server accepts the request.
            gate, entered = asyncio.Event(), asyncio.Event()
            gates.append(gate)
            async def delay_ack(route):
                if route.request.method != 'POST': return await route.fallback()
                response = await route.fetch()
                entered.set()
                await gate.wait()
                await route.fulfill(response=response)
            await context.route('**/api-editor/preview-state', delay_ack)
            await editor.evaluate('C.commit(s=>{s.settings.footer_is_dark=' + json.dumps(before) + '})')
            await asyncio.wait_for(entered.wait(), 15)
            assert await dark(preview) == (not before), 'preview painted before HTTP acknowledgement'
            gate.set(); await settled(); await expect_dark(preview, before)
            await context.unroute('**/api-editor/preview-state', delay_ack)
            report('direct refresh waits for successful HTTP acknowledgement, not just local input')

            assert await preview.evaluate('__bridgeDocument') == doc
            assert await preview.evaluate('__bridgeDropped>0 && __bridgeEvents.readyState===1')
            report('all preceding updates kept the preview document; preview EventSource remained OPEN with delivery blocked')

            # A new iframe document has SSR state, but no client message listener yet.
            gate, entered = asyncio.Event(), asyncio.Event()
            gates.append(gate)
            async def hold_client(route):
                entered.set(); await gate.wait(); await route.fallback()
            await context.route('**/__studio/client.js', hold_client)
            await editor.evaluate('C.loadFrame(C.ED.path)')
            await asyncio.wait_for(entered.wait(), 30)
            await edit('s.settings.footer_is_dark=' + json.dumps(not before))
            gate.set()
            # Do NOT call ready_frame(): its manual settle would hide a missed ready handshake.
            await editor.wait_for_selector('#frame-loading', state='hidden', timeout=90000)
            preview = await (await editor.query_selector('#preview-frame')).content_frame()
            await expect_dark(preview, not before)
            assert await preview.evaluate('__bridgeDocument') != doc
            await context.unroute('**/__studio/client.js', hold_client)
            report('ready handshake catches an accepted edit sent while the new iframe client was still loading')

            await preview.evaluate('()=>__STUDIO__.refresh("test-settle")')
            await preview.evaluate('''()=>{const r=__STUDIO_ROUTER_LIFECYCLE__.router;window.__originalInvalidate=r.invalidate;r.invalidate=()=>Promise.reject(Error('controlled QA repaint failure'))}''')
            await edit('s.settings.footer_is_dark=' + json.dumps(before))
            await editor.wait_for_function('!!C.ED.previewError', timeout=15000)
            assert await editor.locator('#status-saved').inner_text() != 'محفوظ'
            assert await editor.evaluate('C.ED.error') is None
            await preview.evaluate('()=>{__STUDIO_ROUTER_LIFECYCLE__.router.invalidate=__originalInvalidate}')
            await edit("s.settings.footer_is_dark=" + json.dumps(before) + ";s.settings.__bridge_retry=true")
            await expect_dark(preview, before)
            await editor.wait_for_function('C.ED.previewError===null', timeout=15000)
            report('refresh failure is visible in editor status; later accepted update retries and clears rendering error')
            assert not errors, errors
        except Exception:
            print(json.dumps({'diagnostic': await editor.evaluate('({settings:window.C?.ED.state.settings,error:window.C?.ED.error,previewError:window.C?.ED.previewError,messages:window.__bridgeMessages})')}, ensure_ascii=False), flush=True)
            if 'preview' in locals():
                print(json.dumps({'preview': await preview.evaluate('({header:document.querySelector("header")?.className,draft:window.__STUDIO__?.draft(),messages:window.__bridgeMessages})')}, ensure_ascii=False), flush=True)
            raise
        finally:
            for gate in gates: gate.set()
            if original is not None:
                await context.unroute('**/api-editor/preview-state')
                await editor.evaluate('async(state)=>{C.commit(s=>Object.assign(s,state),{history:false});await C.save();if(C.ED.error)throw Error(C.ED.error)}', original)
                current = await (await editor.request.get(base + '/api-editor/state', headers={'x-studio-store': str(status['store_id'])})).json()
                assert current['saved'] == original, 'Disposable saved state was not restored'
            await browser.close()
    if args.output_dir:
        out = Path(args.output_dir); out.mkdir(parents=True, exist_ok=True)
        (out / 'preview-bridge-results.json').write_text(json.dumps({'results': results, 'errors': errors, 'restored': True}, ensure_ascii=False, indent=2))
    print(json.dumps({'passed': len(results), 'restored': True}), flush=True)

if __name__ == '__main__':
    asyncio.run(main())
