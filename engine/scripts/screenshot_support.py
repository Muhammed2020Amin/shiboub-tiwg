"""Pure planning, identity and file-safety policies for screenshots/album. No import-time I/O."""
import json
from collections import Counter
import re
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

ENGINE_LOCALES = set('ar bg bn cs da de el en es et fa fi fr ga he hi hr hu hy ind it ja ko lv ms mt nl pl pt ro ru sl sq sv tl tr uk ur zh'.split())
PRIVATE_PAGES = {'cart', 'orders', 'wishlist', 'profile', 'notifications', 'wallet', 'thankyou', 'checkout', 'order-detail', 'login-modal', 'login-otp'}
PRIVATE_API = re.compile(r'^/(?:cart|carts|checkout|auth|profile|orders|reorder|wishlist|products/favorites|notifications|wallet|balance|account)(?:/|$)')


class SafetyError(RuntimeError):
    pass


def base_url(value):
    url = urlsplit(value)
    if url.scheme not in {'http', 'https'} or not url.hostname or url.username or url.password or url.query or url.fragment or url.path not in {'', '/'}:
        raise SafetyError('Base URL must be a plain http(s) origin without credentials, path or query')
    return urlunsplit((url.scheme, url.netloc, '', '', ''))


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise SafetyError('Refusing an API redirect; use the actual Studio base URL')


class Studio:
    def __init__(self, base, allow_live=False):
        self.base = base_url(base)
        self.opener = build_opener(NoRedirect())
        self.initial = self.read('/api-studio/status', pinned=False)
        if not re.fullmatch(r'\d{1,20}', str(self.initial.get('store_id') or '')) or self.initial.get('configuration_required'):
            raise SafetyError('Configure the selected store in /editor first; no store or mode was changed')
        if self.initial.get('mode') not in {'mock', 'live', 'record'}:
            raise SafetyError('Unknown Studio mode')
        if self.initial['mode'] != 'mock' and not allow_live:
            raise SafetyError('Non-mock capture requires --allow-live (read-only browser policy; record may save public fixtures). No configuration was changed')
        self.store_id, self.mode = str(self.initial['store_id']), self.initial['mode']

    def read(self, route, pinned=True):
        if not route.startswith('/') or route.startswith('//'):
            raise SafetyError('API route must be local')
        headers = {'accept': 'application/json'}
        if pinned:
            headers['x-studio-store'] = self.store_id
        with self.opener.open(Request(self.base + route, headers=headers), timeout=60) as response:
            return json.load(response)

    def assert_current(self):
        now = self.read('/api-studio/status')
        if str(now.get('store_id')) != self.store_id or now.get('mode') != self.mode:
            raise SafetyError('Selected store or mode changed during capture; stopping rather than mixing stores')


def languages(info, requested=None):
    details = info.get('language_details', [])
    available = [row['code'] for row in details if row.get('supported') is True and row.get('code') in ENGINE_LOCALES]
    available = list(dict.fromkeys(available))
    warnings = [{'code': 'UNSUPPORTED_LANGUAGE', 'lang': row.get('code')} for row in details if not row.get('supported')]
    if not available:
        if info.get('languages_available'):
            raise SafetyError('No enabled store language is supported by the installed engine')
        available = ['ar']  # Documented engine fallback; never represented as merchant metadata.
        warnings.append({'code': 'LANGUAGES_UNAVAILABLE', 'message': 'Using the engine fallback ar; merchant languages were unavailable'})
    chosen = list(dict.fromkeys(requested or available))
    if any(lang not in available for lang in chosen):
        raise SafetyError('Requested language is not enabled/supported for this selected store')
    return chosen, warnings


def safe_path(value, lang=None):
    if not isinstance(value, str) or not value.startswith('/') or value.startswith('//') or re.search(r'[\\\x00-\x20\x7f]', value):
        raise SafetyError('Unsafe discovered route')
    url = urlsplit(value)
    decoded = unquote(url.path)
    if url.scheme or url.netloc or re.search(r'[\\\x00-\x20\x7f]', decoded) or '//' in decoded or any(part in {'.', '..'} for part in decoded.split('/')):
        raise SafetyError('Unsafe discovered route encoding')
    route = re.sub(r'^/dev-[a-z0-9]+(?=/|$)', '', decoded, flags=re.I)
    parts = route.strip('/').split('/')
    if parts[0] not in ENGINE_LOCALES or lang and parts[0] != lang:
        raise SafetyError('Discovered route has an unexpected language')
    tail = '/' + '/'.join(parts[1:])
    if re.match(r'^/(?:api[^/]*|__[^/]*|store|editor|@[^/]*|assets|node_modules)(?:/|$)', tail, re.I):
        raise SafetyError('Management/API routes cannot be screenshot targets')
    if re.match(r'^/(?:account|cart|checkout|thankyou|auth)(?:/|$)', tail):
        raise SafetyError('Customer routes require a separate authorized scenario and are not captured')
    return urlunsplit(('', '', url.path, url.query, ''))


def route_plan(plans, store_id, mode, chosen=None):
    captures, skipped, seen = [], [], set()
    allowed = set(chosen.split(',')) if chosen else None
    known = {page['key'] for plan in plans for group in plan['groups'] for page in group['pages']}
    if allowed and not allowed <= known:
        raise SafetyError('Unknown requested page keys: ' + ', '.join(sorted(allowed - known)))
    for plan in plans:
        if str(plan.get('store_id')) != store_id or plan.get('mode') != mode:
            raise SafetyError('Preview plan identity does not match the selected store/mode')
        lang = plan['lang']
        if lang not in ENGINE_LOCALES:
            raise SafetyError('Invalid plan language')
        for group in plan['groups']:
            for item in group['pages']:
                key = item['key']
                if allowed and key not in allowed:
                    continue
                if key in PRIVATE_PAGES:
                    skipped.append({'key': key, 'lang': lang, 'reason': 'No login, customer state, payment submission or order creation is performed by this read-only tool'})
                    continue
                if item.get('disabled') or not item.get('path'):
                    skipped.append({'key': key, 'lang': lang, 'reason': item.get('reason') or 'No sample in selected store'})
                    continue
                raw = item['path']
                if not isinstance(raw, str) or not raw.startswith('/') or raw.startswith('//'):
                    raise SafetyError('Invalid discovered relative page path')
                route = safe_path('/' + lang + (raw if raw != '/' else ''), lang)
                if route in seen:
                    continue
                seen.add(route)
                captures.append({'key': key, 'lang': lang, 'title': item.get('label') or key, 'url': route,
                                 'sample': item.get('sample'), 'expected_status': 404 if key == 'not-found' else 200})
    return captures, skipped


def verify_destination(requested, final, lang):
    safe_path(final, lang)
    source, target = urlsplit(requested), urlsplit(final)
    normalize = lambda value: re.sub(r'^/dev-[a-z0-9]+(?=/|$)', '', unquote(value), flags=re.I).rstrip('/')
    before, after = normalize(source.path), normalize(target.path)
    if before != after:
        left, right = before.split('/'), after.split('/')
        # Canonical entity slug redirects may change only the penultimate slug, never entity ID/type.
        if not (len(left) == len(right) and len(left) >= 4 and left[:-2] == right[:-2]
                and left[-1] == right[-1] and re.fullmatch(r'(?:p|c|a-|page-)\d+', left[-1])):
            raise SafetyError('Unexpected redirect to a different page; refusing a false successful screenshot')
    if Counter(parse_qsl(source.query, keep_blank_values=True)) - Counter(parse_qsl(target.query, keep_blank_values=True)):
        raise SafetyError('Redirect lost requested query parameters')


def public_static_request(url, method, resource_type):
    if method != 'GET':
        return False
    if resource_type in {'image', 'font', 'stylesheet', 'script', 'media'}:
        return True
    target = urlsplit(url)
    return target.scheme == 'https' and not target.username and not target.password and target.netloc == 'cdn.files.salla.network' \
        and bool(re.fullmatch(r'/translations/(?:common|\d+)/[a-z]{2,3}\.json', target.path))


def blocked_request(url, method, base):
    target, own = urlsplit(url), urlsplit(base)
    same = (target.scheme, target.netloc) == (own.scheme, own.netloc)
    path = target.path
    if not same:
        # Only non-mutating image/font/media resources are allowed by the browser caller.
        return 'external request'
    if method not in {'GET', 'HEAD', 'OPTIONS'}:
        return 'mutating request'
    if path.startswith('/store/v1') and PRIVATE_API.match(path[len('/store/v1'):]):
        return 'customer API disabled'
    if re.match(r'^/(?:__studio/(?:accounts|checkout)|accounts|account)(?:/|$)', path):
        return 'customer page disabled'
    if path.startswith('/api-studio/') and path not in {'/api-studio/status', '/api-studio/sync'}:
        return 'management action/diagnostic disabled'
    return None


def safe_image(directory, name):
    if not isinstance(name, str) or Path(name).name != name or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]*\.(?:png|jpg|jpeg)', name):
        raise SafetyError('Unsafe screenshot filename in manifest')
    root = Path(directory).resolve()
    image = (root / name).resolve()
    if image.parent != root:
        raise SafetyError('Screenshot symlink escapes album directory')
    return image


def atomic_json(file, body):
    file = Path(file)
    temporary = file.with_suffix(file.suffix + '.tmp')
    try:
        temporary.write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding='utf-8')
        temporary.replace(file)
    finally:
        temporary.unlink(missing_ok=True)
