#!/usr/bin/env python3
"""لقطة مقرّبة لإطار المعاينة في المحرر — الحالات: جوال/تابلت/سطح مكتب × إطار ظاهر/مخفي × فاتح/ليلي.

  PLAYWRIGHT_BROWSERS_PATH=~/.cache/ms-playwright python3 scripts/frame-shots.py [--out=DIR] [--tag=before]

يُخرج صورة لكل حالة إلى OUT ملفًا باسم <tag>-<الحالة>.png، ويطبع مقاسات الإطار المقيسة من DOM
(سُمك الحد ونصف القطر والظل ولون الإطار) لكل حالة — للمقارنة قبل/بعد.
"""
import os, sys, json
from playwright.sync_api import sync_playwright

args = dict(a.lstrip('-').split('=', 1) for a in sys.argv[1:] if '=' in a)
OUT = os.path.expanduser(args.get('out', '~/project/frame-shots'))
TAG = args.get('tag', 'before')
BASE = 'http://studio.test:5180'
os.makedirs(OUT, exist_ok=True)

CHROME_ARGS = ['--host-resolver-rules=MAP studio.test 127.0.0.1', '--no-sandbox',
               '--disable-features=site-per-process,IsolateOrigins', '--renderer-process-limit=2',
               '--js-flags=--max-old-space-size=384', '--disable-gpu', '--disable-extensions']

MEASURE = """() => {
  const f = document.querySelector('#preview-frame');
  const w = document.querySelector('#preview-frame-wrap');
  const cs = getComputedStyle(f);
  const r = f.getBoundingClientRect();
  return {
    device: w.dataset.device || 'desktop',
    bezel: w.dataset.bezel || '-',
    borderWidth: cs.borderTopWidth,
    borderColor: cs.borderTopColor,
    radius: cs.borderTopLeftRadius,
    shadow: cs.boxShadow.slice(0, 120),
    outline: cs.outlineWidth + ' ' + cs.outlineColor,
    iframeBox: [Math.round(r.width), Math.round(r.height)],
    stageScale: getComputedStyle(w).getPropertyValue('--dev-s').trim() || '1',
  };
}"""

STATES = [
    ('mobile-off-light', 'mobile', 'off', 'light'),
    ('mobile-on-light', 'mobile', 'on', 'light'),
    ('tablet-off-light', 'tablet', 'off', 'light'),
    ('desktop-light', 'desktop', 'off', 'light'),
    ('mobile-off-dark', 'mobile', 'off', 'dark'),
    ('desktop-dark', 'desktop', 'off', 'dark'),
]

report = []
with sync_playwright() as p:
    b = p.chromium.launch(args=CHROME_ARGS)
    for name, device, bezel, theme in STATES:
        ctx = b.new_context(viewport={'width': 1440, 'height': 900}, locale='ar-SA', device_scale_factor=2)
        ctx.add_init_script(
            "try { localStorage.setItem('ed-chrome-theme', '%s'); localStorage.setItem('ed-device', '%s');"
            " localStorage.setItem('ed-device-bezel', '%s'); localStorage.setItem('ed-device-zoom', 'fit');"
            " sessionStorage.removeItem('ed-tab'); } catch {}" % (theme, device, bezel))
        pg = ctx.new_page()
        pg.on('dialog', lambda d: d.accept())
        try:
            pg.goto(BASE + '/editor/', wait_until='domcontentloaded', timeout=120000)
            pg.wait_for_selector('#home-elements .element-item', timeout=90000)
            pg.wait_for_function("() => /\\/ar/.test(document.querySelector('#preview-frame').src)", timeout=60000)
            pg.wait_for_selector('#frame-loading', state='hidden', timeout=180000)
            pg.wait_for_timeout(3500)
            file = os.path.join(OUT, f'{TAG}-{name}.png')
            pg.locator('#preview-frame-wrap').screenshot(path=file)
            m = pg.evaluate(MEASURE)
            m['file'] = os.path.basename(file)
            report.append(m)
            print(f"✓ {name}: حد {m['borderWidth']} · لون {m['borderColor']} · r {m['radius']} · صندوق {m['iframeBox']} · scale {m['stageScale']}")
        except Exception as e:
            print(f'✗ {name}: {str(e)[:160]}')
        ctx.close()
    b.close()

json.dump(report, open(os.path.join(OUT, f'{TAG}-report.json'), 'w'), ensure_ascii=False, indent=2)
print(f'\n{len(report)} حالة ← {OUT}')
