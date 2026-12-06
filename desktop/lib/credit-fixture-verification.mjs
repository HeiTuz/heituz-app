import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function wait(c,expression) {
  for(let i=0;i<150;i++){if(await c.executeJavaScript(expression))return;await pause(100);}
  throw Error('Credit fixture UI timed out: '+expression);
}
async function snapshot(win,output,name) {
  const view=await win.webContents.executeJavaScript(`({quote:document.querySelector('[data-testid=credit-quote]')?.textContent,
    state:document.querySelector('.credit-fixture-job')?.dataset.state??null,wallet:document.querySelector('.credit-fixture-wallet')?.textContent,
    generateDisabled:document.querySelector('[data-testid=credit-generate]')?.disabled,error:document.querySelector('.credit-fixture-error')?.textContent??null,
    supplierVisible:/KIE|OAuth|API 키|Codex|Claude/.test(document.body.innerText)})`);
  assert.equal(view.supplierVisible,false);
  await writeFile(join(output,name+'.png'),(await win.webContents.capturePage()).toPNG());return {name,...view};
}
async function choose(c,label,value) {
  await c.executeJavaScript(`document.querySelector('button[aria-label=${JSON.stringify(label)}]').click()`);
  await wait(c,`[...document.querySelectorAll('[role=option]')].some(el=>el.textContent.includes(${JSON.stringify(value)}))`);
  await c.executeJavaScript(`[...document.querySelectorAll('[role=option]')].find(el=>el.textContent.includes(${JSON.stringify(value)})).click()`);
}
async function generate(c,state) {
  await wait(c,"document.querySelector('[data-testid=credit-generate]')?.disabled===false");
  await c.executeJavaScript("document.querySelector('[data-testid=credit-generate]').click();document.querySelector('[data-testid=credit-generate]').click()");
  await wait(c,`document.querySelector('.credit-fixture-job')?.dataset.state===${JSON.stringify(state)}`);
}
async function configuredFlow(win,output) {
  const c=win.webContents,shots=[];
  await wait(c,"document.querySelector('[data-testid=credit-quote]')?.textContent==='7cr'");
  await choose(c,'시험 판매 모델','시험 모델 B');await wait(c,"document.querySelector('[data-testid=credit-quote]')?.textContent==='9cr'");
  await c.executeJavaScript("document.querySelector('.credit-fixture-controls button[data-value=\"2K\"]').click()");
  await wait(c,"document.querySelector('[data-testid=credit-quote]')?.textContent==='12cr'");shots.push(await snapshot(win,output,'quote'));
  await generate(c,'accepted');await wait(c,"document.querySelector('.credit-fixture-wallet')?.textContent.includes('예약 12cr')");shots.push(await snapshot(win,output,'reserved'));
  await wait(c,"document.querySelector('.credit-fixture-job')?.dataset.state==='success'");shots.push(await snapshot(win,output,'success'));
  await choose(c,'개발 시험 결과','실패·예약 해제');await generate(c,'failed');shots.push(await snapshot(win,output,'failed'));
  await choose(c,'개발 시험 결과','unknown');await generate(c,'unknown');shots.push(await snapshot(win,output,'unknown'));
  await choose(c,'시험 판매 모델','시험 모델 A');await wait(c,"document.querySelector('[data-testid=credit-quote]')?.textContent==='10cr'");
  await c.executeJavaScript("document.querySelector('[data-testid=credit-generate]').click()");
  await wait(c,"document.querySelector('.credit-fixture-error')?.textContent.includes('잔액이 부족')");shots.push(await snapshot(win,output,'insufficient'));
  return shots;
}
export async function verifyCreditFixtureWindow(win,root,health,requests,port) {
  const output=join(root,'output/credit-ui/electron',String(port)),c=win.webContents;await mkdir(output,{recursive:true});
  await wait(c,"!!document.querySelector('.credit-fixture') && document.querySelector('.credit-fixture-wallet')?.textContent.includes('30cr')");
  await c.executeJavaScript(`(()=>{const el=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'로컬 시험 프롬프트');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  let shots;
  if(port===34336){await wait(c,"document.querySelector('.composer textarea')?.value==='로컬 시험 프롬프트'");await pause(400);assert.ok(requests.some(r=>r.method==='POST'&&r.path==='/api/credit-fixture/quote'));await wait(c,"document.querySelector('.credit-fixture-error')?.textContent.includes('가격이 설정되지')");shots=[await snapshot(win,output,'missing-price')];assert.equal(shots[0].generateDisabled,true);}
  else shots=await configuredFlow(win,output);
  const posts=requests.filter(r=>r.method==='POST'&&r.path==='/api/credit-fixture/jobs');
  assert.equal(posts.length,port===34336?0:4);
  assert.ok(requests.every(r=>!['/api/generate','/api/edit','/api/keys','/api/auth/login'].includes(r.path)));
  await writeFile(join(output,'result.json'),JSON.stringify({ok:true,electron:process.versions.electron,pid:process.pid,rendererPid:c.getOSProcessId(),
    serverPid:health.pid,visible:win.isVisible(),shots,requests,fixtureJobPosts:posts.length,realProviderCalls:0,domClicks:true,osMouseVerified:false},null,2));
}
