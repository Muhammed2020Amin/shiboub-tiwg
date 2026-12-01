#!/usr/bin/env python3
"""Real Chromium regression for settings delivery and SSE gaps, on disposable mock only.
Requires Python playwright + aiohttp and Chromium. Saves temporary LOCAL state and
restores it in finally. Never run concurrently with real editing. No upstream writes.
STUDIO_QA_BASE=http://studio.test:5183 python3 engine/scripts/settings-reconnect-check.py
"""
import asyncio
import json
import os
from urllib.parse import urlsplit
from aiohttp import ClientSession, ClientConnectionError, web
from playwright.async_api import async_playwright

BASE = os.environ.get('STUDIO_QA_BASE', 'http://studio.test:5183').rstrip('/')
ORIGIN = urlsplit(BASE)
LOCAL = f'http://127.0.0.1:{ORIGIN.port or 5183}'
DARK = 'bg-[#0E0F0F]'


class EventGapProxy:
    """Cut the real socket; allow native EventSource to reconnect after resume.
    Forwarding pauses before the upstream request, so no theme-change is buffered
    for replay. The resumed connection receives only the server's normal hello.
    """
    def __init__(self):
        self.gates = {}
        self.transports = {}
        self.runner = None
        self.session = None

    async def start(self):
        self.session = ClientSession()
        app = web.Application()
        app.router.add_get('/events', self.handle)
        self.runner = web.AppRunner(app, shutdown_timeout=2)
        await self.runner.setup()
        site = web.TCPSite(self.runner, '127.0.0.1', 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]
        return f'http://{ORIGIN.hostname}:{port}/events'

    def gate(self, client):
        if client not in self.gates:
            self.gates[client] = asyncio.Event()
            self.gates[client].set()
        return self.gates[client]

    def cut(self, client):
        self.gate(client).clear()
        for transport in list(self.transports.get(client, set())):
            transport.close()

    def resume(self, client):
        self.gate(client).set()

    async def handle(self, request):
        client = request.query['client']
        await self.gate(client).wait()
        transport = request.transport
        self.transports.setdefault(client, set()).add(transport)
        try:
            async with self.session.get(LOCAL + '/api-editor/events') as upstream:
                response = web.StreamResponse(status=upstream.status, headers={
                    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store',
                    'Access-Control-Allow-Origin': '*',
                })
                await response.prepare(request)
                async for data in upstream.content.iter_any():
                    await response.write(data)
                return response
        except (ConnectionError, ClientConnectionError, asyncio.CancelledError):
            return web.Response(status=499)
        finally:
            self.transports[client].discard(transport)

    async def close(self):
        for gate in self.gates.values():
            gate.set()
        for transports in self.transports.values():
            for transport in list(transports):
                transport.close()
        await self.session.close()
        await self.runner.cleanup()


async def main():
    proxy = EventGapProxy()
    proxy_url = await proxy.start()
    # Refuse a live/record studio BEFORE opening an editor or making any mutation.
    async with ClientSession() as session:
        async with session.get(LOCAL + '/api-studio/status') as response:
            status = await response.json()
    if status.get('mode') != 'mock' or not status.get('store_id'):
        await proxy.close()
        raise RuntimeError('Disposable configured mock Studio required; refusing live/record state')
    original = None
    pages = []
    errors = []
    passed = 0

    def report(name):
        nonlocal passed
        passed += 1
        print(json.dumps({'test': name, 'ok': True}), flush=True)

    async with async_playwright() as p:
        browser = await p.chromium.launch(args=['--no-sandbox', f'--host-resolver-rules=MAP {ORIGIN.hostname} 127.0.0.1'])
        async def new_page(client):
            context = await browser.new_context(viewport={'width': 1440, 'height': 1000})
            await context.add_init_script('''(() => {
              window.__settingsDocument = String(Date.now()) + Math.random();
              window.__settingsEvents = [];
              const Native = window.EventSource;
              window.EventSource = class extends Native {
                constructor(url, options) {
                  const key = CLIENT + (window.parent === window ? ':page' : ':preview');
                  super(url === '/api-editor/events' ? PROXY + '?client=' + encodeURIComponent(key) : url, options);
                  for (const type of ['hello', 'error']) this.addEventListener(type, e =>
                    window.__settingsEvents.push({type, data:e.data ?? null}));
                }
              };
            })();'''.replace('CLIENT', json.dumps(client)).replace('PROXY', json.dumps(proxy_url)))
            page = await context.new_page()
            page.on('pageerror', lambda error: errors.append(str(error)))
            return page

        async def editor_page(client):
            page = await new_page(client)
            await page.goto(BASE + '/editor/', wait_until='domcontentloaded', timeout=90000)
            await page.wait_for_function('document.querySelector("#preview-frame")?.src.includes("_draft=")', timeout=90000)
            await page.wait_for_selector('#frame-loading', state='hidden', timeout=90000)
            frame = await (await page.query_selector('#preview-frame')).content_frame()
            await ready(frame)
            await page.evaluate('async()=>{window.__settingsCore=await import("/editor/js/core.js")}')
            pages.extend([page, frame])
            return page, frame

        async def ready(target):
            await target.wait_for_function('window.__STUDIO_ROUTER_LIFECYCLE__?.status === "ready"', timeout=90000)

        async def expected_footer(target, dark):
            await target.wait_for_function('(dark)=>document.querySelector("footer.store-footer")?.className.includes("bg-[#0E0F0F]") === dark', arg=dark, timeout=20000)

        async def edit(settings, save=False):
            await editor.evaluate('''async ({settings,save})=>{
              const m=__settingsCore;m.commit(s=>Object.assign(s.settings,settings));
              if(save) await m.save();
              if(m.ED.error) throw Error(m.ED.error);
            }''', {'settings': settings, 'save': save})

        async def cut(target, client):
            # Drain pending refreshes before the gap: an in-flight old refresh can
            # otherwise fetch the new value and give a false-positive catch-up.
            if ':preview' in client or client == 'visitor:page':
                await target.evaluate('()=>window.__STUDIO__.refresh("test-settle")')
            error_count = await target.evaluate('__settingsEvents.filter(e=>e.type==="error").length')
            hello_count = await target.evaluate('__settingsEvents.filter(e=>e.type==="hello").length')
            proxy.cut(client)
            await target.wait_for_function('(n)=>__settingsEvents.filter(e=>e.type==="error").length>n', arg=error_count, timeout=10000)
            return hello_count

        async def resume(target, client, previous):
            proxy.resume(client)
            await target.wait_for_function('(n)=>__settingsEvents.filter(e=>e.type==="hello").length>n', arg=previous, timeout=15000)

        editor = None
        try:
            editor, preview = await editor_page('writer')
            original = await editor.evaluate('structuredClone(__settingsCore.ED.saved)')
            visitor = await new_page('visitor')
            await visitor.goto(BASE + '/ar', wait_until='domcontentloaded', timeout=90000)
            await ready(visitor)
            pages.append(visitor)
            identities = [(target, await target.evaluate('window.__settingsDocument')) for target in pages]
            initially_dark = await preview.evaluate('document.querySelector("footer.store-footer").className.includes("bg-[#0E0F0F]")')
            visitor_dark = await visitor.evaluate('document.querySelector("footer.store-footer").className.includes("bg-[#0E0F0F]")')
            dark = not initially_dark
            await editor.evaluate('async()=>{(await import("/editor/js/chrome.js")).gotoTab("design")}')
            await editor.locator('#design-settings [data-field="footer_is_dark"] input').set_checked(dark, force=True)
            await expected_footer(preview, dark)
            assert await visitor.evaluate('document.querySelector("footer.store-footer").className.includes("bg-[#0E0F0F]")') == visitor_dark
            report('actual UI toggle updates preview automatically; unsaved draft stays private')
            layout = await preview.evaluate('document.querySelector("header.site-header").className.includes("site-header--default") ? "lite" : "default"')
            await editor.locator('#design-settings [data-field="header_layout"] select').select_option(layout)
            await preview.wait_for_function('(layout)=>document.querySelector("header.site-header").className.includes("site-header--"+layout)', arg=layout, timeout=20000)
            report('actual dropdown updates preview without flush or document reload')
            await editor.evaluate('async()=>{await __settingsCore.save();if(__settingsCore.ED.error)throw Error(__settingsCore.ED.error)}')
            await expected_footer(visitor, dark)
            report('save updates an already-open ordinary visitor')

            previous = await cut(visitor, 'visitor:page')
            await edit({'footer_is_dark': not dark}, save=True)
            await expected_footer(preview, not dark)
            await resume(visitor, 'visitor:page', previous)
            await expected_footer(visitor, not dark)
            report('saved setting missed during socket outage is reconciled on real EventSource reconnection')

            previous = await cut(preview, 'writer:preview')
            await edit({'footer_is_dark': dark})
            await editor.wait_for_function('JSON.stringify(__settingsCore.ED.state)===__settingsCore.ED.lastSentJson', timeout=15000)
            await resume(preview, 'writer:preview', previous)
            await expected_footer(preview, dark)
            await expected_footer(visitor, not dark)
            report('missed unsaved preview change catches up without leaking the draft to the visitor')
            await editor.evaluate('async()=>{await __settingsCore.save();if(__settingsCore.ED.error)throw Error(__settingsCore.ED.error)}')
            await expected_footer(visitor, dark)

            async def external_save(patch):
                headers = {'x-studio-store': str(status['store_id']), 'origin': BASE, 'host': ORIGIN.netloc}
                async with ClientSession(headers=headers) as session:
                    async with session.get(LOCAL + '/api-editor/state') as response:
                        current = await response.json()
                    state = current['saved']
                    state['settings'].update(patch)
                    async with session.post(LOCAL + '/api-editor/save', json={'state': state, 'expectedRevision': current['revision']}) as response:
                        if response.status != 200:
                            raise RuntimeError(await response.text())

            # An independent writer via HTTP avoids a fourth/fifth rendered page
            # in 2GB QA environments, but uses the real save/revision/SSE contract.
            previous = await cut(editor, 'writer:page')
            await external_save({'footer_is_dark': not dark})
            await resume(editor, 'writer:page', previous)
            await editor.wait_for_function('(dark)=>__settingsCore.ED.state.settings.footer_is_dark===dark', arg=not dark, timeout=20000)
            await expected_footer(preview, not dark)
            report('clean editor reconciles its controls and preview after missing an independent save')

            await editor.evaluate('()=>__settingsCore.commit(s=>{s.settings.footer_is_dark=!' + json.dumps(not dark) + ';s.settings.header_layout="lite"})')
            await editor.wait_for_function('JSON.stringify(__settingsCore.ED.state)===__settingsCore.ED.lastSentJson', timeout=15000)
            local = await editor.evaluate('JSON.stringify(__settingsCore.ED.state)')
            base_revision = await editor.evaluate('__settingsCore.ED.savedRevision')
            previous = await cut(editor, 'writer:page')
            await external_save({'footer_is_dark': dark})
            await resume(editor, 'writer:page', previous)
            await editor.wait_for_function('__settingsCore.ED.conflict !== null', timeout=20000)
            assert await editor.evaluate('JSON.stringify(__settingsCore.ED.state)') == local
            assert await editor.evaluate('__settingsCore.ED.savedRevision') == base_revision
            report('dirty editor preserves its draft and base revision; reconciliation records a conflict')
            for target, identity in identities:
                assert await target.evaluate('window.__settingsDocument') == identity, 'document reloaded'
            assert not errors, errors
            report('all tested documents stayed mounted with no JavaScript page errors')
        finally:
            for gate in proxy.gates.values():
                gate.set()
            try:
                if original is not None and editor is not None:
                    await editor.evaluate('''async state=>{
                      const m=__settingsCore,current=await m.api('/api-editor/state');
                      await m.api('/api-editor/save',{method:'POST',body:{state,expectedRevision:current.revision}});
                      await m.api('/api-editor/discard',{method:'POST',body:{draftId:m.ED.draftId}});
                    }''', original)
                    print('Disposable saved settings restored.', flush=True)
            finally:
                await browser.close()
                await proxy.close()
    print(json.dumps({'passed': passed, 'mode': 'mock'}), flush=True)


if __name__ == '__main__':
    asyncio.run(main())
