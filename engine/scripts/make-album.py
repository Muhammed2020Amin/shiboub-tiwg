#!/usr/bin/env python3
"""Build a truthful, self-contained PDF from a screenshot manifest. No Studio/network access.

python3 scripts/make-album.py --dir ./screenshots-run
Legacy manifests without store identity are labeled unknown; metadata is never guessed.
"""
import argparse
import base64
import html
import io
import json
import os
from pathlib import Path
import tempfile

os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', os.path.expanduser('~/.cache/ms-playwright'))
from screenshot_support import SafetyError, safe_image


def esc(value):
    return html.escape(str(value if value is not None else 'غير مسجّل'), quote=True)


def album_document(directory, manifest, max_pages=300):
    from PIL import Image
    if not isinstance(manifest, dict) or not isinstance(manifest.get('shots'), list):
        raise SafetyError('Invalid screenshot manifest')
    pages, toc, failures = [], [], []
    for number, shot in enumerate(manifest['shots'], 1):
        if not isinstance(shot, dict):
            raise SafetyError('Invalid screenshot entry')
        title, url = esc(shot.get('title', shot.get('key', 'لقطة'))), esc(shot.get('url'))
        status = esc(shot.get('status'))
        outcome = esc(shot.get('outcome', 'غير مسجّل — بيان قديم'))
        if not shot.get('file'):
            failures.append(f'<li>{title}: {esc(shot.get("error", "لا يوجد ملف لقطة"))}</li>')
            toc.append(f'<tr><td>{number}</td><td>{title}</td><td dir="ltr">{url}</td><td>{status}</td><td>{outcome}</td></tr>')
            continue
        filename = safe_image(directory, shot['file'])
        with Image.open(filename) as original:
            if original.width * original.height > 60_000_000:
                raise SafetyError('Screenshot exceeds 60 megapixel album safety limit')
            original.load()
            width = min(1240, original.width)
            image = original.convert('RGB').resize((width, round(original.height * width / original.width)), Image.Resampling.LANCZOS)
        height = max(1, int(width * 1.30))
        count = max(1, (image.height + height - 1) // height)
        if len(pages) + count > max_pages:
            raise SafetyError('Album page safety limit reached; use a smaller screenshot selection')
        toc.append(f'<tr><td>{number}</td><td>{title}</td><td dir="ltr">{url}</td><td>{status}</td><td>{outcome} · {count}</td></tr>')
        for index in range(count):
            with io.BytesIO() as buffer:
                image.crop((0, index * height, width, min(image.height, (index + 1) * height))).save(buffer, format='JPEG', quality=82, optimize=True)
                data = base64.b64encode(buffer.getvalue()).decode('ascii')
            caption = title + (f' ({index + 1}/{count})' if count > 1 else '')
            pages.append(f'<section class="shot"><header><b>{number}</b> {caption}<small>{status} · {outcome}</small></header><p dir="ltr" class="url">{url}</p><img alt="{title}" src="data:image/jpeg;base64,{data}"></section>')
    skipped = ''.join(f'<li>{esc(row.get("key", row.get("type")))} · {esc(row.get("lang", ""))}: {esc(row.get("reason"))}</li>' for row in manifest.get('skipped', []))
    warnings = ''.join(f'<li>{esc(row.get("message", row.get("code", row)))}</li>' for row in manifest.get('warnings', []))
    errors = ''.join(f'<li>{esc(row.get("key", row.get("source", "capture")))}: {esc(row.get("error", row))}</li>' for row in manifest.get('errors', []))
    mode = manifest.get('mode')
    description = {'mock': 'الصور ملتقطة في وضع المحاكاة المحلية. لا تعني توافر بيانات حية من سلة.',
                   'live': 'الصور ملتقطة في وضع الاتصال الحي؛ قد تتضمن البيئة عمليات حقيقية. هذا التقرير ليس اختبار شراء.',
                   'record': 'الصور ملتقطة في وضع التسجيل؛ قراءات المتجر العامة قد تحفظ fixtures محلية. الصورة ليست اختبار شراء.'}.get(mode, 'مصدر البيانات غير مسجّل بوضوح في هذا البيان.')
    proof = 'سياسة الالتقاط: قراءة فقط، دون دخول أو تعبئة سلة أو دفع أو إنشاء طلبات.' if manifest.get('version') == 2 and manifest.get('read_only') is True else 'بيان قديم أو غير موثّق: لا يمكن استنتاج سلامة العمليات أو هوية المتجر من الصور وحدها.'
    doc = f'''<!doctype html><html dir="rtl" lang="ar"><meta charset="utf-8"><title>ألبوم لقطات المتجر</title><style>
@page {{size:A4;margin:10mm}}body{{font-family:'Noto Sans Arabic','DejaVu Sans',sans-serif;color:#1f2937;margin:0;font-size:11px;line-height:1.7}}
h1{{color:#0f766e;font-size:24px}}h2{{font-size:15px}}.cover{{break-after:page}}.shot{{break-after:page;text-align:center}}header{{border-bottom:2px solid #0f766e;padding:6px;text-align:right;font-size:13px}}header b{{background:#0f766e;color:white;padding:2px 8px}}small{{color:#53636d;font-size:9px}}img{{max-width:100%;max-height:248mm}}.url{{font-size:8px;overflow-wrap:anywhere}}table{{width:100%;border-collapse:collapse;table-layout:fixed;font-size:8px}}td,th{{border:1px solid #ccd6df;padding:4px;overflow-wrap:anywhere}}th{{background:#e8f7f3}}tr{{break-inside:avoid}}li{{overflow-wrap:anywhere}}.notice{{background:#f1f5f9;padding:10px;border-right:3px solid #0f766e}}
</style><body><section class="cover"><h1>لقطات المتجر والمحرر</h1>
<p>المتجر: <b>{esc(manifest.get('store_name') or 'الاسم غير مسجّل')}</b> · المعرّف: <b>{esc(manifest.get('store_id'))}</b><br>الوضع: {esc(mode)} · اللغات: {esc(', '.join(manifest.get('languages', [])) or 'غير مسجّلة')}<br>وقت الالتقاط: {esc(manifest.get('taken_at'))}<br>حالة التشغيل: <b>{esc(manifest.get('state', 'غير مسجّلة'))}</b> · النطاق: {esc(manifest.get('scope', 'غير مسجّل'))}<br>معاينة إطار المحرر: {esc(manifest.get('editor_preview', 'غير مسجّلة'))}</p>
<div class="notice">{esc(description)}<br>{esc(proof)}<br>هذا تقرير بصري لعينات الصفحات المتاحة، وليس نسخة كاملة للكتالوج ولا إثباتًا لنجاح الدفع.</div>
<h2>الفهرس</h2><table><tr><th style="width:5%">#</th><th>اللقطة</th><th>المسار</th><th style="width:9%">HTTP</th><th>النتيجة / المقاطع</th></tr>{''.join(toc)}</table>
{('<h2>لقطات بلا ملف</h2><ul>' + ''.join(failures) + '</ul>') if failures else ''}
{('<h2>المستبعد وغير المتاح</h2><ul>' + skipped + '</ul>') if skipped else ''}
{('<h2>تحذيرات</h2><ul>' + warnings + '</ul>') if warnings else ''}
{('<h2>أخطاء التشغيل</h2><ul>' + errors + '</ul>') if errors else ''}
</section>{''.join(pages)}</body></html>'''
    return doc, len(pages)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dir', required=True, help='Directory containing manifest.json and its screenshots')
    parser.add_argument('--max-pages', type=int, default=300)
    args = parser.parse_args()
    if not 1 <= args.max_pages <= 1000:
        parser.error('Invalid page limit')
    directory = Path(args.dir).expanduser().resolve()
    manifest = json.loads((directory / 'manifest.json').read_text(encoding='utf-8'))
    document, count = album_document(directory, manifest, args.max_pages)
    from playwright.sync_api import sync_playwright
    with tempfile.TemporaryDirectory(prefix='.album-', dir=directory) as temporary:
        output = Path(temporary) / 'album.pdf'
        with sync_playwright() as p:
            browser = p.chromium.launch(args=['--no-sandbox'])
            try:
                page = browser.new_page()
                page.route('**/*', lambda route: route.abort())  # All images are embedded; no external/local-file requests.
                page.set_content(document, wait_until='load')
                page.pdf(path=str(output), format='A4', print_background=True, margin={'top': '10mm', 'bottom': '10mm', 'left': '10mm', 'right': '10mm'})
            finally:
                browser.close()
        output.replace(directory / 'album.pdf')
    print(f'{directory / "album.pdf"} · {count} screenshot segments plus report/coverage pages')


if __name__ == '__main__':
    main()
