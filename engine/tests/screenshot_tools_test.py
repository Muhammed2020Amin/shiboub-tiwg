"""Offline policy/album tests; browser/real-editor checks are run separately on a disposable Studio."""
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'
sys.path.insert(0, str(SCRIPTS))
from screenshot_support import SafetyError, base_url, safe_path, languages, route_plan, blocked_request, safe_image, atomic_json, Studio
spec = importlib.util.spec_from_file_location('album', SCRIPTS / 'make-album.py')
album = importlib.util.module_from_spec(spec)
spec.loader.exec_module(album)


def plan(store='222', mode='mock', lang='fr'):
    return {'store_id': store, 'mode': mode, 'lang': lang, 'groups': [{'pages': [
        {'key': 'home', 'path': '/', 'label': 'Accueil'},
        {'key': 'product', 'path': '/x/p24680', 'label': 'Produit', 'sample': {'id': '24680'}},
        {'key': 'category', 'path': '/x/c97531', 'label': 'Catégorie'},
        {'key': 'search', 'path': '/search?q=chaise%26table&tag=a&tag=b'},
        {'key': 'brand', 'path': None, 'disabled': True, 'reason': 'No brands'},
        {'key': 'cart', 'path': '/cart'}, {'key': 'orders', 'path': '/account/orders'},
        {'key': 'thankyou', 'path': None, 'disabled': True, 'reason': 'No authorized order'},
        {'key': 'not-found', 'path': '/not-present'},
    ]}]}


class ScreenshotPolicyTests(unittest.TestCase):
    def test_engine_locale_contract_matches_the_existing_shared_module(self):
        import ast
        import re
        from screenshot_support import ENGINE_LOCALES
        source = (SCRIPTS.parents[0] / 'client/locales.js').read_text()
        match = re.search(r'ENGINE_LOCALES = Object.freeze\((\[[^\]]+\])\)', source)
        self.assertIsNotNone(match)
        self.assertEqual(ENGINE_LOCALES, set(ast.literal_eval(match.group(1))))

    def test_base_url_is_single_origin_without_auth_or_redirect_alias(self):
        self.assertEqual(base_url('http://localhost:8899/'), 'http://localhost:8899')
        for value in ['file:///tmp', 'https://u:p@shop.test', 'https://shop.test/path', 'https://shop.test?token=x', '//shop.test']:
            with self.subTest(value=value), self.assertRaises(SafetyError): base_url(value)

    def test_languages_are_store_enabled_not_assumed_ar_en(self):
        info = {'languages_available': True, 'language_details': [{'code': 'fr', 'supported': True}, {'code': 'fa', 'supported': True}]}
        self.assertEqual(languages(info)[0], ['fr', 'fa'])
        self.assertEqual(languages(info, ['fa'])[0], ['fa'])
        with self.assertRaises(SafetyError): languages(info, ['en'])

    def test_missing_language_metadata_is_honest_fallback_not_fake_store_languages(self):
        result, warnings = languages({'languages_available': False})
        self.assertEqual(result, ['ar']); self.assertEqual(warnings[0]['code'], 'LANGUAGES_UNAVAILABLE')
        with self.assertRaises(SafetyError): languages({'languages_available': True, 'language_details': [{'code': 'zz', 'supported': False}]})

    def test_dynamic_discovery_uses_selected_ids_queries_and_language(self):
        captures, skipped = route_plan([plan()], '222', 'mock')
        self.assertIn('/fr/x/p24680', [row['url'] for row in captures])
        self.assertIn('/fr/x/c97531', [row['url'] for row in captures])
        self.assertIn('/fr/search?q=chaise%26table&tag=a&tag=b', [row['url'] for row in captures])
        self.assertEqual(next(row for row in captures if row['key'] == 'not-found')['expected_status'], 404)
        self.assertEqual(next(row for row in skipped if row['key'] == 'brand')['reason'], 'No brands')
        self.assertEqual(next(row for row in captures if row['key'] == 'product')['sample']['id'], '24680')

    def test_no_customer_scenarios_or_guessed_order_routes(self):
        captures, skipped = route_plan([plan()], '222', 'mock')
        self.assertTrue({'cart', 'orders', 'thankyou'} <= {row['key'] for row in skipped})
        self.assertFalse({'cart', 'orders', 'thankyou'} & {row['key'] for row in captures})

    def test_other_store_mode_bad_language_and_unknown_filter_fail_closed(self):
        for row in [plan(store='111'), plan(mode='live'), plan(lang='zz')]:
            with self.assertRaises(SafetyError): route_plan([row], '222', 'mock')
        with self.assertRaises(SafetyError): route_plan([plan()], '222', 'mock', 'imaginary')
        self.assertEqual([x['key'] for x in route_plan([plan()], '222', 'mock', 'product')[0]], ['product'])

    def test_unsafe_external_admin_encoded_traversal_and_customer_paths_rejected(self):
        for value in ['https://evil.test/fr', '//evil.test/fr', '/fr/../../api-studio/mode', '/fr/x%2f..%2f..%2feditor', '/fr/%61pi-studio/mode', '/fr/__studio/checkout', '/fr/a\\b', '/fr/cart', '/fr/account/orders', '/fr/thankyou/123', '/en/x/p3']:
            with self.subTest(value=value), self.assertRaises(SafetyError): safe_path(value, 'fr')
        self.assertEqual(safe_path('/fr/search?q=a%26b#reviews', 'fr'), '/fr/search?q=a%26b')

    def test_mutations_customer_reads_management_and_external_requests_are_blocked(self):
        base = 'http://localhost:8899'
        for path, method in [('/store/v1/cart/latest', 'GET'), ('/store/v1/products/favorites', 'GET'), ('/store/v1/products', 'POST'), ('/api-studio/mode', 'POST'), ('/api-studio/sync', 'POST'), ('/api-editor/save', 'POST'), ('/api-editor/preview-state', 'POST'), ('/api-studio/sim', 'GET'), ('/__studio/checkout', 'GET')]:
            self.assertIsNotNone(blocked_request(base + path, method, base), (path, method))
        self.assertIsNotNone(blocked_request('https://evil.test/collect', 'POST', base))
        self.assertIsNone(blocked_request(base + '/store/v1/products', 'GET', base))
        self.assertIsNone(blocked_request(base + '/api-studio/status', 'GET', base))

    def test_api_client_refuses_unconfigured_live_without_optin_and_changed_context(self):
        with patch.object(Studio, 'read', return_value={'store_id': None, 'mode': 'mock', 'configuration_required': True}):
            with self.assertRaises(SafetyError): Studio('http://localhost:8899')
        with patch.object(Studio, 'read', return_value={'store_id': '222', 'mode': 'live'}):
            with self.assertRaises(SafetyError): Studio('http://localhost:8899')
            api = Studio('http://localhost:8899', allow_live=True)
            self.assertEqual(api.store_id, '222')
        with patch.object(api, 'read', return_value={'store_id': '111', 'mode': 'live'}):
            with self.assertRaises(SafetyError): api.assert_current()
        with patch.object(api, 'read', return_value={'store_id': '222', 'mode': 'mock'}):
            with self.assertRaises(SafetyError): api.assert_current()

    def test_safe_output_images_and_atomic_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); image = root / '001-product-fr.png'; image.write_bytes(b'png')
            self.assertEqual(safe_image(root, image.name), image)
            for value in ['../outside.png', '/tmp/out.png', 'https://x/a.png', 'x.png" onerror="x', 'manifest.json']:
                with self.assertRaises(SafetyError): safe_image(root, value)
            outside = root.parent / 'outside-test.png'
            (root / 'link.png').symlink_to(outside)
            with self.assertRaises(SafetyError): safe_image(root, 'link.png')
            atomic_json(root / 'manifest.json', {'store_id': '222', 'shots': []})
            self.assertEqual(json.loads((root / 'manifest.json').read_text())['store_id'], '222')
            self.assertFalse((root / 'manifest.json.tmp').exists())


@unittest.skipUnless(importlib.util.find_spec('PIL'), 'Pillow is optional until album generation')
class AlbumTests(unittest.TestCase):
    def test_album_identity_modes_escaping_coverage_and_embedded_images(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as directory:
            Image.new('RGB', (390, 844), 'white').save(Path(directory) / '001-home-fr.png')
            body, count = album.album_document(directory, {'version': 2, 'read_only': True, 'store_id': '222', 'store_name': '<script>merchant</script>', 'mode': 'mock', 'languages': ['fr', 'fa'], 'state': 'partial', 'shots': [{'file': '001-home-fr.png', 'url': '/fr?x=<tag>', 'title': '<img onerror=x>', 'status': 200, 'outcome': 'success'}, {'key': 'missing', 'error': 'HTTP 403', 'outcome': 'failed'}], 'skipped': [{'key': 'checkout', 'reason': 'not performed'}]})
            self.assertEqual(count, 2)
            self.assertIn('222', body); self.assertIn('fr, fa', body)
            self.assertIn('&lt;script&gt;merchant&lt;/script&gt;', body); self.assertNotIn('<script>', body)
            self.assertIn('data:image/jpeg;base64,', body); self.assertNotIn('file://', body)
            self.assertIn('partial', body); self.assertIn('HTTP 403', body); self.assertIn('checkout', body)
            self.assertNotIn('1510890315', body); self.assertNotIn('rimal', body)

    def test_legacy_manifest_never_invents_identity_or_live_safety(self):
        body, count = album.album_document('.', {'mode': 'live', 'shots': []})
        self.assertEqual(count, 0); self.assertIn('غير مسجّل', body); self.assertIn('بيان قديم', body)
        self.assertNotIn('قراءة فقط، دون دخول', body)

    def test_album_refuses_path_escape_missing_file_and_excess_pages(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as directory:
            for file in ['../private.png', 'missing.png']:
                with self.assertRaises((SafetyError, FileNotFoundError)):
                    album.album_document(directory, {'shots': [{'file': file}]})
            Image.new('RGB', (100, 1000), 'white').save(Path(directory) / 'long.png')
            with self.assertRaises(SafetyError): album.album_document(directory, {'shots': [{'file': 'long.png'}]}, max_pages=1)

class RedirectAndResourceTests(unittest.TestCase):
    def test_public_redirect_must_preserve_page_identity_locale_and_all_query_values(self):
        from screenshot_support import verify_destination
        verify_destination('/fr/x/p24680?a=1&filter=a&filter=b', '/dev-selected/fr/canonical/p24680?filter=b&filter=a&a=1', 'fr')
        verify_destination('/fr', '/dev-selected/fr/', 'fr')
        for final in ['/fr', '/fr/other/p999', '/fr/search?a=1', '/en/x/p24680', '/fr/x/p24680?filter=a']:
            with self.subTest(final=final), self.assertRaises(SafetyError):
                verify_destination('/fr/x/p24680?filter=a&filter=b', final, 'fr')

    def test_only_static_external_resources_and_exact_public_translation_files_are_allowed(self):
        from screenshot_support import public_static_request
        self.assertTrue(public_static_request('https://cdn.files.salla.network/translations/common/fr.json', 'GET', 'fetch'))
        self.assertTrue(public_static_request('https://cdn.example.test/photo.png', 'GET', 'image'))
        for url, method, kind in [('https://evil.test/translations/common/fr.json', 'GET', 'fetch'), ('https://cdn.files.salla.network/account', 'GET', 'fetch'), ('https://cdn.example.test/photo.png', 'POST', 'image'), ('https://cdn.example.test/login', 'GET', 'document')]:
            self.assertFalse(public_static_request(url, method, kind))


if __name__ == '__main__':
    unittest.main()
