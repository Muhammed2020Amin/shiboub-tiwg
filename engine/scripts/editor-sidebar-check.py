#!/usr/bin/env python3
"""Read-only editor layout/gesture regression. Blocks iframe, external traffic and
all HTTP writes. Changes only this browser context's local UI preferences.
Requires Python Playwright + Chromium; uses real CDP touch input, not DOM dispatch.
"""
import argparse
import asyncio
import json
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.async_api import async_playwright

os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', os.path.expanduser('~/.cache/ms-playwright'))

async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', required=True)
    parser.add_argument('--output-dir')
    args = parser.parse_args()
    base = args.base_url.rstrip('/')
    origin = urlsplit(base)
    errors, writes, results = [], [], []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=['--no-sandbox'])
        context = await browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
        async def guard(route):
            request = route.request
            url = urlsplit(request.url)
            if request.method not in ('GET', 'HEAD', 'OPTIONS'):
                writes.append(request.url)
                return await route.abort()
            if (url.scheme, url.netloc) != (origin.scheme, origin.netloc) or (request.is_navigation_request() and request.frame.parent_frame):
                return await route.abort()
            await route.continue_()
        await context.route('**/*', guard)
        page = await context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        await page.goto(base + '/editor/', wait_until='domcontentloaded')
        await page.evaluate('async()=>{window.__sidebar=await import("/editor/js/sidebar.js");window.__core=await import("/editor/js/core.js")}')
        await page.wait_for_function('!!__core.ED.state && document.querySelector("#preview-frame").src.includes("_draft=")', timeout=45000)
        initial_state = await page.evaluate('JSON.stringify(__core.ED.state)')
        session = await context.new_cdp_session(page)
        handle = page.locator('#sidebar-resizer')
        async def height():
            return await page.locator('#editor-sidebar').evaluate('(el)=>el.getBoundingClientRect().height')
        async def touch_drag(delta, cancel=False, start=None):
            rect = await handle.bounding_box()
            assert rect and rect['height'] >= 24, 'mobile resize handle is missing/too small'
            x, y = start or (rect['x'] + rect['width'] / 2, rect['y'] + rect['height'] / 2)
            await session.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
            for step in range(1, 9):
                await session.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x, 'y': y + delta * step / 8}]})
                await page.evaluate('()=>new Promise(requestAnimationFrame)')
            await session.send('Input.dispatchTouchEvent', {'type': 'touchCancel' if cancel else 'touchEnd', 'touchPoints': []})
            await page.evaluate('()=>new Promise(requestAnimationFrame)')
        async def passed(name):
            results.append({'test': name, 'ok': True})
            print(json.dumps(results[-1]), flush=True)
        try:
            assert await handle.is_visible()
            assert await handle.get_attribute('aria-orientation') == 'horizontal'
            assert await handle.evaluate('(el)=>getComputedStyle(el).touchAction') == 'none'
            start_height = await height()
            await touch_drag(-100)
            assert await height() > start_height + 80, 'touch drag up did not grow the sheet'
            assert await page.locator('.sidebar-resize-shield').count() == 0
            await passed('real touch drag up expands the mobile sheet and releases the drag shield')

            expanded = await height()
            await touch_drag(70)
            assert await height() < expanded - 50
            await passed('real touch drag down reduces the height')
            if args.output_dir:
                Path(args.output_dir).mkdir(parents=True, exist_ok=True)
                await page.screenshot(path=str(Path(args.output_dir) / 'mobile-after.png'))

            current = await height()
            await touch_drag(current - 40)
            assert await page.evaluate('__sidebar.sidebar.collapsed')
            assert await handle.is_visible()
            assert await handle.get_attribute('aria-hidden') == 'false'
            assert await page.locator('#sidebar-body').evaluate('(el)=>el.hidden && el.inert')
            await touch_drag(-180)
            assert not await page.evaluate('__sidebar.sidebar.collapsed')
            assert await height() > 160
            await passed('drag folds the sheet; its visible grip reopens it without a button')

            original_height = await height()
            await touch_drag(-70, cancel=True)
            assert abs(await height() - original_height) <= 2
            assert await page.locator('.is-resizing, .sidebar-resize-shield').count() == 0
            await passed('touch cancellation restores height and does not leave an input-blocking shield')

            await page.evaluate('async()=>{(await import("/editor/js/chrome.js")).gotoTab("design")}')
            panel = page.locator('.epanel.is-active')
            rect = await panel.bounding_box()
            before_scroll = await panel.evaluate('(el)=>el.scrollTop')
            prior_height = await height()
            await touch_drag(-85, start=(rect['x'] + rect['width'] - 20, rect['y'] + rect['height'] - 20))
            await page.wait_for_function('document.querySelector(".epanel.is-active").scrollTop > 0', timeout=5000)
            assert await panel.evaluate('(el)=>el.scrollTop') > before_scroll
            assert abs(await height() - prior_height) <= 2
            await passed('touch scrolling inside settings scrolls content, not the sheet')

            await handle.focus()
            await page.keyboard.press('End')
            maximum = float(await handle.get_attribute('aria-valuemax'))
            assert abs(await height() - maximum) <= 2
            await page.keyboard.press('Home')
            assert await page.evaluate('__sidebar.sidebar.collapsed')
            await page.keyboard.press('ArrowUp')
            assert not await page.evaluate('__sidebar.sidebar.collapsed')
            await passed('keyboard End/Home/Up controls height and collapse with matching ARIA')

            await page.evaluate('__sidebar.setSidebarHeight(420)')
            await page.reload(wait_until='domcontentloaded')
            await page.evaluate('async()=>{window.__sidebar=await import("/editor/js/sidebar.js");window.__core=await import("/editor/js/core.js")}')
            await page.wait_for_function('!!__core.ED.state && document.querySelector("#preview-frame").src.includes("_draft=")')
            assert abs(await height() - 420) <= 2
            await passed('expanded mobile height survives reopening the editor')

            await page.set_viewport_size({'width': 844, 'height': 390})
            await page.wait_for_function('document.querySelector("#sidebar-resizer").getAttribute("aria-orientation")==="horizontal"')
            await page.wait_for_function('__sidebar.sidebar.height <= __sidebar.sidebarHeightBounds().max')
            geometry = await page.evaluate('''()=>({preview:document.querySelector('.preview-area').getBoundingClientRect().toJSON(),sheet:document.querySelector('#editor-sidebar').getBoundingClientRect().toJSON(),grip:document.querySelector('#sidebar-resizer').getBoundingClientRect().toJSON(),overflow:document.documentElement.scrollWidth>innerWidth})''')
            assert geometry['sheet']['left'] >= geometry['preview']['right']
            assert abs(geometry['sheet']['top'] - geometry['preview']['top']) <= 1
            assert not geometry['overflow']
            assert not await handle.is_visible()
            await passed('short landscape preserves the original side-by-side design without adding a grip')

            await page.set_viewport_size({'width': 1440, 'height': 1000})
            await page.wait_for_function('document.querySelector("#sidebar-resizer").getAttribute("aria-orientation")==="vertical"')
            await page.evaluate('__sidebar.setSidebarCollapsed(false);__sidebar.setSidebarWidth(440)')
            rect = await handle.bounding_box()
            await page.mouse.move(rect['x'] + rect['width'] / 2, rect['y'] + rect['height'] / 2)
            await page.mouse.down()
            await page.mouse.move(rect['x'] + rect['width'] / 2 - 90, rect['y'] + rect['height'] / 2, steps=8)
            await page.mouse.up()
            assert await page.evaluate('__sidebar.sidebar.width') == 530
            assert await page.locator('.sidebar-resize-shield').count() == 0
            await passed('desktop still resizes horizontally by mouse')

            for width, view_height in [(320, 568), (768, 1024), (860, 800), (861, 800)]:
                await page.set_viewport_size({'width': width, 'height': view_height})
                axis = 'horizontal' if width <= 860 else 'vertical'
                await page.wait_for_function('(axis)=>document.querySelector("#sidebar-resizer").getAttribute("aria-orientation")===axis', arg=axis)
                assert not await page.evaluate('document.documentElement.scrollWidth>innerWidth')
                assert await handle.is_visible(), f'handle hidden at {width}x{view_height}'
                if width <= 860:
                    assert await page.evaluate('__sidebar.sidebar.height<=__sidebar.sidebarHeightBounds().max')
            await passed('320px phone, tablet and exact 860/861px breakpoint remain usable without horizontal overflow')

            await page.set_viewport_size({'width': 390, 'height': 844})
            await page.wait_for_function('document.querySelector("#sidebar-resizer").getAttribute("aria-orientation")==="horizontal"')
            assert abs(await height() - 420) <= 2
            assert await page.evaluate('localStorage.getItem("ed-sidebar-width")') == '530'
            assert await page.evaluate('JSON.stringify(__core.ED.state)') == initial_state
            assert not errors, errors
            assert not writes, writes
            await passed('mobile and desktop preferences stay separate; theme state untouched and no HTTP writes or JS errors')
        finally:
            await browser.close()
    if args.output_dir:
        Path(args.output_dir).joinpath('sidebar-browser-results.json').write_text(json.dumps(results, ensure_ascii=False, indent=2))
    print(json.dumps({'passed': len(results), 'httpWrites': len(writes)}), flush=True)

if __name__ == '__main__':
    asyncio.run(main())
