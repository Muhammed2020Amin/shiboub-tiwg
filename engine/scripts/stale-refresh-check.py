#!/usr/bin/env python3
"""Read-only Chromium regression for Studio stale refresh recovery.
Run against a disposable configured MOCK Studio, never a live customer session.
Requires Python Playwright/Chromium. Blocks browser mutations and injects faults
only in this browser; no server settings or transport policy are changed.
STUDIO_QA_BASE=http://localhost:5183 python3 engine/scripts/stale-refresh-check.py
STUDIO_QA_OUT optionally sets the directory for screenshots and JSON evidence.
"""
import asyncio,json,os,tempfile
from urllib.request import urlopen
from urllib.parse import urlsplit
from pathlib import Path
from playwright.async_api import async_playwright
BASE=os.environ.get('STUDIO_QA_BASE','http://localhost:5183').rstrip('/')
OUT=Path(os.environ.get('STUDIO_QA_OUT') or tempfile.mkdtemp(prefix='studio-stale-refresh-'))
OUT.mkdir(parents=True,exist_ok=True)
async def main():
 origin=urlsplit(BASE)
 if origin.scheme not in ('http','https') or origin.hostname not in ('localhost','127.0.0.1','studio.test'):
  raise RuntimeError('A disposable local mock Studio is required')
 with urlopen(f'http://127.0.0.1:{origin.port or 5183}/api-studio/status',timeout=10) as response:
  status=json.load(response)
 if status.get('mode')!='mock' or not status.get('store_id'):
  raise RuntimeError('Refusing an unconfigured or live/record Studio')
 results=[];errors=[];warnings=[];requests=[];mode={'fault':None,'target':'/component/list','calls':0}
 async with async_playwright() as p:
  browser=await p.chromium.launch(args=['--no-sandbox', f'--host-resolver-rules=MAP {origin.hostname} 127.0.0.1']);ctx=await browser.new_context(viewport={'width':1280,'height':900})
  await ctx.add_init_script('window.__doc=String(Date.now())+Math.random()')
  async def guard(route):
   req=route.request
   if req.method not in ('GET','HEAD','OPTIONS'):return await route.abort()
   if '/store/v1/' in req.url:
    requests.append(req.url)
    if mode['target'] in req.url and mode['fault']:
     mode['calls']+=1
     if mode['fault']=='network':return await route.abort('failed')
     return await route.fulfill(status=int(mode['fault']),content_type='application/json',body=json.dumps({'error':'controlled browser fault'}))
   await route.continue_()
  await ctx.route('**/*',guard)
  page=await ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.on('console',lambda m:warnings.append(m.text) if m.type in ('warning','error') else None)
  async def idle():await page.wait_for_function('window.__STUDIO_ROUTER_LIFECYCLE__?.status==="ready" && __STUDIO_ROUTER_LIFECYCLE__.router.state.status==="idle"',timeout=60000)
  async def refresh(reason):await asyncio.wait_for(page.evaluate('(r)=>__STUDIO__.refresh(r)',reason),70);await idle()
  async def snap(name):
   row=await page.evaluate('''()=>({doc:__doc,url:location.href,stale:__STUDIO_STALE_REFRESH__?.getSnapshot(),notice:document.querySelector('[data-testid="stale-refresh-notice"]')?.innerText,matches:__STUDIO_ROUTER_LIFECYCLE__.router.state.matches.map(m=>({id:m.routeId,status:m.status,error:m.error?.message})),body:document.body.innerText.slice(0,1200),home:document.querySelector('main')?.innerText?.slice(0,1200)})''');row['name']=name;row['calls']=mode['calls'];results.append(row);print(json.dumps(row,ensure_ascii=False),flush=True);return row
  try:
   resp=await page.goto(BASE+'/ar',wait_until='domcontentloaded',timeout=120000);await idle();await page.wait_for_function('!!window.__STUDIO__ && !!window.__STUDIO_STALE_REFRESH__',timeout=30000)
   await refresh('baseline');base=await snap('baseline');assert resp.status==200
   document=base['doc']
   assert base['home'], 'A rendered successful baseline is required'
   mode.update(fault='503',target='/component/list',calls=0)
   await refresh('component503');row=await snap('component503');assert row['stale']['stale'] and row['notice'] and mode['calls']>0;assert all(m['status']=='success' for m in row['matches']);assert row['doc']==document;assert row['home'].replace(row['notice'],'',1).strip()==base['home'].strip()
   await page.screenshot(path=str(OUT/'arabic-stale.png'))
   mode['fault']=None
   await page.get_by_test_id('stale-refresh-notice').get_by_role('button').click();await page.wait_for_function('!__STUDIO_STALE_REFRESH__.getSnapshot().stale && !__STUDIO_STALE_REFRESH__.getSnapshot().busy',timeout=45000)
   row=await snap('manual-recovery');assert not row.get('notice') and row['doc']==document
   mode.update(fault='503',target='/store/settings',calls=0)
   await refresh('settings503');row=await snap('settings503');assert row['stale']['stale'] and row['notice'] and mode['calls']>0;assert all(m['status']=='success' for m in row['matches'])
   mode['fault']=None
   await refresh('settings-recovered');assert not (await snap('settings-recovered'))['stale']['stale']
   await ctx.set_offline(True);await refresh('offline');row=await snap('offline');assert row['notice'] and row['stale']['stale']
   await ctx.set_offline(False);await page.wait_for_function('!__STUDIO_STALE_REFRESH__.getSnapshot().stale && !__STUDIO_STALE_REFRESH__.getSnapshot().busy',timeout=45000);await snap('online-recovery')
   mode.update(fault='503',target='/component/list',calls=0);await refresh('stale-before-navigation');assert (await snap('stale-before-navigation'))['notice']
   await page.evaluate('()=>__STUDIO__.navigate("/ar/brands")');await idle();row=await snap('different-page');assert not row['stale']['stale'] and not row.get('notice');assert row['doc']==document
   mode['fault']=None;await page.evaluate('()=>__STUDIO__.navigate("/en")');await idle();await refresh('english-ready')
   mode.update(fault='503',target='/component/list',calls=0);await refresh('english503');row=await snap('english503');assert 'last available content' in row['notice'];await page.screenshot(path=str(OUT/'english-stale.png'))
   mode['fault']=None;await refresh('english-recovered')
   mode.update(fault='401',target='/component/list',calls=0);await refresh('auth401');row=await snap('auth401');assert not row['stale']['stale'] and not row.get('notice');assert any(m['status']=='error' for m in row['matches'])
   mode['fault']=None;await refresh('recover-auth-test')
   await page.evaluate('()=>__STUDIO__.navigate("/en/__stale_check_missing__/not/a/route")');await idle()
   await page.wait_for_function('document.body.innerText.includes("404")',timeout=15000)
   row=await snap('genuine404');assert not row['stale']['stale'] and not row.get('notice')
   await page.evaluate('()=>__STUDIO__.navigate("/en")');await idle();await refresh('final-ready')
   row=await snap('final-recovery');assert row['doc']==document;assert not errors,errors
   print('PASS all browser scenarios; evidence: '+str(OUT),flush=True)
  finally:
   await ctx.set_offline(False);(OUT/'browser-result.json').write_text(json.dumps({'results':results,'errors':errors,'warnings':warnings,'requests':requests},ensure_ascii=False,indent=2));await browser.close()
asyncio.run(main())
