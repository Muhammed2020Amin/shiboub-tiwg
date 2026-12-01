#!/usr/bin/env python3
"""Regression for live editor updates under delayed settings responses.
Requires a running Studio and Python Playwright/Chromium. Temporarily edits and
saves local theme state, restores it in finally. Run on an idle development Studio.
No upstream writes, purchases or account mutations.
"""
import asyncio
import json
import os
from urllib.parse import urlsplit
from playwright.async_api import async_playwright

BASE = os.environ.get('STUDIO_QA_BASE', 'http://studio.test:5180').rstrip('/')
ORIGIN = urlsplit(BASE)
LOCAL = f'http://127.0.0.1:{ORIGIN.port or 5180}'

async def ready(frame):
    await frame.wait_for_function('()=>window.__STUDIO_ROUTER_LIFECYCLE__?.status==="ready"', timeout=90000)

async def color(frame):
    return await frame.evaluate('()=>getComputedStyle(document.documentElement).getPropertyValue("--color-primary").trim()')

async def expect_color(frame, expected):
    await frame.wait_for_function('(v)=>getComputedStyle(document.documentElement).getPropertyValue("--color-primary").trim()===v', arg=expected, timeout=20000)
    assert await frame.evaluate('()=>window.__settingsSyncDocument===1'), 'document was reloaded'

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=['--no-sandbox', f'--host-resolver-rules=MAP {ORIGIN.hostname} 127.0.0.1'])
        editor_context = await browser.new_context(viewport={'width':1440,'height':1000})
        visitor_context = await browser.new_context()
        editor = await editor_context.new_page()
        visitor = await visitor_context.new_page()
        original = None
        gates = []
        try:
            await editor.goto(BASE + '/editor/', wait_until='domcontentloaded', timeout=90000)
            await editor.wait_for_function('()=>document.querySelector("#preview-frame")?.src.includes("_draft=")', timeout=90000)
            await editor.wait_for_selector('#frame-loading', state='hidden', timeout=90000)
            frame = next(f for f in editor.frames if '_draft=' in f.url)
            await ready(frame)
            await visitor.goto(BASE + '/ar', wait_until='domcontentloaded', timeout=90000)
            await ready(visitor)
            original = await editor.evaluate('async()=>{let m=await import("/editor/js/core.js");return structuredClone(m.ED.saved)}')
            for target in [frame, visitor]:
                await target.evaluate('()=>window.__settingsSyncDocument=1')
            initial_visitor = await color(visitor)

            async def edit(value, save=False):
                await editor.evaluate('''async({value,save})=>{
                    let m=await import('/editor/js/core.js');
                    m.commit(s=>{s.color.primary=value});
                    if(save) await m.save(); else await m.flush();
                    if(m.ED.error) throw new Error(m.ED.error);
                }''', {'value': value, 'save': save})

            async def delayed_response(page):
                entered, release = asyncio.Event(), asyncio.Event()
                gates.append(release)
                captured = False
                async def handler(route):
                    nonlocal captured
                    if captured:
                        await route.continue_()
                        return
                    captured = True
                    request = route.request
                    response = await route.fetch(url=request.url.replace(BASE, LOCAL, 1), headers={**request.headers, 'host': ORIGIN.netloc})
                    entered.set()
                    await release.wait()
                    await route.fulfill(response=response)
                await page.route('**/store/v1/store/settings*', handler)
                return entered, release

            entered, release = await delayed_response(editor)
            await edit('#123456')
            await asyncio.wait_for(entered.wait(), 20)
            await edit('#654321')
            await asyncio.sleep(0.4)  # let the second SSE notification reach the refresh queue
            release.set()
            await expect_color(frame, '#654321')
            assert await color(visitor) == initial_visitor, 'unsaved draft leaked to ordinary visitor'
            await editor.unroute_all(behavior='wait')
            print(json.dumps({'test':'latest draft survives delayed response; visitor isolated; no reload','ok':True}), flush=True)

            entered, release = await delayed_response(visitor)
            await edit('#234567', save=True)
            await asyncio.wait_for(entered.wait(), 20)
            await edit('#765432', save=True)
            await asyncio.sleep(0.4)
            release.set()
            await expect_color(visitor, '#765432')
            await expect_color(frame, '#765432')
            print(json.dumps({'test':'latest saved settings update visitor and editor without reload','ok':True}), flush=True)
        finally:
            for gate in gates:
                gate.set()
            await editor.unroute_all(behavior='wait')
            await visitor.unroute_all(behavior='wait')
            try:
                if original is not None:
                    await editor.evaluate('''async(state)=>{
                        let m=await import('/editor/js/core.js');
                        let current=await (await m.api('/api-editor/state'));
                        let r=await fetch('/api-editor/save',{method:'POST',headers:{'Content-Type':'application/json','x-studio-store':m.ED.storeId},body:JSON.stringify({state,expectedRevision:current.revision})});
                        if(!r.ok) throw new Error('Could not restore original saved settings');
                        await fetch('/api-editor/discard',{method:'POST',headers:{'Content-Type':'application/json','x-studio-store':m.ED.storeId},body:JSON.stringify({draftId:m.ED.draftId})});
                    }''', original)
                    print('Original saved settings restored.', flush=True)
            finally:
                await browser.close()

asyncio.run(main())
