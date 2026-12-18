"""H53-04/05: real Electron, isolated store, fake Muse response with the measured option labels. No external traffic."""
import asyncio,json,os,subprocess,time,urllib.request
from pathlib import Path
from playwright.async_api import async_playwright,expect
ROOT=Path(os.environ.get('DESKTOP_ROOT','/dev-server/desktop'))
WORK=Path(os.environ.get('WORK','/tmp/browser/h53choices/work'))
PORT=9358
async def invoke(page,cmd,data=None):
 print('Invoke '+cmd,flush=True)
 r=await page.evaluate('([c,d])=>window.muse.invoke(c,d)',[cmd,data or {}])
 if isinstance(r,dict) and 'ok' in r:
  assert r['ok'],str(r.get('error'));return r.get('data')
 return r
async def main():
 WORK.mkdir(parents=True,exist_ok=True)
 env={**os.environ,'NEW_MUSE_TEST':'1','NEW_MUSE_DATA':str(WORK/'data'),'NEW_MUSE_TEST_CDP':str(PORT),'ELECTRON_DISABLE_SECURITY_WARNINGS':'1'}
 if env.get('NIX_LD_LIBRARY_PATH'):env['LD_LIBRARY_PATH']=env['NIX_LD_LIBRARY_PATH']+':'+env.get('LD_LIBRARY_PATH','')
 app=subprocess.Popen(['xvfb-run','-a','-s','-screen 0 1280x1800x24',str(ROOT/'node_modules/electron/dist/electron'),'--no-sandbox','--disable-gpu',f'--remote-debugging-port={PORT}','.'],cwd=ROOT,env=env,stdout=open(WORK/'app.log','a'),stderr=subprocess.STDOUT,start_new_session=True)
 page=None
 p=None
 try:
  end=time.monotonic()+25
  while True:
   try:
    urllib.request.urlopen(f'http://127.0.0.1:{PORT}/json/version',timeout=1).close();break
   except Exception:
    if app.poll() is not None or time.monotonic()>end:raise AssertionError('Electron startup failed: '+(WORK/'app.log').read_text()[-2500:])
  p=await async_playwright().start()
  print('Connecting to Electron CDP',flush=True)
  browser=await p.chromium.connect_over_cdp(f'http://127.0.0.1:{PORT}')
  print('Electron CDP connected',flush=True)
  print('Pages '+json.dumps([pg.url for ctx in browser.contexts for pg in ctx.pages]),flush=True)
  page=next(pg for ctx in browser.contexts for pg in ctx.pages if pg.url.startswith('app://bundle/index.html'))
  errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  await page.set_viewport_size({'width':1280,'height':1800})
  print('Waiting for app bridge',flush=True)
  await page.wait_for_function('()=>!!window.muse')
  for k,v in [('riskAccepted',True),('onboardingStep',4),('language','vi')]:await invoke(page,'settings.set',{'key':k,'value':v})
  await invoke(page,'proxy.import',{'text':'198.51.100.51:8080:test:fixture'})
  await invoke(page,'proxy.testAll')
  await page.wait_for_function("async()=>{const r=await window.muse.invoke('app.snapshot',{});return r.data?.proxies?.[0]?.health==='healthy'}")
  proxy=(await invoke(page,'app.snapshot'))['proxies'][0]['id']
  a=await invoke(page,'account.add',{'alias':'Choice Lab','avatar':0,'proxyId':proxy})
  await invoke(page,'account.checkSession',{'id':a['id']})
  await invoke(page,'__test.museFs',{'accountId':a['id'],'files':[{'path':'IDENTITY.md','text':'# Choice Lab\nA test writer.'}]})
  e=await invoke(page,'employee.create',{'name':'Choice Writer','accountId':a['id']})
  await invoke(page,'__test.gw',{'accountId':a['id'],'completeMs':100,'replyText':'Choose one.\n[[hatch_widget:widget-fixture]]','replyChoices':[{'options':['Gentle spin','Still image']}]})
  await invoke(page,'__test.navigate',{'route':'/employees'})
  await expect(page.get_by_role('button',name='Giao việc',exact=True)).to_be_visible()
  await page.get_by_role('button',name='Giao việc',exact=True).click()
  dialog=page.get_by_role('dialog',name='Giao việc',exact=True)
  await expect(dialog).to_be_visible()
  toggle=dialog.get_by_role('checkbox',name='Tự quyết trong phạm vi việc này (tối đa 6 lượt)',exact=True)
  await expect(toggle).not_to_be_checked()
  await dialog.get_by_label('Nội dung việc',exact=True).fill('Animate gently')
  await dialog.get_by_role('button',name='Giao việc',exact=True).click()
  await expect(page.get_by_role('button',name='Gentle spin',exact=True)).to_be_visible()
  await page.get_by_role('button',name='Gentle spin',exact=True).click()
  await expect(page.get_by_role('textbox',name='Nội dung nhắn tiếp',exact=True)).to_have_value('Gentle spin')
  original=(await invoke(page,'task.detail',{'code':'V-0001'}))['task']['conversationId']
  await page.get_by_role('button',name='Gửi',exact=True).click()
  await expect(page.get_by_role('heading',name='Kết quả · lượt 2',exact=True)).to_be_visible()
  d=await invoke(page,'task.detail',{'code':'V-0001'});assert d['task']['conversationId']==original and d['task']['autoReplyCount']==0 and d['turns'][1]['message']=='Gentle spin'
  print('PASS manual options, explicit send, same conversation, off means no automatic reply')
  await invoke(page,'__test.navigate',{'route':'/employees'})
  await page.get_by_role('button',name='Giao việc',exact=True).click()
  dialog=page.get_by_role('dialog',name='Giao việc',exact=True)
  await dialog.get_by_role('checkbox',name='Tự quyết trong phạm vi việc này (tối đa 6 lượt)',exact=True).check()
  await dialog.get_by_label('Nội dung việc',exact=True).fill('Animate gently, choose safely')
  await dialog.get_by_role('button',name='Giao việc',exact=True).click()
  await expect(page.get_by_text('Tự quyết: 6/6 lượt',exact=True)).to_be_visible(timeout=30000)
  await expect(page.get_by_role('heading',name='Kết quả · lượt 7',exact=True)).to_be_visible()
  d=await invoke(page,'task.detail',{'code':'V-0002'});assert d['task']['state']=='done' and d['task']['autoReplyCount']==6 and d['task']['turnCount']==7
  assert all(t['origin']=='autonomous' for t in d['turns'][1:])
  await page.reload();await page.wait_for_function('()=>!!window.muse')
  await page.get_by_role('button',name='V-0002 · Animate gently, choose safely · Xong',exact=True).click()
  await expect(page.get_by_text('Tự quyết: 6/6 lượt',exact=True)).to_be_visible()
  d2=await invoke(page,'task.detail',{'code':'V-0002'});assert d2['task']['turnCount']==7
  assert not errors,errors
  await page.screenshot(path=str(WORK/'choices.png'))
  (WORK/'result.json').write_text(json.dumps({'manual':'PASS','same_conversation':'PASS','autonomous_six_turns':'PASS','reload_budget':'PASS','page_errors':errors},indent=2))
  print('PASS autonomous six total follow-ups, visible origin, persisted budget after reload')
 except Exception as e:
  print("Check failed: "+repr(e),flush=True)
  if page and not page.is_closed():
   print(await page.locator('body').aria_snapshot());await page.screenshot(path=str(WORK/'failure.png'))
  raise
 finally:
  if app.poll() is None: os.killpg(app.pid,15);app.wait(timeout=15)
  if p: await p.stop()
asyncio.run(main())
