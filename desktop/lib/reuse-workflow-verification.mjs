import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(c,e){for(let i=0;i<150;i++){if(await c.executeJavaScript(e))return;await pause(100);}throw Error(e);}
async function click(c,e){await wait(c,`!!(${e})`);await c.executeJavaScript(`(${e}).click()`);}
async function snapshot(c){return c.executeJavaScript(`(async()=>{const id=localStorage.getItem('imggen2.activeSessionId');return {session:(await(await fetch('/api/sessions/'+id)).json()).session,refs:localStorage.getItem('imggen2.nodeRefs.v1')}})()`);}
async function choose(c,name){
 await click(c,"[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='템플릿')");
 await click(c,`[...document.querySelectorAll('.node-template-picker__card-main')].find(b=>b.textContent.includes(${JSON.stringify(name)}))`);
 await click(c,"document.querySelector('.node-template-picker__copy')");await wait(c,"!document.querySelector('.node-template-picker')&&document.querySelectorAll('.react-flow__node').length===3");
}
async function seed(c){
 await c.executeJavaScript(`localStorage.setItem('imggen2.locale','ko');localStorage.setItem('imggen2.onboardingDismissed','1');localStorage.setItem('imggen2.workSettingsSeen.v1','1')`);c.reload();
 await wait(c,"!!document.querySelector('.nav-rail')");
 await c.executeJavaScript(`(async()=>{const draft={version:1,presetIds:['cinematic'],insertedPrompts:[],requestOptions:{quality:'high',size:'1536x1024',format:'jpeg'},promptMode:'direct'};
 const ref=await new Promise(async r=>{const reader=new FileReader();reader.onload=()=>r(reader.result);reader.readAsDataURL(await(await fetch('/fixture-reference.png')).blob());});
 const nodes=[{id:'text',type:'textNode',position:{x:0,y:0},data:{nodeType:'text-input',prompt:'Reusable original',workflowDraft:draft}},
 {id:'mpw',type:'mpwNode',position:{x:360,y:0},data:{nodeType:'mpw',prompt:'',mpwEnabled:false,mpwEngine:'codex',mpwModel:'gpt-6-luna',workflowOutput:'OLD FINAL'}},
 {id:'image',type:'imageNode',position:{x:720,y:0},data:{prompt:'',provider:'api',model:'gpt-5.6-luna',size:'1536x1024',workflowDraft:draft,referenceImages:[ref],status:'ready',serverNodeId:'OLD RESULT',pendingRequestId:'OLD JOB',recoveryRequestId:'OLD JOB',imageUrl:'/generated/old.png'}}];
 const edges=[{id:'a',source:'text',target:'mpw',sourceHandle:'prompt-out',targetHandle:'prompt-in'},{id:'b',source:'mpw',target:'image',sourceHandle:'prompt-out',targetHandle:'prompt-in'}];
 const response=await fetch('/api/node-templates',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Fixture reusable source',graph:{nodes,edges}})});if(!response.ok)throw Error(await response.text());})()`);
 await click(c,"[...document.querySelectorAll('.nav-rail button')].find(b=>b.textContent.trim()==='워크플로')");
 await c.executeJavaScript(`(()=>{window.confirm=()=>true;window.prompt=()=> 'Fixture edited workflow';})()`);
 await choose(c,'Fixture reusable source');
 await c.executeJavaScript(`(()=>{const t=document.querySelector('.workflow-node textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'Reusable edited input');t.dispatchEvent(new Event('input',{bubbles:true}));})()`);await pause(200);
 await click(c,"[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='템플릿 저장')");
 await wait(c,"document.body.textContent.includes('템플릿을 저장')");
 await choose(c,'Fixture edited workflow');await pause(1200);
}
export async function verifyReuseWorkflow(c,{phase,output,requests}) {
 if(phase==='template')await seed(c);
 else{await wait(c,"!!document.querySelector('.nav-rail')");await pause(700);await click(c,"[...document.querySelectorAll('.nav-rail button')].find(b=>b.textContent.trim()==='워크플로')");await wait(c,"document.querySelectorAll('.react-flow__node').length===3");}
 await wait(c,"document.querySelector('.workflow-node textarea').value==='Reusable edited input'");
 await wait(c,"document.querySelector('.image-node__model input').value==='gpt-5.6-luna'&&document.querySelector('.workflow-node__controls select').value==='codex'&&document.querySelector('.workflow-node__controls input[type=text],.workflow-node__controls input:not([type])').value==='gpt-6-luna'");
 await wait(c,"document.querySelector('.workflow-draft-settings').textContent.includes('high')&&document.querySelector('.workflow-draft-settings').textContent.includes('jpeg')");
 const state=await snapshot(c),text=state.session.nodes.find(n=>n.data.nodeType==='text-input'),mpw=state.session.nodes.find(n=>n.data.nodeType==='mpw'),image=state.session.nodes.find(n=>!n.data.nodeType);
 assert.equal(text.data.prompt,'Reusable edited input');assert.equal(mpw.data.mpwEnabled,false);assert.equal(mpw.data.workflowOutput,undefined);
 assert.equal(image.data.serverNodeId,null);assert.equal(image.data.imageUrl,null);assert.equal(image.data.recoveryRequestId,undefined);assert.equal(image.data.workflowDraft.requestOptions.quality,'high');assert.equal(image.data.workflowDraft.requestOptions.format,'jpeg');
 assert.equal(JSON.parse(state.refs)[state.session.id][image.id].length,1);assert.ok(!JSON.stringify(state.session.nodes).includes('OLD'));
 if(phase==='template')await writeFile(join(output,'template-expected.json'),JSON.stringify(state));else{const expected=JSON.parse(await readFile(join(output,'template-expected.json'),'utf8'));assert.equal(state.session.id,expected.session.id);assert.deepEqual(state.session.nodes,expected.session.nodes);assert.deepEqual(state.session.edges,expected.session.edges);assert.equal(state.refs,expected.refs);}
 const automatic=requests.filter(r=>r.method==='POST'&&/generate|edit$|mpw\/prepare|credit-fixture\/(quote|jobs)/.test(r.path));assert.equal(automatic.length,0);
 await wait(c,"location.hash==='#node'&&document.querySelectorAll('.react-flow__node').length===3");await pause(200);
 await writeFile(join(output,phase+'.json'),JSON.stringify({ok:true,state,requests,automaticGeneration:0,creditReservations:0},null,2));await writeFile(join(output,phase+'.png'),(await c.capturePage()).toPNG());
}
