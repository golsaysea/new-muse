import asyncio,os,json,subprocess,time,urllib.request,re
from pathlib import Path
from playwright.async_api import async_playwright,expect
W=Path(__file__).parent; D=W/'data-final2';S=W/'shots';S.mkdir(exist_ok=True);ROOT=Path('/dev-server/desktop');PORT=9356
expect.set_options(timeout=20000)
async def invoke(pg,c,d=None):
 r=await pg.evaluate('([c,d])=>window.muse.invoke(c,d)',[c,d or {}]);assert r.get('ok',True),r;return r.get('data',r)
async def main():
 env=dict(os.environ,MUSE4AI_TEST='1',MUSE4AI_DATA=str(D),ELECTRON_DISABLE_SECURITY_WARNINGS='1');env.pop('NODE_OPTIONS',None)
 if env.get('NIX_LD_LIBRARY_PATH'):env['LD_LIBRARY_PATH']=env['NIX_LD_LIBRARY_PATH']+':'+env.get('LD_LIBRARY_PATH','')
 app=subprocess.Popen(['xvfb-run','-a','-s','-screen 0 1440x1800x24','/tmp/electron52/node_modules/electron/dist/electron','--no-sandbox','--disable-gpu',f'--remote-debugging-port={PORT}',str(ROOT)],env=env,cwd=ROOT,stdout=open(W/'app.log','w'),stderr=subprocess.STDOUT,start_new_session=True)
 results=[];pg=None
 try:
  async with async_playwright() as p:
   end=time.monotonic()+40
   while time.monotonic()<end:
    try:urllib.request.urlopen(f'http://127.0.0.1:{PORT}/json/version',timeout=1);break
    except Exception:await asyncio.sleep(.1)
   b=await p.chromium.connect_over_cdp(f'http://127.0.0.1:{PORT}')
   pg=next(pg for c in b.contexts for pg in c.pages if pg.url.startswith('app://'))
   await expect(pg.get_by_role('radio',name='English',exact=True).filter(visible=True).first).to_be_visible()
   await pg.set_viewport_size({'width':1280,'height':1800})
   await pg.get_by_role('radio',name='简体中文',exact=True).filter(visible=True).first.click()
   await expect(pg.get_by_role('heading',name='欢迎，我们开始吧',exact=True)).to_be_visible();results.append('onboarding zh')
   await pg.screenshot(path=S/'onboarding-zh.png')
   await invoke(pg,'settings.set',{'key':'riskAccepted','value':True});await invoke(pg,'settings.set',{'key':'onboardingStep','value':4});await invoke(pg,'__test.navigate',{'route':'/studio'})
   for loc,name,nav in [('zh','简体中文','主导航'),('ja','日本語','メインナビゲーション')]:
    await pg.get_by_role('radio',name=name,exact=True).filter(visible=True).first.click()
    await expect(pg.get_by_role('navigation',name=nav,exact=True)).to_be_visible()
    for path in ['/studio','/queue','/batch','/library','/accounts','/employees','/settings/general','/guide/install','/guide/create-image','/guide/queue']:
     await invoke(pg,'__test.navigate',{'route':path})
     await pg.wait_for_function('(r)=>window.muse.invoke("app.snapshot",{}).then(s=>(s.data||s).settings.lastRoute===r)',arg=path)
     await expect(pg.get_by_role('navigation',name=nav,exact=True)).to_be_visible()
     if path.startswith('/guide/'):await expect(pg.locator('#guide-article').get_by_role('heading').first).to_have_text(json.loads((W/'titles.json').read_text())[loc][path.split('/')[-1]])
     if path in ['/studio','/settings/general','/guide/create-image']:await pg.screenshot(path=S/(loc+'-'+path.split('/')[-1]+'.png'))
     results.append(loc+path);print('PASS',loc,path,flush=True)
    dims=await pg.get_by_role('navigation',name=nav,exact=True).evaluate('(e)=>({w:e.clientWidth,s:e.scrollWidth})');assert dims['s']<=dims['w'],dims
    results.append(loc+' sidebar fits')
    await invoke(pg,'__test.navigate',{'route':'/guide'})
    box=pg.get_by_role('textbox').filter(visible=True).first
    await box.fill('创建' if loc=='zh' else '作成')
    await expect(pg.locator('#guide-results')).to_contain_text('创建' if loc=='zh' else '作成')
    results.append(loc+' search')
   snap=await invoke(pg,'app.snapshot');assert snap['settings']['language']=='ja';results.append('saved ja')
   await b.close()
   os.killpg(app.pid,15);app.wait(timeout=20)
   app=subprocess.Popen(['xvfb-run','-a','-s','-screen 0 1440x1800x24','/tmp/electron52/node_modules/electron/dist/electron','--no-sandbox','--disable-gpu',f'--remote-debugging-port={PORT+1}',str(ROOT)],env=env,cwd=ROOT,stdout=open(W/'restart.log','w'),stderr=subprocess.STDOUT,start_new_session=True)
   end=time.monotonic()+40
   while time.monotonic()<end:
    try:urllib.request.urlopen(f'http://127.0.0.1:{PORT+1}/json/version',timeout=1);break
    except Exception:await asyncio.sleep(.1)
   b=await p.chromium.connect_over_cdp(f'http://127.0.0.1:{PORT+1}')
   pg=next(pg for c in b.contexts for pg in c.pages if pg.url.startswith('app://'))
   await expect(pg.get_by_role('navigation',name='メインナビゲーション',exact=True)).to_be_visible()
   snap=await invoke(pg,'app.snapshot');assert snap['settings']['language']=='ja';results.append('restart keeps ja')
   await b.close()
 except Exception as e:
  print("ORIGINAL",repr(e),flush=True)
  if pg and not pg.is_closed():print(await pg.locator('body').aria_snapshot());await pg.screenshot(path=S/'failure.png')
  raise
 finally:
  os.killpg(app.pid,15);app.wait(timeout=20);(W/'results.json').write_text(json.dumps(results,ensure_ascii=False,indent=2))
 print('PASS',len(results),'checks')
asyncio.run(main())
