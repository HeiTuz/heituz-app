import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function wait(c,expression) {
  for(let i=0;i<150;i++){if(await c.executeJavaScript(expression))return;await pause(100);}
  throw Error('Credit restart UI timed out: '+expression);
}
async function view(c) {
  return c.executeJavaScript(`({jobs:[...document.querySelectorAll('[data-testid=credit-select-job]')].map(el=>({id:el.dataset.jobId,label:el.textContent})),
    wallet:document.querySelector('.credit-fixture-wallet')?.textContent,state:document.querySelector('.credit-fixture-job')?.dataset.state,
    downloads:document.querySelectorAll('.credit-fixture-library a').length})`);
}
async function choose(c,value) {
  await c.executeJavaScript(`document.querySelector('button[aria-label="개발 시험 결과"]').click()`);
  await wait(c,`[...document.querySelectorAll('[role=option]')].some(el=>el.textContent.includes(${JSON.stringify(value)}))`);
  await c.executeJavaScript(`[...document.querySelectorAll('[role=option]')].find(el=>el.textContent.includes(${JSON.stringify(value)})).click()`);
}
async function submit(c,state) {
  await wait(c,"document.querySelector('[data-testid=credit-generate]')?.disabled===false");
  await c.executeJavaScript("document.querySelector('[data-testid=credit-generate]').click()");
  await wait(c,`document.querySelector('.credit-fixture-job')?.dataset.state===${JSON.stringify(state)}`);
}
async function prepare(c) {
  await wait(c,"document.querySelector('.credit-fixture-wallet')?.textContent.includes('30cr')");
  await c.executeJavaScript(`(()=>{const el=document.querySelector('.composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'재시작 저장 시험');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await submit(c,'success');await wait(c,"document.querySelectorAll('.credit-fixture-library a').length===1");
  await choose(c,'unknown');await submit(c,'unknown');
  await choose(c,'완료');await submit(c,'accepted');
  const result=await view(c);assert.equal(result.jobs.length,3);assert.equal(result.downloads,1);
  assert.match(result.wallet,/잔액 9cr.*예약 14cr.*확정 7cr/);return result;
}
async function resume(c,output) {
  await wait(c,"document.querySelectorAll('[data-testid=credit-select-job]').length===3");
  const previous=JSON.parse(await readFile(join(output,'prepare.json'),'utf8'));
  const restored=await view(c);assert.deepEqual(restored.jobs.map(j=>j.id),previous.view.jobs.map(j=>j.id));
  await wait(c,"document.querySelectorAll('.credit-fixture-library a').length===2");
  const done=await view(c);assert.match(done.wallet,/잔액 9cr.*예약 7cr.*확정 14cr/);
  assert.ok(done.jobs.some(job=>job.label.includes('unknown')));
  const files=await c.executeJavaScript(`Promise.all([...document.querySelectorAll('.credit-fixture-library a')].map(async el=>{const r=await fetch(el.href);return {ok:r.ok,type:r.headers.get('content-type'),bytes:(await r.arrayBuffer()).byteLength};}))`);
  assert.equal(files.length,2);for(const file of files){assert.equal(file.ok,true);assert.match(file.type,/image\/png/);assert.ok(file.bytes>100);}
  return {...done,restored,files};
}
export async function verifyCreditFixtureRestart(win,root,health,requests,phase) {
  const output=join(root,'output/credit-ui/restart'),c=win.webContents;await mkdir(output,{recursive:true});
  await wait(c,"!!document.querySelector('.credit-fixture-wallet')");
  const result=phase==='prepare'?await prepare(c):await resume(c,output);
  const submits=requests.filter(r=>r.method==='POST'&&r.path==='/api/credit-fixture/jobs').length;
  assert.equal(submits,phase==='prepare'?3:0);
  assert.ok(requests.every(r=>!['/api/generate','/api/edit','/api/keys','/api/auth/login'].includes(r.path)));
  await writeFile(join(output,phase+'.png'),(await c.capturePage()).toPNG());
  await writeFile(join(output,phase+'.json'),JSON.stringify({ok:true,phase,electron:process.versions.electron,pid:process.pid,
    rendererPid:c.getOSProcessId(),serverPid:health.pid,visible:win.isVisible(),view:result,jobPosts:submits,requests,realProviderCalls:0},null,2));
}
