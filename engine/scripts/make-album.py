#!/usr/bin/env python3
"""ألبوم PDF من لقطات screenshots.py (يقرأ manifest.json).

    PLAYWRIGHT_BROWSERS_PATH=$HOME/.cache/ms-playwright python3 scripts/make-album.py [--dir=~/project/screenshots-live]

يُصغّر كل لقطة إلى JPEG ويقسم الصفحات الطويلة إلى مقاطع بنسبة A4، ثم يطبع HTML عبر Chromium
(لتشكيل العربية صحيحًا) إلى album.pdf داخل مجلد اللقطات.
"""
import html, json, os, sys, tempfile
from urllib.parse import unquote
from PIL import Image
from playwright.sync_api import sync_playwright

args = dict(a[2:].split('=', 1) for a in sys.argv[1:] if a.startswith('--') and '=' in a)
D = os.path.expanduser(args.get('dir', '~/project/screenshots-live'))
man = json.load(open(os.path.join(D, 'manifest.json'), encoding='utf-8'))
W = 1240           # عرض المقطع بالبكسل
tmp = tempfile.mkdtemp(prefix='album-', dir=os.path.expanduser('~/project'))

pages, toc = [], []
for s in man['shots']:
    im = Image.open(os.path.join(D, s['file'])).convert('RGB')
    w = min(W, im.width)
    im = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
    H = int(w * 1.30)  # ارتفاع المقطع حسب عرض اللقطة الفعلي (لقطات الجوال أضيق)
    parts = max(1, -(-im.height // H))
    toc.append(f"<tr><td>{s['file'][:2]}</td><td>{html.escape(s['title'])}</td><td dir=ltr>{html.escape(unquote(s['url'])[:70])}</td><td>{s['status']}</td><td>{parts}</td></tr>")
    for i in range(parts):
        p = os.path.join(tmp, f"{s['file'][:-4]}-{i}.jpg")
        im.crop((0, i * H, w, min(im.height, (i + 1) * H))).save(p, quality=82, optimize=True)
        cap = html.escape(s['title']) + (f' <small>({i + 1}/{parts})</small>' if parts > 1 else '')
        pages.append(f"""<section><header><b>{s['file'][:2]}</b> {cap}<span dir=ltr>{html.escape(s['url'])} · {s['status']}</span></header><img src="file://{p}"></section>""")

doc = f"""<!doctype html><html dir=rtl lang=ar><meta charset=utf-8><style>
@page {{ size: A4; margin: 10mm }}
body {{ font-family: 'Noto Sans Arabic','DejaVu Sans',sans-serif; margin: 0; color: #1f2937 }}
section {{ page-break-after: always; text-align: center }}
header {{ display: flex; gap: 8px; align-items: baseline; font-size: 13px; padding: 0 0 6px; border-bottom: 2px solid #0f766e; margin-bottom: 8px; text-align: right }}
header b {{ background: #0f766e; color: #fff; border-radius: 4px; padding: 0 6px }}
header span {{ margin-inline-start: auto; color: #6b7280; font-size: 11px }}
img {{ max-width: 100%; max-height: 262mm; border: 1px solid #e5e7eb }}
.cover h1 {{ color: #0f766e; margin-top: 6mm; font-size: 22px }}
table {{ width: 100%; border-collapse: collapse; font-size: 10px; margin-top: 6mm; table-layout: fixed }}
col.n {{ width: 6% }} col.t {{ width: 44% }} col.u {{ width: 36% }} col.h {{ width: 7% }} col.p {{ width: 7% }}
td[dir=ltr] {{ font-size: 8.5px; word-break: break-all; text-align: left; color: #4b5563 }}
td, th {{ border: 1px solid #e5e7eb; padding: 2px 5px; text-align: right; line-height: 1.25 }}
th {{ background: #f0fdfa }}
</style><body>
<section class=cover><h1>ثيم rimal (React) — الوضع الحي لسلة</h1>
<p>لقطات كاملة لصفحات المتجر ومحرر الثيم من Dev Studio الخاص بنا (<code>shiboub-react/dev</code>)<br>
وضع البيانات: <b>{man['mode']}</b> — متجر سلة 1510890315 «ثيم رائد» · {man['taken_at']}</p>
<p style="color:#6b7280;font-size:12px">الكتالوج يُقرأ حيًّا من api.salla.dev (قراءة فقط) · السلة والدخول والمفضلة والطلبات محاكاة محلية — لا يُكتب شيء إلى سلة.</p>
<table><colgroup><col class=n><col class=t><col class=u><col class=h><col class=p></colgroup><tr><th>#</th><th>اللقطة</th><th>المسار</th><th>HTTP</th><th>صفحات</th></tr>{''.join(toc)}</table></section>
{''.join(pages)}</body></html>"""
src = os.path.join(tmp, 'album.html')
open(src, 'w', encoding='utf-8').write(doc)
out = os.path.join(D, 'album.pdf')
with sync_playwright() as p:
    b = p.chromium.launch(args=['--no-sandbox', '--allow-file-access-from-files'])
    pg = b.new_page()
    pg.goto('file://' + src, wait_until='load')
    pg.pdf(path=out, format='A4', print_background=True, margin={'top': '10mm', 'bottom': '10mm', 'left': '10mm', 'right': '10mm'})
    b.close()
for f in os.listdir(tmp):
    os.remove(os.path.join(tmp, f))
os.rmdir(tmp)
print(f'{out}  ({os.path.getsize(out) // 1024} KB, {len(pages)} صفحة لقطات + غلاف)')
