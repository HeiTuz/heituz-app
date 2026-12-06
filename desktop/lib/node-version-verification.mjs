import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(c,e){for(let i=0;i<200;i++){if(await c.executeJavaScript(e))return;await pause(100);}throw Error(e);}
async function snapshot(c){return c.executeJavaScript(`(async()=>{const id=localStorage.getItem('imggen2.activeSessionId');return (await(await fetch('/api/sessions/'+id)).json()).session})()`);}
async function edit(c,selector,value){await c.executeJavaScript(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);await pause(100);}
async function seed(c){
 await c.executeJavaScript(`(async()=>{localStorage.setItem('imggen2.locale','ko');localStorage.setItem('imggen2.onboardingDismissed','1');localStorage.setItem('imggen2.workSettingsSeen.v1','1');
 const {session}=await(await fetch('/api/sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'Execution version fixture'})})).json();
 const ref=await new Promise(async r=>{const reader=new FileReader();reader.onload=()=>r(reader.result);reader.readAsDataURL(await(await fetch('/fixture-reference.png')).blob());});
 const nodes=[{id:'text',x:0,y:0,data:{nodeType:'text-input',prompt:'Original click input'}},{id:'mpw',x:360,y:0,data:{nodeType:'mpw',prompt:'',mpwEnabled:false,mpwEngine:'codex',mpwModel:'gpt-6-luna'}},
 {id:'image',x:720,y:0,data:{prompt:'',provider:'api',model:'gpt-5.6-luna',size:'1536x1024',status:'empty',serverNodeId:null,parentServerNodeId:null,imageUrl:null,pendingRequestId:null,workflowDraft:{version:1,presetIds:[],insertedPrompts:[],requestOptions:{quality:'high',format:'jpeg',size:'1536x1024',webSearchEnabled:false},promptMode:'direct'}}}];
 const edges=[{id:'a',source:'text',target:'mpw',data:{sourceHandle:'prompt-out',targetHandle:'prompt-in'}},{id:'b',source:'mpw',target:'image',data:{sourceHandle:'prompt-out',targetHandle:'prompt-in'}}];
 const res=await fetch('/api/sessions/'+session.id+'/graph',{method:'PUT',headers:{'Content-Type':'application/json','If-Match':String(session.graphVersion)},body:JSON.stringify({nodes,edges})});if(!res.ok)throw Error(await res.text());
 localStorage.setItem('imggen2.nodeRefs.v1',JSON.stringify({[session.id]:{image:[ref]}}));localStorage.setItem('imggen2.activeSessionId',session.id);})()`);await c.loadURL(new URL('/#node',c.getURL()).href);
 await wait(c,"document.querySelectorAll('.react-flow__node').length===3");
 await c.executeJavaScript(`document.querySelector('[data-id=image] .image-node__generate').click()`);
 await wait(c,"document.querySelector('[data-id=image] [data-testid=node-quality]').disabled");
 const pending=await snapshot(c);assert.equal(pending.nodes.find(n=>n.id==='image').data.pendingExecution.request.quality,'high');
 await edit(c,'.workflow-node textarea','New editable draft');await edit(c,'.image-node__model input','gpt-5.4');
 await c.executeJavaScript(`fetch('/fixture-release-version').then(r=>r.json())`);
 await wait(c,"!!document.querySelector('[data-testid=node-result-settings]')");await pause(1200);
}
export async function verifyNodeVersion(c,{phase,output,requests}){
 if(phase==='version')await seed(c);else{await wait(c,"!!document.querySelector('.nav-rail')");await pause(700);await c.executeJavaScript(`[...document.querySelectorAll('.nav-rail button')].find(b=>b.textContent.trim()==='워크플로').click()`);}
 await wait(c,"document.querySelector('.workflow-node textarea').value==='New editable draft'&&document.querySelector('.image-node__model input').value==='gpt-5.4'");
 await wait(c,"!!document.querySelector('[data-testid=node-result-settings]')");
 const state=await snapshot(c),image=state.nodes.find(n=>n.id==='image').data,execution=image.resultExecution;
 assert.equal(image.model,'gpt-5.4');assert.equal(execution.request.model,'gpt-5.6-luna');assert.equal(execution.request.prompt,'Original click input');assert.equal(execution.result.actualPrompt,'Original click input');assert.equal(execution.result.quality,'high');assert.equal(execution.result.format,'jpeg');assert.equal(execution.referenceDigests.length,1);assert.equal(execution.referenceDigests[0].length,64);assert.equal(image.pendingExecution,undefined);
 if(phase==='version')await writeFile(join(output,'version-expected.json'),JSON.stringify(state));else{const saved=JSON.parse(await readFile(join(output,'version-expected.json'),'utf8'));assert.equal(state.id,saved.id);assert.deepEqual(state.nodes,saved.nodes);assert.deepEqual(state.edges,saved.edges);}
 const posts=requests.filter(r=>r.method==='POST'&&!r.completed&&/node\/generate/.test(r.path));assert.equal(posts.length,phase==='version'?1:0);
 assert.ok(!requests.some(r=>r.method==='POST'&&/credit-fixture\/(quote|jobs)|mpw\/prepare/.test(r.path)));
 await wait(c,"location.hash==='#node'&&document.querySelectorAll('.react-flow__node').length===3");await pause(200);
 await writeFile(join(output,phase+'.json'),JSON.stringify({ok:true,state,requests,generationSubmissions:posts.length,creditReservations:0},null,2));await writeFile(join(output,phase+'.png'),(await c.capturePage()).toPNG());
}
