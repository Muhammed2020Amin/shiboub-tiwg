#!/usr/bin/env python3
"""Opt-in browser regression for a DISPOSABLE mock Studio only.
Writes local drafts/saved settings and restores the starting saved snapshot.
No config switches, sync, upstream writes, OTP or customer/checkout actions.
The storefront iframe is blocked; this suite tests editor + real local save API,
not storefront rendering. Use settings-sync-check.py separately for SSR refresh.
"""
import argparse
import asyncio
import json
import os
from urllib.parse import urlsplit

os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', os.path.expanduser('~/.cache/ms-playwright'))
from playwright.async_api import async_playwright


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', required=True)
    parser.add_argument('--allow-local-persist', action='store_true')
    args = parser.parse_args()
    if not args.allow_local_persist:
        parser.error('--allow-local-persist is required; use a disposable, idle mock Studio')
    base = args.base_url.rstrip('/')
    origin = urlsplit(base)
    results = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=['--no-sandbox'])
        context = await browser.new_context(viewport={'width': 1440, 'height': 1000})
        response = await context.request.get(base + '/api-studio/status')
        status = await response.json()
        if not response.ok or status.get('mode') != 'mock' or not status.get('store_id'):
            await browser.close()
            raise RuntimeError('Refusing: a configured disposable mock Studio is required')
        store = str(status['store_id'])
        headers = {'origin': base, 'x-studio-store': store}
        original = await (await context.request.get(base + '/api-editor/state', headers=headers)).json()
        pages = []
        gates = []
        drafts = []
        try:
            async def guard(route):
                request = route.request
                url = urlsplit(request.url)
                if request.is_navigation_request() and request.frame.parent_frame is not None:
                    return await route.abort()
                if (url.scheme, url.netloc) != (origin.scheme, origin.netloc):
                    return await route.abort()  # No external scripts, images or services needed here.
                await route.continue_()
            await context.route('**/*', guard)

            async def open_editor():
                page = await context.new_page()
                pages.append(page)
                await page.goto(base + '/editor/', wait_until='domcontentloaded')
                await page.evaluate("async()=>{window.__core=await import('/editor/js/core.js')}")
                await page.wait_for_function('''id=>{let m=window.__core;return m.ED.storeId===id&&!!m.ED.state
                  &&Number.isSafeInteger(m.ED.savedRevision)&&document.querySelector('#preview-frame').src.includes('_draft=')}''', arg=store, timeout=45000)
                drafts.append(await page.evaluate('()=>window.__core.ED.draftId'))
                return page

            async def edit(page, marker, flush=True):
                await page.evaluate('''async({marker,flush})=>{let m=window.__core;
                  m.commit(s=>{s.settings.__stateSafetyMarker=marker});if(flush)await m.flush();
                  if(m.ED.error)throw new Error(m.ED.error)}''', {'marker': marker, 'flush': flush})

            def passed(name):
                results.append({'test': name, 'ok': True})
                print(json.dumps(results[-1]), flush=True)

            async def delay(page, endpoint):
                entered, release = asyncio.Event(), asyncio.Event()
                gates.append(release)
                first = True
                async def handler(route):
                    nonlocal first
                    if not first:
                        return await route.continue_()
                    first = False
                    response = await route.fetch()
                    entered.set()
                    await release.wait()
                    await route.fulfill(response=response)
                await page.route('**/api-editor/' + endpoint, handler)
                return entered, release

            a = await open_editor()
            entered, release = await delay(a, 'preview-state')
            await edit(a, 'first', False)
            await asyncio.wait_for(entered.wait(), 10)
            await edit(a, 'latest', False)
            await asyncio.sleep(.25)  # The new edit's debounce fires during the old request.
            release.set()
            await a.wait_for_function('''()=>{let m=window.__core;return JSON.parse(m.ED.lastSentJson).settings.__stateSafetyMarker==='latest'}''')
            server = await (await context.request.get(base + '/api-editor/state?draft=' + drafts[0], headers=headers)).json()
            assert server['effective']['settings']['__stateSafetyMarker'] == 'latest'
            await a.unroute('**/api-editor/preview-state')
            passed('automatic preview drains latest edit without flush')

            entered, release = await delay(a, 'discard')
            await a.evaluate('()=>{window.__dropping=window.__core.discard()}')
            await asyncio.wait_for(entered.wait(), 10)
            await edit(a, 'typed-during-discard', False)
            release.set()
            await a.evaluate('async()=>{await window.__dropping;await window.__core.flush()}')
            assert await a.evaluate("()=>window.__core.ED.state.settings.__stateSafetyMarker==='typed-during-discard'")
            await a.unroute('**/api-editor/discard')
            passed('discard preserves edits made while its response waits')

            await a.evaluate('''async()=>{
              const m=window.__core, home=await import('/editor/js/home.js'), {ED}=m;
              const originalFetch=window.fetch, render=m.renderers.home;
              const storeA=ED.storeId, storeB=String(BigInt(storeA)+1n), originalHome=ED.state.home;
              const calls=[]; delete m.renderers.home;
              window.fetch=(url,init)=>String(url).startsWith('/api-editor/store-blocks')
                ? new Promise((resolve,reject)=>calls.push({resolve,reject,headers:init.headers}))
                : originalFetch(url,init);
              try {
                ED.state.home={enabled:false,layout:null};
                const target={kind:'home'};
                home.invalidateStoreBlocks(); home.effective(target);
                ED.storeId=storeB; home.invalidateStoreBlocks(); home.effective(target);
                ED.storeId=storeA; home.invalidateStoreBlocks(); home.effective(target);
                if(calls.length!==3)throw new Error('Old request suppressed current generation');
                calls[0].resolve(Response.json({store_id:storeA,blocks:[{path:'home.fixed-banner',title:'OLD'}]}));
                calls[1].reject(new Error('old store failure'));
                await new Promise(r=>setTimeout(r,20));
                if(home.effective(target).source!=='loading')throw new Error('Old response entered current cache');
                calls[2].resolve(Response.json({store_id:storeA,blocks:[{path:'home.fixed-banner',title:'CURRENT'}]}));
                await new Promise(r=>setTimeout(r,20));
                if(home.effective(target).blocks[0]?.fields?.title!=='CURRENT')throw new Error('Current response missing');
                if(calls[2].headers['x-studio-store']!==storeA)throw new Error('Missing pinned store header');
              } finally {
                window.fetch=originalFetch; ED.storeId=storeA; ED.state.home=originalHome;
                home.invalidateStoreBlocks(); if(render)m.renderers.home=render;
              }
            }''')
            passed('actual browser modules isolate delayed A-B-A blocks and old errors')

            # Start two dirty working copies from the same saved revision.
            await a.evaluate('async()=>{await window.__core.discard();await window.__core.flush()}')
            b = await open_editor()
            await edit(a, 'saved-A')
            await edit(b, 'unsaved-B')
            base_b = await b.evaluate('()=>window.__core.ED.savedRevision')
            await a.evaluate('()=>window.__core.save()')
            assert not await a.evaluate('()=>window.__core.ED.error')
            await b.wait_for_function('()=>!!window.__core.ED.conflict')
            assert await b.evaluate('()=>window.__core.ED.savedRevision') == base_b
            await b.evaluate('()=>window.__core.save()')
            assert await b.evaluate('()=>!!window.__core.ED.error')
            latest = await (await context.request.get(base + '/api-editor/state', headers=headers)).json()
            assert latest['saved']['settings']['__stateSafetyMarker'] == 'saved-A'
            assert await b.evaluate("()=>window.__core.ED.state.settings.__stateSafetyMarker==='unsaved-B'")
            passed('real two-tab SSE does not rebase dirty work; stale save rejected')

            await b.locator('#toast .toast__action').click()
            await b.locator('dialog[open] textarea').first.wait_for()
            snapshots = [json.loads(text) for text in await b.locator('dialog[open] textarea').evaluate_all('xs=>xs.map(x=>x.value)')]
            assert snapshots[1]['settings']['__stateSafetyMarker'] == 'saved-A'
            assert snapshots[2]['settings']['__stateSafetyMarker'] == 'unsaved-B'
            await b.get_by_role('button', name='إغلاق والاحتفاظ بمسودتي', exact=True).click()
            assert await b.evaluate('()=>window.__core.ED.savedRevision') == base_b
            assert await b.evaluate("()=>window.__core.ED.state.settings.__stateSafetyMarker==='unsaved-B'")
            await b.locator('dialog:has(#save-conflict-title)').wait_for(state='detached')
            passed('comparison is read-only and closing preserves draft/base')

            await b.evaluate('async()=>{let m=await import("/editor/js/save-conflict.js");await m.reviewSaveConflict()}')
            await b.locator('dialog[open]:has(#save-conflict-title)').get_by_role('button', name='إلغاء المسودة وتحميل الأحدث', exact=True).click()
            await b.locator('dialog.ed-confirm[open] .ed-confirm__ok').click()
            await b.wait_for_function("()=>window.__core.ED.state.settings.__stateSafetyMarker==='saved-A'&&!window.__core.isDirty()")
            assert await b.evaluate('()=>window.__core.ED.savedRevision') == latest['revision']
            passed('explicit conflict resolution adopts newest saved state/revision')
        except Exception as error:
            print('Browser regression failed: ' + str(error), flush=True)
            raise
        finally:
            for gate in gates:
                gate.set()
            for page in pages:
                await page.unroute_all(behavior='wait')
                await page.evaluate('async()=>{let m=window.__core;if(m?.ED.storeId)await m.flush()}')
            # Use CAS for restoration too. A competing write causes refusal, never force-overwrite.
            current = await (await context.request.get(base + '/api-editor/state', headers=headers)).json()
            restore = await context.request.post(base + '/api-editor/save', headers=headers,
                data={'state': original['saved'], 'expectedRevision': current['revision']})
            if not restore.ok:
                raise RuntimeError('Could not restore disposable starting snapshot safely')
            for draft in drafts:
                await context.request.post(base + '/api-editor/discard', headers=headers, data={'draftId': draft})
            await browser.close()
        assert len(results) == 6
        print(json.dumps({'passed': len(results), 'mode': 'mock', 'store_id': store, 'restored': True}), flush=True)


if __name__ == '__main__':
    asyncio.run(main())
