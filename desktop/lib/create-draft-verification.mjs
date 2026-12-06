import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function wait(c,e){for(let i=0;i<200;i++){if(await c.executeJavaScript(e))return;await pause(100);}throw Error(e);}
async function click(c,e){await wait(c,`!!(${e})`);await c.executeJavaScript(`(${e}).click()`);}
async function setText(c,selector,text){await c.executeJavaScript(`(()=>{const t=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify(text)});t.dispatchEvent(new Event('input',{bubbles:true}));})()`);await pause(100);}
async function snapshot(c){return c.executeJavaScript(`(async()=>{const id=localStorage.getItem('imggen2.activeSessionId');return {session:(await(await fetch('/api/sessions/'+id)).json()).session,refs:localStorage.getItem('imggen2.nodeRefs.v1')}})()`);}
async function seed(c,output){
  await c.executeJavaScript(`localStorage.setItem('imggen2.locale','ko');localStorage.setItem('imggen2.onboardingDismissed','1');localStorage.setItem('imggen2.workSettingsSeen.v1','1');localStorage.setItem('imggen2.mpw.settings.v1',JSON.stringify({enabled:true,engine:'codex',models:{codex:'gpt-6-luna',claude:'fixture-claude'}}));`);
  c.reload();await wait(c,"!!document.querySelector('.composer__textarea')");
  await click(c,"document.querySelector('.gen-provider-model__select--provider button')");
  await click(c,"[...document.querySelectorAll('[role=option]')].find(b=>b.textContent.includes('GPT API'))");
  await click(c,"[...document.querySelectorAll('.option-btn')].find(b=>b.textContent.includes('1536×1024'))");
  await click(c,"[...document.querySelectorAll('.option-btn')].find(b=>b.textContent.includes('높음'))");
  await click(c,"[...document.querySelectorAll('.option-btn')].find(b=>b.textContent.trim()==='JPEG')");
  await setText(c,'.composer__textarea','Editable workflow original');
  await c.executeJavaScript(`(async()=>{const blob=await(await fetch('/fixture-reference.png')).blob();const input=document.querySelector('.create-workspace input[type=file]');const dt=new DataTransfer();dt.items.add(new File([blob],'synthetic-reference.png',{type:'image/png'}));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await wait(c,"document.querySelector('.create-workspace').textContent.includes('첨부 이미지: 1')");
  await click(c,"[...document.querySelectorAll('.create-workspace__tasks button')].find(b=>b.textContent==='워크플로에서 열기')");
  await wait(c,"document.querySelectorAll('.react-flow__node').length===3");
  await click(c,"[...document.querySelectorAll('.nav-rail button')].find(b=>b.textContent.trim()==='만들기')");
  await click(c,"[...document.querySelectorAll('.create-workspace__tasks button')].find(b=>b.textContent==='워크플로에서 열기')");
  await wait(c,"document.querySelectorAll('.react-flow__node').length===3");
  await setText(c,'.workflow-node textarea','Edited workflow original');await pause(1200);
  await writeFile(join(output,'draft-expected.json'),JSON.stringify(await snapshot(c),null,2));
}
export async function verifyCreateDraft(c,{phase,output,requests}) {
  if(phase==='draft')await seed(c,output);
  else {await wait(c,"!!document.querySelector('.nav-rail')");await click(c,"[...document.querySelectorAll('.nav-rail button')].find(b=>b.textContent.trim()==='워크플로')");await wait(c,"document.querySelectorAll('.react-flow__node').length===3");}
  await wait(c,"document.querySelector('.workflow-node textarea').value==='Edited workflow original'");
  const actual=await snapshot(c),expected=JSON.parse(await readFile(join(output,'draft-expected.json'),'utf8'));
  assert.deepEqual(actual.session.nodes,expected.session.nodes);assert.deepEqual(actual.session.edges,expected.session.edges);assert.equal(actual.refs,expected.refs);
  const text=actual.session.nodes.find(n=>n.data.nodeType==='text-input'),mpw=actual.session.nodes.find(n=>n.data.nodeType==='mpw'),image=actual.session.nodes.find(n=>!n.data.nodeType);
  // The seed turns MPW on, so the form draws three nodes; the MPW node carries no switch of its own any more.
  // A draft the form draws binds only its own options: it has no `presetIds` key at all, so only "no preset" is asserted.
  assert.equal(text.data.prompt,'Edited workflow original');assert.equal(mpw.data.mpwEnabled,undefined);assert.equal(mpw.data.mpwModel,'gpt-6-luna');
  assert.equal(image.data.provider,'api');assert.equal(image.data.size,'1536x1024');assert.equal(image.data.workflowDraft.requestOptions.quality,'high');assert.equal(image.data.workflowDraft.requestOptions.format,'jpeg');assert.ok(!image.data.workflowDraft.presetIds?.length);
  assert.equal(JSON.parse(actual.refs)[actual.session.id][image.id].length,1);
  assert.ok(!requests.some(r=>r.method==='POST'&&/generate|edit|mpw\/prepare|credit-fixture\/(quote|jobs)/.test(r.path)));
  await writeFile(join(output,phase+'.png'),(await c.capturePage()).toPNG());
  await writeFile(join(output,phase+'.json'),JSON.stringify({ok:true,requests,state:actual,automaticGeneration:0,creditReservations:0},null,2));
}
