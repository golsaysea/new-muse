import asyncio,json,re
from pathlib import Path
from playwright.async_api import async_playwright,expect
W=Path(__file__).parent;S=W/'shots';S.mkdir(exist_ok=True);expect.set_options(timeout=20000)
async def main():
 async with async_playwright() as p:
  b=await p.chromium.launch(headless=True);c=await b.new_context(viewport={'width':1280,'height':1800});pg=await c.new_page();errs=[];pg.on('pageerror',lambda e:errs.append(str(e)));results=[]
  try:
   for loc,tag in [('zh','zh-Hans'),('ja','ja')]:
    for path in ['', '/docs/install','/docs/create-image','/features','/workforce','/download','/agents','/agents/cursor','/use-cases','/use-cases/short-ads']:
     await pg.goto('http://localhost:8080/'+loc+path,wait_until='domcontentloaded')
     await expect(pg.get_by_role('heading',level=1)).to_have_text(re.compile(r'[\u3040-\u30ff\u4e00-\u9fff]'));await expect(pg.locator('html')).to_have_attribute('lang',tag)
     await expect(pg).to_have_title(re.compile(r'[\u3040-\u30ff\u4e00-\u9fff]'))
     results.append(loc+path)
    await pg.screenshot(path=S/(loc+'-desktop.png'))
    r=await c.request.get('http://localhost:8080/'+loc+'/docs/install.md');assert r.ok;assert r.headers['content-type'].startswith('text/markdown');assert re.search(r'[\u3040-\u30ff\u4e00-\u9fff]',await r.text());results.append(loc+' markdown')
   await pg.goto('http://localhost:8080/features',wait_until='domcontentloaded')
   btn=pg.get_by_role('button',name=re.compile('English'));await btn.click();await expect(btn).to_have_attribute('aria-expanded','true')
   await pg.locator('#language-menu').get_by_role('link',name='日本語',exact=True).click();await expect(pg).to_have_url('http://localhost:8080/ja/features');await expect(pg.locator('html')).to_have_attribute('lang','ja');results.append('switch retains page')
   await pg.set_viewport_size({'width':390,'height':844})
   for loc in ['zh','ja']:
    await pg.goto('http://localhost:8080/'+loc,wait_until='domcontentloaded');await expect(pg.get_by_role('heading',level=1)).to_have_text(re.compile(r'[\u3040-\u30ff\u4e00-\u9fff]'))
    assert await pg.evaluate('document.documentElement.scrollWidth<=innerWidth');await pg.screenshot(path=S/(loc+'-phone.png'));results.append(loc+' phone fits')
   assert not errs,errs
  except Exception:
   print(await pg.locator('body').aria_snapshot());raise
  finally:(W/'results.json').write_text(json.dumps({'results':results,'pageerrors':errs},ensure_ascii=False,indent=2))
  print('PASS',len(results),'checks',len(errs),'runtime errors');await b.close()
asyncio.run(main())
