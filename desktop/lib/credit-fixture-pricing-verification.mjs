import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function wait(c,expression) {
  for(let i=0;i<150;i++){if(await c.executeJavaScript(expression))return;await pause(100);}
  throw Error('Pricing UI timed out: '+expression);
}
export async function verifyCreditFixturePricing(win,root,health,requests) {
  const sunburst=process.env.IMGGEN2_VERIFY_CREDIT_SUNBURST==='1';
  const c=win.webContents,output=join(root,sunburst?'output/credit-ui/sunburst-native':'output/credit-ui/pricing-native');await mkdir(output,{recursive:true});
  await wait(c,"document.querySelector('.credit-fixture-wallet')?.textContent.includes('30cr')");
  if(sunburst){
    await c.executeJavaScript("document.querySelector('button[aria-label=\"시험 판매 모델\"]').click()");
    await wait(c,"[...document.querySelectorAll('[role=option]')].some(el=>el.textContent.includes('GPT Image 2.5 Sunburst'))");
    await c.executeJavaScript("[...document.querySelectorAll('[role=option]')].find(el=>el.textContent.includes('GPT Image 2.5 Sunburst')).click()");
  }
  const model=await c.executeJavaScript("document.querySelector('button[aria-label=\"시험 판매 모델\"]').textContent");
  if(sunburst)assert.match(model,/Sunburst/);
  const version=await c.executeJavaScript("document.querySelector('[data-testid=credit-policy]').textContent");
  assert.match(version,/KIE-DEV-/);
  await c.executeJavaScript(`(()=>{const el=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'개발 잠정 가격 검증');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const quotes=[];
  for(const [resolution,credits] of [['1K',8],['2K',13],['4K',20]]) {
    await c.executeJavaScript(`document.querySelector('.credit-fixture-controls button[data-value="${resolution}"]').click()`);
    await wait(c,`document.querySelector('[data-testid=credit-quote]')?.textContent==='${credits}cr'`);
    quotes.push({resolution,credits});
  }
  await c.executeJavaScript("document.querySelector('.credit-fixture-controls button[data-value=\"1K\"]').click()");
  await wait(c,"document.querySelector('[data-testid=credit-quote]')?.textContent==='8cr' && document.querySelector('[data-testid=credit-generate]')?.disabled===false");
  await c.executeJavaScript("document.querySelector('[data-testid=credit-generate]').click()");
  await wait(c,"document.querySelector('.credit-fixture-job')?.dataset.state==='success'");
  const wallet=await c.executeJavaScript("document.querySelector('.credit-fixture-wallet').textContent");
  assert.match(wallet,/22cr.*예약 0cr.*확정 8cr/);
  assert.equal(requests.filter(r=>r.method==='POST'&&r.path==='/api/credit-fixture/jobs').length,1);
  assert.ok(requests.every(r=>!['/api/generate','/api/edit','/api/keys','/api/auth/login'].includes(r.path)));
  await writeFile(join(output,'screen.png'),(await c.capturePage()).toPNG());
  await writeFile(join(output,'result.json'),JSON.stringify({ok:true,model,version,quotes,wallet,visible:win.isVisible(),electron:process.versions.electron,serverPid:health.pid,requests,realProviderCalls:0,domClicks:true,osMouseVerified:false},null,2));
}
