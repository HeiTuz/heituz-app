import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(c,e){for(let i=0;i<200;i++){if(await c.executeJavaScript(e))return;await pause(100);}throw Error(e);}
async function view(c){return c.executeJavaScript(`(async()=>{const id=localStorage.getItem('imggen2.activeSessionId');return {session:(await(await fetch('/api/sessions/'+id)).json()).session,status:await(await fetch('/api/credit-fixture/status')).json(),jobs:(await(await fetch('/api/credit-fixture/jobs')).json()).jobs}})()`);}
async function seed(c){
 await c.executeJavaScript(`(async()=>{localStorage.setItem('imggen2.locale','ko');localStorage.setItem('imggen2.onboardingDismissed','1');localStorage.setItem('imggen2.workSettingsSeen.v1','1');
 const {session}=await(await fetch('/api/sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'Node credit mock binding'})})).json();
 const nodes=['success','failed','unknown'].map((outcome,i)=>({id:outcome,x:i*360,y:0,data:{prompt:'Credit mock '+outcome,provider:'kie',model:'gpt-image-2-5-sunburst-text-to-image',size:'kie-sunburst:1:1:1K',creditFixture:{outcome},status:'empty',serverNodeId:null,parentServerNodeId:null,imageUrl:null,pendingRequestId:null}}));
 const res=await fetch('/api/sessions/'+session.id+'/graph',{method:'PUT',headers:{'Content-Type':'application/json','If-Match':String(session.graphVersion)},body:JSON.stringify({nodes,edges:[]})});if(!res.ok)throw Error(await res.text());localStorage.setItem('imggen2.activeSessionId',session.id);})()`);
 await c.loadURL(new URL('/#node',c.getURL()).href);await wait(c,"document.querySelectorAll('.react-flow__node').length===3");
 for(const id of ['success','failed','unknown']){await c.executeJavaScript(`document.querySelector('[data-id=${id}] .image-node__generate').click();document.querySelector('[data-id=${id}] .image-node__generate')?.click()`);await wait(c,id==='success'?"!!document.querySelector('[data-id=success] [data-testid=node-result-settings]')":`!!document.querySelector('[data-id=${id}] .image-node__retry')`);}
 await pause(1200);
}
export async function verifyNodeCredit(c,{phase,output,requests}){
 if(phase==='credit-node')await seed(c);else{await wait(c,"!!document.querySelector('.nav-rail')");await pause(700);await c.executeJavaScript(`[...document.querySelectorAll('.nav-rail button')].find(b=>b.textContent.trim()==='워크플로').click()`);await pause(1200);}
 await wait(c,`[...document.querySelectorAll('[data-id=unknown] button')].some(b=>b.textContent.trim()==='상태 확인')`);
 const state=await view(c);assert.equal(state.jobs.length,3);assert.deepEqual(state.status.wallet,{available:14,held:8,spent:8});
 for(const id of ['success','failed','unknown']){const data=state.session.nodes.find(n=>n.id===id).data,execution=id==='success'?data.resultExecution:data.pendingExecution;
  assert.equal(execution.credit.quote.policyVersion,state.status.policyVersion);assert.equal(execution.credit.job.policyVersion,state.status.policyVersion);assert.equal(execution.credit.job.state,id);assert.equal(execution.credit.input.prompt,'Credit mock '+id);assert.equal(execution.credit.quote.chargeCredits,8);
 }
 if(phase==='credit-node')await writeFile(join(output,'credit-node-expected.json'),JSON.stringify(state));else{const before=JSON.parse(await readFile(join(output,'credit-node-expected.json'),'utf8'));assert.deepEqual(state.jobs,before.jobs);assert.deepEqual(state.session.nodes,before.session.nodes);}
 const posts=requests.filter(r=>r.method==='POST'&&!r.completed&&r.path==='/api/credit-fixture/jobs');assert.equal(posts.length,phase==='credit-node'?3:0);assert.ok(!requests.some(r=>r.method==='POST'&&/node\/generate|mpw\/prepare/.test(r.path)));
 await writeFile(join(output,phase+'.json'),JSON.stringify({ok:true,state,requests,creditJobSubmissions:posts.length,realProviderCalls:0},null,2));await writeFile(join(output,phase+'.png'),(await c.capturePage()).toPNG());
}
