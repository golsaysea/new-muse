"""H53-03: execute the production remembered-login selector in Chromium against isolated DOM fixtures.
Run after exporting RESUME_LOGIN_FN/SEL/MUSE to selector.json beside the copied script under /tmp/browser.
No real Muse traffic or credentials; fake email addresses only.
"""
import asyncio,json
from pathlib import Path
from playwright.async_api import async_playwright,expect

async def main():
 cfg=json.loads((Path(__file__).parent/'selector.json').read_text())
 results=[]
 async with async_playwright() as p:
  browser=await p.chromium.launch(headless=True)
  page=await browser.new_page(viewport={'width':1280,'height':1800})
  page.on('pageerror',lambda e: print('PAGEERROR',e))
  async def fixture(html,clicks,origin='https://muse.ai',form=False):
   await page.route('**/*',lambda r:r.fulfill(content_type='text/html',body='<meta charset="utf-8"><h1>Login fixture</h1>'+html+'<output aria-label="click count">0</output><script>document.querySelectorAll("button").forEach(b=>b.onclick=()=>{const o=document.querySelector("output");o.textContent=Number(o.textContent)+1;});</script>'))
   await page.goto(origin,wait_until='domcontentloaded')
   await expect(page.get_by_role('heading',name='Login fixture',exact=True)).to_be_visible()
   try:
    result=await page.evaluate('([fn,sel,origin]) => (0,eval)("("+fn+")")(sel,true,origin)',[cfg['fn'],cfg['sel'],cfg['origin']])
    await expect(page.get_by_label('click count',exact=True)).to_have_text(str(clicks))
    assert result['form']==form,result
    results.append({'check':len(results)+1,'clicks':clicks,'result':result})
    print('check',len(results),'PASS',result)
   except Exception:
    print(await page.locator('body').aria_snapshot()); raise
   finally: await page.unroute('**/*')
  card='<section><div><span>test@example.invalid</span></div><button>Log in</button></section>'
  await fixture('<header><button>Log in</button></header>'+card+'<button>Use another account</button>',1)
  await fixture('<footer><span>test@example.invalid</span></footer><button>Log in</button>',0)
  await fixture(card+card.replace('test@','other@'),0)
  for field in ['type="password"','type="email"','type="tel"','autocomplete="one-time-code"','inputmode="numeric"','name="verification_code"']:
   await fixture(card+'<input '+field+'>',0,form=True)
  await fixture('<form>'+card+'</form>',0)
  await fixture(card,0,origin='https://foreign.example.invalid',form=True)
  await fixture(card.replace('Log in','ログイン'),1)
  await fixture('<textarea style="display:none"></textarea>'+card,1)
  await fixture('<textarea></textarea><input type="password">'+card,0,form=True)
  await fixture(card.replace('<button>','<button disabled>'),0)
  await browser.close()
 (Path(__file__).parent/'result.json').write_text(json.dumps({'checks':results,'count':len(results),'kind':'isolated Chromium DOM fixtures, not live Muse'},indent=2))
asyncio.run(main())
