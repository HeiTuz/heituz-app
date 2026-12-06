import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(c,e){for(let i=0;i<150;i++){if(await c.executeJavaScript(e))return;await pause(100);}throw Error(e);}
async function snapshot(c){return c.executeJavaScript(`(async()=>{const id=localStorage.getItem('imggen2.activeSessionId');return (await(await fetch('/api/sessions/'+id)).json()).session})()`);}
async function seed(c){
 await c.executeJavaScript(`(async()=>{localStorage.setItem('imggen2.locale','ko');localStorage.setItem('imggen2.onboardingDismissed','1');localStorage.setItem('imggen2.workSettingsSeen.v1','1');
 const {session}=await(await fetch('/api/sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'Node option fixture'})})).json();
 const nodes=[{id:'editable-api',x:0,y:0,data:{clientId:'editable-api',serverNodeId:null,parentServerNodeId:null,prompt:'Final node input',imageUrl:null,status:'empty',pendingRequestId:null,provider:'api',model:'gpt-5.6-luna',size:'1536x1024'}},
 {id:'managed-model',x:500,y:0,data:{clientId:'managed-model',serverNodeId:null,parentServerNodeId:null,prompt:'Preserved managed input',imageUrl:null,status:'empty',pendingRequestId:null,provider:'kie',model:'gpt-image-2-5-sunburst-text-to-image',size:'kie-sunburst:1:1:1K',workflowDraft:{version:1,presetIds:[],insertedPrompts:[],requestOptions:{quality:'high',format:'jpeg',size:'kie-sunburst:1:1:1K'},promptMode:'direct'}}}];
 const response=await fetch('/api/sessions/'+session.id+'/graph',{method:'PUT',headers:{'Content-Type':'application/json','If-Match':String(session.graphVersion)},body:JSON.stringify({nodes,edges:[]})});if(!response.ok)throw Error(await response.text());
 localStorage.setItem('imggen2.activeSessionId',session.id);})()`);await c.loadURL(new URL('/#node',c.getURL()).href);
 await wait(c,"document.querySelectorAll('.react-flow__node').length===2");
 for(const [test,value] of [['node-quality','high'],['node-format','webp']]){
  await c.executeJavaScript(`(()=>{const select=document.querySelector('[data-id="editable-api"] [data-testid="${test}"]');select.value=${JSON.stringify(value)};select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 }
 await wait(c,"document.querySelector('[data-id=editable-api] [data-testid=node-quality]').value==='high'&&document.querySelector('[data-id=editable-api] [data-testid=node-format]').value==='webp'");await pause(1200);
}
export async function verifyNodeOptions(c,{phase,output,requests}){
 if(phase==='options')await seed(c);
 else{await wait(c,"!!document.querySelector('.nav-rail')");await pause(700);await c.executeJavaScript(`[...document.querySelectorAll('.nav-rail button')].find(b=>b.textContent.trim()==='워크플로').click()`);}
 await wait(c,"document.querySelectorAll('.react-flow__node').length===2");
 const render=await c.executeJavaScript(`(()=>{const api=document.querySelector('[data-id=editable-api]'),managed=document.querySelector('[data-id=managed-model]');return {quality:api.querySelector('[data-testid=node-quality]').value,format:api.querySelector('[data-testid=node-format]').value,qualities:[...api.querySelector('[data-testid=node-quality]').options].map(o=>o.value),managedControls:managed.querySelectorAll('.node-image-options').length};})()`);
 assert.equal(render.quality,'high');assert.equal(render.format,'webp');assert.deepEqual(render.qualities,['low','medium','high']);assert.equal(render.managedControls,0);
 const state=await snapshot(c),api=state.nodes.find(n=>n.id==='editable-api'),managed=state.nodes.find(n=>n.id==='managed-model');
 assert.equal(api.data.workflowDraft.requestOptions.quality,'high');assert.equal(api.data.workflowDraft.requestOptions.format,'webp');assert.equal(api.data.prompt,'Final node input');assert.equal(managed.data.workflowDraft.requestOptions.quality,'high');
 if(phase==='options')await writeFile(join(output,'options-expected.json'),JSON.stringify(state));else{const saved=JSON.parse(await readFile(join(output,'options-expected.json'),'utf8'));assert.equal(state.id,saved.id);assert.deepEqual(state.nodes,saved.nodes);assert.deepEqual(state.edges,saved.edges);}
 assert.ok(!requests.some(r=>r.method==='POST'&&/generate|mpw\/prepare|credit-fixture\/(quote|jobs)/.test(r.path)));
 await wait(c,"location.hash==='#node'&&document.querySelectorAll('.react-flow__node').length===2");await pause(200);
 await writeFile(join(output,phase+'.json'),JSON.stringify({ok:true,render,state,requests,automaticGeneration:0,creditReservations:0},null,2));await writeFile(join(output,phase+'.png'),(await c.capturePage()).toPNG());
}
