#!/usr/bin/env python3
"""Selected-store read-only screenshots. No demo IDs, login, carts, checkout or orders are created.

python3 scripts/screenshots.py --out ./screenshots-run [--base-url http://localhost:5180]
Non-mock modes require --allow-live. --editor-only starts a NEW manifest, never merges old stores.
"""
import argparse
import hashlib
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode, urlsplit

os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', os.path.expanduser('~/.cache/ms-playwright'))
from screenshot_support import Studio, SafetyError, languages, route_plan, safe_path, verify_destination, public_static_request, blocked_request, atomic_json


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-url', default='http://localhost:5180')
    parser.add_argument('--out', default='./screenshots-' + datetime.now().strftime('%Y%m%d-%H%M%S'))
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument('--editor-only', action='store_true')
    scope.add_argument('--storefront-only', action='store_true')
    parser.add_argument('--editor-panels-only', action='store_true', help='Explicitly omit/label storefront iframe, useful on low-memory systems')
    parser.add_argument('--allow-live', action='store_true', help='Allow public read-only GETs in live/record; no auth/customer actions')
    parser.add_argument('--lang', action='append', help='Enabled store language; repeat to select several (default: all supported enabled languages)')
    parser.add_argument('--pages', help='Comma-separated discovered page keys to capture; editor navigation still uses the actual page catalog')
    parser.add_argument('--no-mobile', action='store_true')
    parser.add_argument('--viewport-only', action='store_true')
    parser.add_argument('--max-shots', type=int, default=100)
    parser.add_argument('--timeout', type=int, default=90000, help='Per readiness/navigation wait in milliseconds, 1000–180000')
    result = parser.parse_args()
    if not 1 <= result.max_shots <= 500 or not 1000 <= result.timeout <= 180000:
        parser.error('Invalid capture/wait safety limit')
    return result


class Capture:
    def __init__(self, args):
        self.args = args
        self.studio = Studio(args.base_url, args.allow_live)
        self.studio.assert_current()
        info = self.studio.read('/api-editor/store-info')
        if str(info.get('store_id')) != self.studio.store_id:
            raise SafetyError('Store metadata belongs to another store')
        self.langs, warnings = languages(info, args.lang)
        self.plans = [self.studio.read('/api-editor/pages?' + urlencode({'lang': lang})) for lang in self.langs]
        self.routes, skipped = route_plan(self.plans, self.studio.store_id, self.studio.mode, args.pages)
        self.studio.assert_current()
        self.output = Path(args.out).expanduser().resolve()
        if self.output.exists() and any(self.output.iterdir()):
            raise SafetyError('Output directory must be empty; existing screenshots/manifests are never removed or mixed')
        self.output.mkdir(parents=True, exist_ok=True)
        self.manifest = {'version': 2, 'store_id': self.studio.store_id, 'store_name': info.get('name') or '',
                         'mode': self.studio.mode, 'base_url': self.studio.base, 'taken_at': datetime.now(timezone.utc).isoformat(),
                         'languages': self.langs, 'language_metadata_available': bool(info.get('languages_available')),
                         'scope': 'editor-only' if args.editor_only else 'storefront-only' if args.storefront_only else 'public-and-editor',
                         'read_only': True, 'customer_scenarios': 'not performed; no login, cart population, checkout submission or order export',
                         'editor_languages': [] if args.storefront_only else [self.langs[0]],
                         'editor_preview': 'not captured (storefront-only)' if args.storefront_only else 'omitted and labeled' if args.editor_panels_only else 'included when captured',
                         'shots': [], 'skipped': skipped, 'warnings': warnings, 'blocked_requests': [], 'errors': [], 'state': 'running'}
        self.page_errors = []
        self.saved_before = self.saved_hash()
        self.manifest['saved_state_sha256_before'] = self.saved_before
        self.persist()

    def saved_hash(self):
        self.studio.assert_current()
        state = self.studio.read('/api-editor/state')
        if str(state.get('store_id')) != self.studio.store_id:
            raise SafetyError('Saved state context mismatch')
        return hashlib.sha256(json.dumps(state['saved'], ensure_ascii=False, sort_keys=True).encode()).hexdigest()

    def persist(self):
        atomic_json(self.output / 'manifest.json', self.manifest)

    def skip(self, key, reason, lang=None):
        self.manifest['skipped'].append({'key': key, 'lang': lang, 'reason': reason})

    def context(self, browser, mobile=False, editor=False):
        context = browser.new_context(viewport={'width': 390 if mobile else 1600 if editor else 1440, 'height': 844 if mobile else 1000 if editor else 900},
                                      device_scale_factor=1, is_mobile=mobile, has_touch=mobile, service_workers='block')
        context.set_default_timeout(self.args.timeout)
        context.on('page', lambda page: page.on('pageerror', lambda error: self.page_errors.append(str(error)[:500])))

        def guard(route):
            req = route.request
            reason = blocked_request(req.url, req.method, self.studio.base)
            own = urlsplit(req.url).netloc == urlsplit(self.studio.base).netloc and urlsplit(req.url).scheme == urlsplit(self.studio.base).scheme
            if reason == 'external request' and public_static_request(req.url, req.method, req.resource_type):
                return route.continue_()
            if editor and self.args.editor_panels_only and req.is_navigation_request() and req.frame.parent_frame is not None:
                return route.abort()
            if reason:
                # Queries may contain private values. Logs retain paths only, never tokens/bodies.
                row = {'method': req.method, 'path': urlsplit(req.url).path, 'reason': reason}
                if row not in self.manifest['blocked_requests'] and len(self.manifest['blocked_requests']) < 500:
                    self.manifest['blocked_requests'].append(row)
                return route.abort()
            if req.is_navigation_request() and urlsplit(req.url).path not in {'/editor', '/editor/'}:
                try:
                    target = urlsplit(req.url)
                    safe_path(target.path + ('?' + target.query if target.query else ''))
                except SafetyError:
                    return route.abort()
            if own and req.method in {'GET', 'HEAD'} and urlsplit(req.url).path.startswith(('/store/v1', '/api-editor/')):
                return route.continue_(headers={**req.headers, 'x-studio-store': self.studio.store_id})
            return route.continue_()
        context.route('**/*', guard)
        return context

    def shot(self, page, key, title, action=None, lang=None, expected=200, full=False, extra=None):
        if len(self.manifest['shots']) >= self.args.max_shots:
            self.skip(key, 'Capture safety limit reached', lang); return False
        self.studio.assert_current()
        mark = len(self.page_errors)
        row = {'key': key, 'title': title, 'lang': lang, 'url': None, 'status': None, 'outcome': 'failed', **(extra or {})}
        file = None
        try:
            response = action() if action else None
            if response is not None:
                row['status'] = response.status
            final = urlsplit(page.url)
            if (final.scheme, final.netloc) != (urlsplit(self.studio.base).scheme, urlsplit(self.studio.base).netloc):
                raise SafetyError('Screenshot navigated outside the selected Studio origin')
            row['url'] = final.path + ('?' + final.query if final.query else '')
            if response is not None and response.status != expected:
                raise RuntimeError(f'Expected HTTP {expected}, received {response.status}')
            if final.path not in {'/editor', '/editor/'}:
                safe_path(row['url'], lang)
                if row.get('requested_url'):
                    try: verify_destination(row['requested_url'], row['url'], lang)
                    except SafetyError as error: raise RuntimeError(str(error)) from error
                if expected != 404:
                    page.wait_for_function("id=>window.salla?.status==='ready' && String(window.salla.config.get('store.id'))===id && window.__STUDIO_ROUTER_LIFECYCLE__?.status==='ready'", arg=self.studio.store_id, timeout=self.args.timeout)
            if full:
                for y in range(0, 18000, 700):
                    height = page.evaluate('document.documentElement.scrollHeight')
                    if y > height:
                        break
                    page.evaluate('(y)=>window.scrollTo(0,y)', y); page.wait_for_timeout(100)
                row['full_page_truncated'] = page.evaluate('document.documentElement.scrollHeight') > 20000
                if row['full_page_truncated']:
                    raise RuntimeError('Page exceeds 20000px safety limit; use --viewport-only')
                page.evaluate('window.scrollTo(0,0)')
            page.wait_for_timeout(400)
            if len(self.page_errors) > mark:
                row['page_errors'] = self.page_errors[mark:]
                raise RuntimeError('JavaScript page error during capture')
            self.studio.assert_current()
            slug = re.sub(r'[^a-zA-Z0-9_-]', '-', f'{key}-{lang or "ui"}')
            file = self.output / f'{len(self.manifest["shots"]) + 1:03d}-{slug}.png'
            page.screenshot(path=str(file), full_page=full, timeout=self.args.timeout)
            self.studio.assert_current()
            row.update(file=file.name, outcome='expected-not-found' if expected == 404 else 'success')
        except SafetyError:
            if file: file.unlink(missing_ok=True)
            raise
        except Exception as error:
            row['error'] = str(error)[:800]
            self.manifest['errors'].append({'key': key, 'lang': lang, 'error': row['error']})
        self.manifest['shots'].append(row); self.persist()
        print(f'{row["outcome"]}: {key} {lang or ""} {row.get("error", "")}', flush=True)
        return row['outcome'] != 'failed'

    def public_shots(self, browser):
        for mobile in ([False] if self.args.no_mobile else [False, True]):
            rows = self.routes if not mobile else [row for row in self.routes if row['key'] in {'home', 'product'}]
            context = self.context(browser, mobile=mobile)
            try:
                page = context.new_page()
                for row in rows:
                    url = row['url']
                    self.shot(page, ('mobile-' if mobile else '') + row['key'], row['title'] + (' — جوال' if mobile else ''),
                              action=lambda url=url: page.goto(self.studio.base + url, wait_until='domcontentloaded', timeout=self.args.timeout),
                              lang=row['lang'], expected=row['expected_status'], full=not self.args.viewport_only, extra={'sample': row.get('sample'), 'requested_url': url, 'viewport': 'mobile' if mobile else 'desktop'})
            finally:
                context.close()

    def editor_shots(self, browser):
        context = self.context(browser, editor=True)
        try:
            page = context.new_page()
            page.goto(self.studio.base + '/editor/?' + urlencode({'path': '/' + self.langs[0]}), wait_until='domcontentloaded', timeout=self.args.timeout)
            page.evaluate("async()=>{window.__CAPTURE_CORE__=await import('/editor/js/core.js')}")
            page.wait_for_function("({id,lang})=>window.__CAPTURE_CORE__.ED.storeId===id && window.__CAPTURE_CORE__.ED.status?.store_id===id && window.__CAPTURE_CORE__.ED.lang===lang", arg={'id': self.studio.store_id, 'lang': self.langs[0]}, timeout=self.args.timeout)
            if self.args.editor_panels_only:
                page.evaluate("""()=>{const frame=document.querySelector('#preview-frame-wrap');const note=document.createElement('div');note.textContent='معاينة المتجر مستبعدة عمدًا — لقطة لوحات المحرر فقط';note.style.cssText='position:absolute;inset:0;display:grid;place-items:center;background:#18212b;color:white;z-index:100;text-align:center;padding:24px';frame.style.position='relative';frame.append(note)}""")
            else:
                page.wait_for_function("id=>{const w=document.querySelector('#preview-frame')?.contentWindow;return w?.salla?.status==='ready' && String(w.salla.config.get('store.id'))===id && w.__STUDIO_ROUTER_LIFECYCLE__?.status==='ready'}", arg=self.studio.store_id, timeout=self.args.timeout)
            ui = lambda key, title, action=None: self.shot(page, 'editor-' + key, title, action, lang=self.langs[0], extra={'capture_scope': 'panels-only' if self.args.editor_panels_only else 'editor-with-preview'})
            ui('home', 'المحرر — عناصر الرئيسية')
            if page.locator('#home-elements .el-act--edit').count():
                def component():
                    page.locator('#home-elements .el-act--edit').first.click(); page.wait_for_selector('#ce-body .setting-row')
                ui('component', 'المحرر — حقول مكوّن متاح', component)
                page.click('#btn-ce-back')
            else:
                self.skip('editor-component', 'No editable component exists in the selected store; no component was created')
            ui('library', 'المحرر — مكتبة المكوّنات', lambda: page.click('#btn-add-element'))
            page.click('#btn-close-library')
            ui('pages', 'المحرر — قائمة الصفحات المكتشفة', lambda: page.click('#pages-dd-btn'))
            page.click('#pages-dd-btn')
            for key, title in [('design', 'خيارات التصميم'), ('menus', 'قوائم المتجر'), ('preferences', 'إعدادات المعاينة ولغات المتجر')]:
                ui(key, 'المحرر — ' + title, lambda key=key: page.click(f'.etab[data-tab="{key}"]'))
            self.skip('editor-states', 'Simulation/customer summaries are not captured for privacy')
            def connection():
                page.click('#btn-api')
                page.wait_for_function("()=>!document.querySelector('#api-status').textContent.includes('جارٍ قراءة الاتصال')")
            ui('api', 'المحرر — مصدر البيانات المختار (دون تغيير أو مزامنة)', connection)
            page.click('#api-close')
            ui('mobile', 'المحرر — مقاس الجوال', lambda: page.click('#device-switch [data-device="mobile"]'))
            page.click('#device-switch [data-device="desktop"]')
        finally:
            context.close()

    def run(self):
        from playwright.sync_api import sync_playwright
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(args=['--no-sandbox', '--disable-gpu', '--disable-extensions', '--renderer-process-limit=2', '--js-flags=--max-old-space-size=384'])
                try:
                    if not self.args.editor_only: self.public_shots(browser)
                    if not self.args.storefront_only: self.editor_shots(browser)
                finally:
                    browser.close()
            after = self.saved_hash()
            self.manifest['saved_state_sha256_after'] = after
            if after != self.saved_before:
                raise SafetyError('Saved editor state changed during capture; original was not overwritten/restored by this tool')
            if self.page_errors:
                self.manifest['errors'].append({'source': 'javascript', 'error': 'Page errors occurred during the run', 'details': self.page_errors})
        except (Exception, KeyboardInterrupt) as error:
            self.manifest['errors'].append({'source': 'capture', 'error': str(error)[:800] or type(error).__name__})
        finally:
            success = sum(row['outcome'] != 'failed' for row in self.manifest['shots'])
            if not success and not self.manifest['errors']:
                self.manifest['errors'].append({'source': 'capture', 'error': 'No eligible screenshot was produced; review filters and coverage exclusions'})
            self.manifest['state'] = 'failed' if not success else 'partial' if self.manifest['errors'] else 'done'
            self.manifest['finished_at'] = datetime.now(timezone.utc).isoformat()
            self.persist()
        print(f'{self.manifest["state"]}: {self.output / "manifest.json"}', flush=True)
        return 0 if self.manifest['state'] == 'done' else 2 if self.manifest['state'] == 'partial' else 1


def main():
    try:
        return Capture(arguments()).run()
    except Exception as error:
        print(f'Capture refused: {error}', file=sys.stderr); return 1


if __name__ == '__main__':
    sys.exit(main())
