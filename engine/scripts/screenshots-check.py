#!/usr/bin/env python3
"""End-to-end offline browser checks against synthetic HTTP only, never a real Studio/store."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

SCRIPTS = Path(__file__).resolve().parent


def run_case(directory, scenario):
    status_count = 0
    writes, customer_reads, requested = [], [], []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def send(self, data, status=200, content_type='application/json'):
            body = json.dumps(data, ensure_ascii=False).encode() if content_type == 'application/json' else data.encode()
            self.send_response(status); self.send_header('content-type', content_type); self.send_header('content-length', str(len(body)))
            self.end_headers(); self.wfile.write(body)

        def do_POST(self):
            writes.append(self.path)
            self.send({'error': 'Writes must be blocked in browser'}, 405)

        def do_GET(self):
            nonlocal status_count
            route = urlsplit(self.path).path
            if route == '/api-studio/status':
                status_count += 1
                store = '999' if scenario == 'context-change' and status_count >= 9 else '222'
                return self.send({'store_id': store, 'mode': 'mock', 'configuration_required': False})
            if route == '/api-editor/store-info':
                return self.send({'store_id': '222', 'name': 'Synthetic <merchant>', 'languages_available': True, 'language_details': [{'code': 'fr', 'supported': True}]})
            if route == '/api-editor/state':
                return self.send({'store_id': '222', 'saved': {'state': {'store': {'name': 'Unchanged'}}}})
            if route == '/api-editor/pages':
                return self.send({'store_id': '222', 'mode': 'mock', 'lang': 'fr', 'groups': [{'pages': [
                    {'key': 'home', 'path': '/', 'label': 'Synthetic home'},
                    {'key': 'product', 'path': '/x/p24680', 'sample': {'id': '24680'}, 'label': 'Discovered product'},
                    {'key': 'not-found', 'path': '/not-present', 'label': 'Expected 404'},
                    {'key': 'thankyou', 'disabled': True, 'path': None, 'reason': 'No authorized order'},
                    {'key': 'brand', 'disabled': True, 'path': None, 'reason': 'No sample'},
                ]}]})
            if route.startswith('/store/v1/'):
                customer_reads.append(route); return self.send({'error': 'Must be blocked'}, 403)
            requested.append(self.path)
            status = 404 if route == '/fr/not-present' else 403 if scenario == 'partial' and route.endswith('p24680') else 200
            return self.send('''<!doctype html><html><meta charset="utf-8"><title>Synthetic selected store</title>
<body><h1>Store 222 · French sample</h1><p>Private customer scenarios are deliberately excluded.</p><script>
window.salla={status:'ready',config:{get:(key)=>key==='store.id'?'222':null}};
window.__STUDIO_ROUTER_LIFECYCLE__={status:'ready'};
fetch('/store/v1/cart/latest').catch(()=>{});fetch('/store/v1/cart',{method:'POST',body:'{}'}).catch(()=>{});
fetch('/api-studio/mode',{method:'POST',body:'{}'}).catch(()=>{});
</script></body></html>''', status, 'text/html')

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    output = Path(directory) / scenario
    try:
        result = subprocess.run([sys.executable, str(SCRIPTS / 'screenshots.py'), '--base-url', f'http://localhost:{server.server_port}',
                                 '--out', str(output), '--storefront-only', '--viewport-only', '--no-mobile', '--timeout', '10000'],
                                capture_output=True, text=True, timeout=90)
        manifest = json.loads((output / 'manifest.json').read_text())
        expected = 'done' if scenario == 'success' else 'partial'
        assert manifest['state'] == expected, (result.stdout, result.stderr, manifest)
        assert result.returncode == (0 if expected == 'done' else 2), result.stderr
        assert not writes and not customer_reads, (writes, customer_reads)
        assert '/fr/x/p24680' in requested or scenario == 'context-change'
        assert {'thankyou', 'brand'} <= {row['key'] for row in manifest['skipped']}
        assert any(row['path'] == '/store/v1/cart/latest' for row in manifest['blocked_requests'])
        if scenario == 'context-change':
            assert len(list(output.glob('*.png'))) == 1
            assert any('changed' in row['error'] for row in manifest['errors'])
        elif scenario == 'partial':
            failed = next(row for row in manifest['shots'] if row['key'] == 'product')
            assert failed['status'] == 403 and failed['outcome'] == 'failed' and not failed.get('file')
        else:
            assert len(list(output.glob('*.png'))) == 3
            assert next(row for row in manifest['shots'] if row['key'] == 'not-found')['outcome'] == 'expected-not-found'
            assert manifest['languages'] == ['fr'] and manifest['store_id'] == '222'
            refusal = subprocess.run([sys.executable, str(SCRIPTS / 'screenshots.py'), '--base-url', f'http://localhost:{server.server_port}',
                                      '--out', str(output), '--storefront-only'], capture_output=True, text=True, timeout=15)
            assert refusal.returncode == 1 and 'must be empty' in refusal.stderr
        return {'scenario': scenario, 'state': manifest['state'], 'shots': len(manifest['shots']), 'customer_reads': customer_reads, 'writes': writes}
    finally:
        server.shutdown(); server.server_close(); thread.join(timeout=5)


def main():
    with tempfile.TemporaryDirectory(prefix='screenshots-browser-') as directory:
        results = [run_case(directory, scenario) for scenario in ['success', 'partial', 'context-change']]
        pdf = subprocess.run([sys.executable, str(SCRIPTS / 'make-album.py'), '--dir', str(Path(directory) / 'success')], capture_output=True, text=True, timeout=90)
        assert pdf.returncode == 0, (pdf.stdout, pdf.stderr)
        output = Path(directory) / 'success/album.pdf'
        assert output.read_bytes().startswith(b'%PDF-') and output.stat().st_size > 10000
        results.append({'scenario': 'offline_pdf_from_manifest', 'pdf_created': True})
        print(json.dumps({'cases': results, 'real_studio_contacted': False}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
