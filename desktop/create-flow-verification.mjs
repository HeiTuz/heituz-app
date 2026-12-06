import {verifyNodeCredit} from './lib/node-credit-verification.mjs';
import {app,BrowserWindow,session} from 'electron';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {verifyCreateDraft} from './lib/create-draft-verification.mjs';
import {verifyReuseWorkflow} from './lib/reuse-workflow-verification.mjs';
import {verifyNodeVersion} from './lib/node-version-verification.mjs';
import {verifyNodeOptions} from './lib/node-options-verification.mjs';
const {IMGGEN2_FLOW_ORIGIN:origin,IMGGEN2_FLOW_OUTPUT:output,IMGGEN2_FLOW_PROFILE:profile,IMGGEN2_FLOW_PHASE:phase}=process.env;
assert.match(origin??'',/^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(output&&profile&&['seed','reopen','credit','draft','draft-reopen','template','template-reopen','options','options-reopen','version','version-reopen','credit-node','credit-node-reopen'].includes(phase));
app.setPath('userData',profile);app.commandLine.appendSwitch('disable-background-networking');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function wait(c,expression){for(let i=0;i<200;i++){if(await c.executeJavaScript(expression))return;await pause(100);}throw Error(expression);}
async function click(c,expression){await wait(c,`!!(${expression})`);await c.executeJavaScript(`(${expression}).click()`);}
async function assertCustomer(c){
  const displayed=await c.executeJavaScript(`document.body.innerText+' '+[...document.querySelectorAll('[title],[aria-label]')].map(e=>(e.title||'')+' '+(e.getAttribute('aria-label')||'')).join(' ')`);
  assert.ok(!/\bkie\b|\bfal\b|api\.kie\.ai|fal\.run|gpt-image-2(?:-5-sunburst)?-text-to-image|KIE-DEV/i.test(displayed),'Supplier diagnostics leaked into customer display');
}
async function seed(c){
  await click(c,"document.querySelector('.gen-provider-model__select--provider button')");
  await click(c,"[...document.querySelectorAll('[role=option]')].find(b=>b.textContent.trim()==='서비스')");
  await click(c,"document.querySelector('.gen-provider-model__select--model button')");
  await click(c,"[...document.querySelectorAll('[role=option]')].find(b=>b.textContent.trim()==='GPT Image 2.5 Sunburst')");
  await click(c,"[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='4K')");
  await assertCustomer(c);await writeFile(join(output,'customer-input.png'),(await c.capturePage()).toPNG());
  await click(c,"[...document.querySelectorAll('.nav-rail button')].find(b=>b.textContent.trim()==='설정')");
  await wait(c,"!!document.querySelector('.settings-workspace')");await assertCustomer(c);
  assert.ok((await c.executeJavaScript('document.body.innerText')).includes('Codex'));
  await writeFile(join(output,'customer-settings.png'),(await c.capturePage()).toPNG());
  await click(c,"[...document.querySelectorAll('.nav-rail button')].find(b=>b.textContent.trim()==='만들기')");
  await c.executeJavaScript(`const t=document.querySelector('.composer__textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'Native mock original input');t.dispatchEvent(new Event('input',{bubbles:true}));`);
  await pause(100);await wait(c,"!document.querySelector('.generate-btn').disabled");await click(c,"document.querySelector('.generate-btn')");
  await wait(c,"!!document.querySelector('.result-img[src*=\"/generated/\"]')");
  await click(c,"[...document.querySelectorAll('.nav-rail button')].find(b=>b.textContent.trim()==='라이브러리')");
  await wait(c,"!!document.querySelector('.gallery__tile')");
  await assertCustomer(c);await writeFile(join(output,'customer-library.png'),(await c.capturePage()).toPNG());
  await c.executeJavaScript(`const tile=document.querySelector('.gallery__tile');tile.focus();tile.click();`);
  await wait(c,"!document.querySelector('.gallery-backdrop')");
  await click(c,"document.querySelector('button[title=\"생성 세부 정보와 출처를 표시합니다\"]')");
  await wait(c,"!!document.querySelector('.metadata-modal')");await assertCustomer(c);
  await wait(c,"document.querySelector('.metadata-modal').textContent.includes('64×64')");
  await writeFile(join(output,'customer-details.png'),(await c.capturePage()).toPNG());
  await c.executeJavaScript(`document.querySelector('.metadata-modal').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));`);
  await wait(c,"!document.querySelector('.metadata-modal')");
  await click(c,"document.querySelector('button[title=\"이 이미지를 Node Mode의 준비된 첫 노드로 보냅니다\"]')");
  await wait(c,"document.querySelectorAll('.react-flow__node').length===1");await pause(1500);
}
async function verifyCredit(c){
  await wait(c,"!!document.querySelector('[data-testid=credit-quote]')");
  await click(c,"document.querySelector('[aria-label=\"시험 판매 모델\"]')");
  await click(c,"[...document.querySelectorAll('[role=option]')].find(b=>b.textContent.trim()==='GPT Image 2.5 Sunburst')");
  await c.executeJavaScript(`const t=document.querySelector('.composer__textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'Customer credit mock');t.dispatchEvent(new Event('input',{bubbles:true}));`);
  await wait(c,"document.querySelector('[data-testid=credit-quote]').textContent==='8cr'");
  await click(c,"document.querySelector('[aria-label=\"개발 시험 결과\"]')");
  await click(c,"[...document.querySelectorAll('[role=option]')].find(b=>b.textContent.includes('unknown'))");
  await wait(c,"!document.querySelector('[data-testid=credit-generate]').disabled");
  await click(c,"document.querySelector('[data-testid=credit-generate]')");
  await wait(c,"!!document.querySelector('.credit-fixture-job[data-state=unknown]')");
  await assertCustomer(c);
  await writeFile(join(output,'customer-credit.png'),(await c.capturePage()).toPNG());
  await writeFile(join(output,'credit.json'),JSON.stringify({ok:true,quoteCredits:8,outcome:'unknown',supplierDisplayAbsent:true,realProviderCalls:0},null,2));
}
async function verify(){
  await app.whenReady();const requests=[];let contents;
  try{
    session.defaultSession.webRequest.onBeforeRequest((d,cb)=>{if(d.url.startsWith(origin+'/'))requests.push({method:d.method,path:new URL(d.url).pathname});cb({cancel:!d.url.startsWith(origin+'/')&&d.url!=='about:blank'});});
    session.defaultSession.webRequest.onCompleted(d=>{if(d.url.startsWith(origin+'/'))requests.push({completed:true,status:d.statusCode,method:d.method,path:new URL(d.url).pathname});});
    const win=new BrowserWindow({width:1440,height:1000,show:true,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}}),c=win.webContents;
    contents=c;await win.loadURL(origin+(['template-reopen','options-reopen','version','version-reopen','credit-node','credit-node-reopen'].includes(phase)?'/#node':'/#create'));
    if(phase.startsWith('credit-node')){await verifyNodeCredit(c,{phase,output,requests});return;}
    if(phase.startsWith('version')){await verifyNodeVersion(c,{phase,output,requests});return;}
    if(phase.startsWith('options')){await verifyNodeOptions(c,{phase,output,requests});return;}
    if(phase.startsWith('template')){await verifyReuseWorkflow(c,{phase,output,requests});return;}
    if(phase.startsWith('draft')){await verifyCreateDraft(c,{phase,output,requests});return;}
    if(phase==='credit'){await verifyCredit(c);return;}
    if(phase==='seed'){
      await c.executeJavaScript(`localStorage.setItem('imggen2.locale','ko');localStorage.setItem('imggen2.themeMode','light');localStorage.setItem('imggen2.onboardingDismissed','1');localStorage.setItem('imggen2.workSettingsSeen.v1','1');localStorage.setItem('imggen2.mpw.settings.v1',JSON.stringify({enabled:false,engine:'codex',models:{}}));`);
      c.reload();await wait(c,"!!document.querySelector('.composer__textarea')");await seed(c);
    }else{await wait(c,"!!document.querySelector('.nav-rail')");await click(c,"[...document.querySelectorAll('.nav-rail button')].find(b=>b.textContent.trim()==='워크플로')");await wait(c,"document.querySelectorAll('.react-flow__node').length===1");}
    await wait(c,"[...document.querySelectorAll('.node-canvas img')].some(i=>i.src.includes('/generated/')&&i.complete&&i.naturalWidth===64)");
    const state=await c.executeJavaScript(`({filename:new URL([...document.querySelectorAll('.node-canvas img')].find(i=>i.src.includes('/generated/')&&i.naturalWidth===64).src).pathname.split('/').pop(),sessionId:localStorage.getItem('imggen2.activeSessionId'),nodes:document.querySelectorAll('.react-flow__node').length,text:document.querySelector('.node-canvas').textContent})`);
    assert.ok(state.text.includes('Native mock original input'));assert.ok(state.sessionId);
    await assertCustomer(c);
    if(phase==='reopen'){
      const expected=JSON.parse(await readFile(join(output,'seed.json'),'utf8'));
      assert.equal(state.filename,expected.filename);assert.equal(state.sessionId,expected.sessionId);
      assert.equal(requests.filter(r=>r.method==='POST'&&r.path==='/api/generate').length,0);
    }
    await writeFile(join(output,phase+'.png'),(await c.capturePage()).toPNG());
    await writeFile(join(output,phase+'.json'),JSON.stringify({ok:true,...state,requests,electron:process.versions.electron,visible:win.isVisible()},null,2));
    await session.defaultSession.flushStorageData();
  }catch(error){console.error(error);if(contents){await writeFile(join(output,phase+'-error.png'),(await contents.capturePage()).toPNG());await writeFile(join(output,phase+'-error.json'),JSON.stringify({error:String(error),requests,dom:await contents.executeJavaScript('document.body.innerText')},null,2));}app.exit(1);return;}finally{app.quit();}
}
void verify();
