import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';
import {SUBMISSION_GRACE_MS,isUnclearSubmitError} from '../ui/src/lib/runSubmissionGuard.ts';

/**
 * A run is submitted and the server takes it, but the answer never reaches the app (the connection drops, the body cannot be
 * read). The next press must not make a new request id and send the same work (and bill it) a second time: the ledger is asked
 * for the old id first, and the node is not submitted again until the ledger has answered or the request is known never to have
 * arrived. The real store runs against a fake server whose ledger can be told when it "knows" an accepted run.
 */
const yes=(asked,over={})=>async model=>{asked.push(model);return {spendCap:null,dontAsk:false,...over};};
const imageNode=(id,over={})=>({id,type:'imageNode',position:{x:0,y:0},data:{clientId:id,serverNodeId:null,parentServerNodeId:null,imageUrl:null,status:'empty',pendingRequestId:null,prompt:`prompt of ${id}`,...over}});
function setup(f,{nodes,edges=[]}){
 const store=f.runtime.useAppStore,toasts=[];
 store.setState({locale:'en',graphNodes:nodes,graphEdges:edges,activeSessionId:'session',activeSessionGraphVersion:7,sessionLoading:false,provider:'api',imageModel:'gpt-5.6-luna',quality:'high',format:'jpeg',moderation:'auto',getResolvedSize(){return '1024x1024';},imageToolModel:null,reasoningEffort:'low',webSearchEnabled:false,promptMode:'direct',selectedElementIds:[],storyboardActive:false,referenceLimit:5,multimode:false,videoModelSelected:false,activeGenerations:0,inFlight:[],recordGraphHistory(){},scheduleGraphSave(){},async flushGraphSave(){},startInFlightPolling(){},showToast(message,error){toasts.push({message,error:Boolean(error)});},showErrorCard(code){toasts.push({card:code});}});
 return {store,toasts};
}
const estimate={unit:'images',amount:1,source:'subscription-image-count'};
const reuse={policy:'if-same-input',candidate:null,applied:false};
const lane={provider:'oauth',model:'gpt-6-luna',billing:'subscription'};
const planStep=(over)=>({stepId:`stp_${over.nodeId}`,ordinal:0,nodeType:'image.generate',attemptId:`att_${over.nodeId}`,disposition:'run',dependsOn:[],inputsFinal:true,inputHash:'h',estimate,lane,reuse,inputs:[],...over});
const planOf=(requestId,steps,run=steps.length)=>({requestId,mode:'upstream',planHash:'plan-1',summary:{run,reuse:0,unchanged:0,estimate:{byUnit:{images:run},spend:run,unavailableSteps:0}},unchanged:[],spendCap:null,steps});
const attempt=(over={})=>({attemptId:'att_x',number:1,state:'succeeded',supersedes:null,stage:null,reasonCode:null,reason:null,reconcilable:false,result:null,...over});
const stepView=(requestId,nodeId,state,over={})=>({stepId:`stp_${nodeId}`,ordinal:0,nodeId,nodeType:'image.generate',requestId,disposition:'run',dependsOn:[],estimate,reasonCode:null,reason:null,state,inputHash:'h',reuse,reusedFromAttemptId:null,clientSnapshot:null,attempts:[],...over});
const runView=(requestId,state,steps)=>({schema:'imggen2.run/1',runId:'run_1',requestId,sessionId:'session',graphVersion:7,mode:'upstream',source:'graph',state,planHash:'plan-1',summary:null,unchanged:[],spendCap:null,steps});
const result=(id)=>({nodeId:`n_${id}`,filename:`n_${id}.png`,sha256:`sha_${id}`,bytes:3});
const submissions=f=>f.requests.filter(r=>r.method==='POST'&&r.url.endsWith('/api/runs')&&!r.body.dryRun);
const dryRuns=f=>f.requests.filter(r=>r.method==='POST'&&r.url.endsWith('/api/runs')&&r.body.dryRun);
async function drive(f,work,done){let finished=false;void work.then(()=>{finished=true;},()=>{finished=true;});for(let i=0;i<400&&!finished&&!(done?.()??false);i++){await setImmediate();for(const [id,t] of f.timers)if(t.delay===1000)await f.runTimer(id);}if(!done)await work;}

/**
 * The fake server. `answer` is what the submission POST comes to: 'lost' (taken, then the connection drops), 'unreadable'
 * (taken, a 202 with no body), 'refused' (a 409, not taken) or 'ok'. The ledger answers `GET /api/runs?requestId=` with the
 * run only once `visible` is set, as a ledger would after the server had stored it.
 */
function lossyServer(f,{plan,view}){
 const server={answer:'lost',visible:false,taken:new Map()};
 f.route('POST','/api/runs',request=>{
  if(request.body.dryRun)return Response.json(plan(request.body.requestId));
  if(server.answer==='refused')return Response.json({error:{code:'PLAN_CHANGED',message:'The plan changed'}},{status:409});
  server.taken.set(request.body.requestId,request.body);
  if(server.answer==='lost')throw new TypeError('Failed to fetch');
  if(server.answer==='unreadable')return new Response('',{status:202});
  return Response.json(plan(request.body.requestId),{status:202});
 });
 f.route('GET','/api/runs',request=>{const id=new URL(request.url).searchParams.get('requestId');return Response.json({runs:server.visible&&server.taken.has(id)?[view(id)]:[]});});
 return server;
}

/** The "retry the failed cells only" button, answered with a yes when the dialog comes up. Says whether it came up. */
async function pressRetry(f,store,id='b'){
 const detach=f.runtime.attachConfirmHost();
 const work=f.track(store.getState().retryFailedBatchCells(id));
 let finished=false;void work.then(()=>{finished=true;},()=>{finished=true;});
 await drive(f,work,()=>finished||f.runtime.currentConfirm()!==null);
 const asked=f.runtime.currentConfirm()!==null;
 if(asked)f.runtime.settleConfirm(true,{spendCap:null,dontAsk:false});
 await drive(f,work);detach();
 return asked;
}

const threeCells=()=>Array.from({length:3},(_,slot)=>slot===1?{slot,state:'canceled',reasonCode:null,reason:null}:{slot,state:'done',url:`/generated/v${slot}.png`,nodeId:`out_${slot}`});
const failedBatchNode=()=>{const cells=threeCells();return imageNode('b',{n:3,status:'error',batchCells:cells,batchTotal:3,batchImages:cells.filter(c=>c.state==='done').map(c=>({nodeId:c.nodeId,url:c.url}))});};
const retryPlan=id=>planOf(id,[planStep({nodeId:'b',requestId:id})],1);
const retryView=id=>runView(id,'succeeded',[stepView(id,'b','succeeded',{attempts:[attempt({result:result('b')})]})]);
const urls=node=>node.data.batchImages.map(i=>i.url);

test('a retry the server took but never answered is not sent again: the ledger is asked by the same id, and the cells are merged from what it holds',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f,{nodes:[failedBatchNode()]});
  const server=lossyServer(f,{plan:retryPlan,view:retryView});server.visible=true;
  assert.equal(await pressRetry(f,store),true);
  assert.equal(submissions(f).length,1,'one submission: the answer was lost, the work was not sent again');
  const id=submissions(f)[0].body.requestId;
  assert.ok(f.requests.some(r=>r.method==='GET'&&new URL(r.url).searchParams.get('requestId')===id),'the ledger was asked by the id that was sent');
  const data=store.getState().graphNodes[0].data;
  assert.deepEqual(urls(store.getState().graphNodes[0]),['/generated/v0.png','/generated/n_b.png','/generated/v2.png'],'the new image is in the retried slot, the earlier ones are kept');
  assert.deepEqual(data.batchCells.map(c=>c.state),['done','done','done']);
  assert.equal(data.batchRetry,null);assert.ok(!data.runSubmission,'nothing is waiting for an answer any longer');
  assert.equal(store.getState().nodeRunPlan,null);
 });
});

test('pressing "retry the failed cells only" again while the ledger does not know the lost retry yet sends nothing, and follows the run once it does',async()=>{
 await withJobTrackingUi(async f=>{
  const {store,toasts}=setup(f,{nodes:[failedBatchNode()]});
  const server=lossyServer(f,{plan:retryPlan,view:retryView});
  assert.equal(await pressRetry(f,store),true);
  const first=submissions(f)[0].body;
  const held=store.getState().graphNodes[0].data;
  assert.equal(submissions(f).length,1);
  assert.deepEqual(held.runSubmission?.requestId,first.requestId,'the node remembers what it sent');
  assert.deepEqual(held.batchRetry,{requestId:first.requestId,slots:[1]},'and which slot it was for');
  assert.equal(held.recoveryRequestId,first.requestId);
  assert.equal(held.batchCells[1].state,'canceled','the cell still shows what it showed');
  assert.match(toasts.at(-1).message,/not confirmed whether the server took this run/);
  const total=f.requests.filter(r=>r.method==='POST').length;
  // Pressed again: no dialog, no plan, no submission.
  assert.equal(await pressRetry(f,store),false,'no dialog: nothing to confirm while the earlier one is open');
  assert.equal(f.requests.filter(r=>r.method==='POST').length,total,'not a single POST, planning included');
  assert.equal(store.getState().graphNodes[0].data.runSubmission.requestId,first.requestId);
  // The ledger now has the run: the next press follows it instead of sending anything.
  server.visible=true;
  assert.equal(await pressRetry(f,store),false);
  assert.equal(f.requests.filter(r=>r.method==='POST').length,total,'following the run submits nothing');
  const node=store.getState().graphNodes[0];
  assert.deepEqual(urls(node),['/generated/v0.png','/generated/n_b.png','/generated/v2.png']);
  assert.ok(!node.data.runSubmission);assert.equal(node.data.batchRetry,null);assert.equal(node.status??node.data.status,'ready');
 });
});

test('a request the ledger has never known for the whole grace period never arrived: the node is free again and the next press is a new request',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f,{nodes:[failedBatchNode()]});
  const server=lossyServer(f,{plan:retryPlan,view:retryView});
  server.taken.clear();
  assert.equal(await pressRetry(f,store),true);
  const first=submissions(f)[0].body.requestId;
  // It was not stored after all (the fake forgets it), and the ledger stays silent.
  server.taken.clear();
  assert.equal(await pressRetry(f,store),false,'within the grace period it is still blocked');
  f.setNow(f.now()+SUBMISSION_GRACE_MS);
  server.answer='ok';server.visible=true;
  assert.equal(await pressRetry(f,store),true,'after it, the dialog comes up again');
  const sent=submissions(f);
  assert.equal(sent.length,2);assert.notEqual(sent[1].body.requestId,first,'a new request, because the old one never arrived');
  const node=store.getState().graphNodes[0];
  assert.deepEqual(urls(node),['/generated/v0.png','/generated/n_b.png','/generated/v2.png']);
  assert.ok(!node.data.runSubmission);
 });
});

test('a submission the server refuses outright leaves the node as it was and can be pressed again at once',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f,{nodes:[failedBatchNode()]});
  const server=lossyServer(f,{plan:retryPlan,view:retryView});server.answer='refused';
  const before=structuredClone(store.getState().graphNodes[0].data);
  assert.equal(await pressRetry(f,store),true);
  const after=store.getState().graphNodes[0].data;
  assert.ok(!after.runSubmission,'nothing was taken, so nothing is waited for');
  // As the graph is saved: a key that holds nothing is not a difference.
  const saved=data=>JSON.parse(JSON.stringify(data));
  assert.deepEqual(saved(after),saved(before),'every field is as it was (the retry mapping, the ids, the cells)');
  server.answer='ok';server.visible=true;
  assert.equal(await pressRetry(f,store),true,'the dialog comes up again straight away');
  assert.equal(submissions(f).length,2,'the refused POST and the new one');assert.equal(server.taken.size,1,'only the second was ever taken');
 });
});

test('a 202 whose body cannot be read is treated like a lost answer',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f,{nodes:[failedBatchNode()]});
  const server=lossyServer(f,{plan:retryPlan,view:retryView});server.answer='unreadable';server.visible=true;
  assert.equal(await pressRetry(f,store),true);
  assert.equal(submissions(f).length,1);
  assert.deepEqual(urls(store.getState().graphNodes[0]),['/generated/v0.png','/generated/n_b.png','/generated/v2.png']);
 });
});

const chain=()=>({nodes:[imageNode('a'),imageNode('b')],edges:[{id:'e',source:'a',target:'b',sourceHandle:'source-right',targetHandle:'target-left'}]});
const upstreamPlan=id=>planOf(id,[planStep({nodeId:'a',requestId:`${id}.0`}),planStep({nodeId:'b',ordinal:1,requestId:id,dependsOn:['stp_a'],inputsFinal:false})]);
const upstreamView=id=>runView(id,'succeeded',[stepView(`${id}.0`,'a','succeeded',{attempts:[attempt({result:result('a')})]}),stepView(id,'b','succeeded',{attempts:[attempt({result:result('b')})]})]);

test('"run up to this node" whose answer was lost follows the run in the ledger instead of sending it again',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f,chain());const asked=[];
  const server=lossyServer(f,{plan:upstreamPlan,view:upstreamView});server.visible=true;
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes(asked))));
  assert.equal(submissions(f).length,1);
  assert.deepEqual(store.getState().graphNodes.map(n=>[n.data.status,n.data.serverNodeId]),[['ready','n_a'],['ready','n_b']]);
  assert.ok(store.getState().graphNodes.every(n=>!n.data.runSubmission));
 });
});

test('"run up to this node" pressed again before the ledger knows the lost run sends nothing, and asks the user nothing',async()=>{
 await withJobTrackingUi(async f=>{
  const {store,toasts}=setup(f,chain());const asked=[];
  const server=lossyServer(f,{plan:upstreamPlan,view:upstreamView});
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes(asked))));
  const first=submissions(f)[0].body.requestId;
  assert.deepEqual(store.getState().graphNodes.map(n=>[n.data.status,n.data.runSubmission?.requestId]),[['empty',first],['empty',first]],'both nodes of the run are held');
  assert.deepEqual(store.getState().graphNodes.map(n=>n.data.recoveryRequestId),[`${first}.0`,first],'each with the id of its own step');
  const total=f.requests.filter(r=>r.method==='POST').length;
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes(asked))));
  await drive(f,f.track(f.runtime.runNodePlanImpl('a','upstream',store.setState,store.getState,yes(asked))));
  assert.equal(f.requests.filter(r=>r.method==='POST').length,total,'neither node sent anything');
  assert.equal(asked.length,1,'the user was asked once, for the run that was lost');
  assert.match(toasts.at(-1).message,/not confirmed whether the server took this run/);
  server.visible=true;
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes(asked))));
  assert.equal(f.requests.filter(r=>r.method==='POST').length,total);
  assert.deepEqual(store.getState().graphNodes.map(n=>[n.data.status,n.data.serverNodeId]),[['ready','n_a'],['ready','n_b']]);
 });
});

/** The Generate button of a single node: a plain request whose result comes back on the job stream. */
const single=()=>({nodes:[imageNode('image',{prompt:'a harbour'})]});
const singleView=id=>runView(id,'succeeded',[stepView(id,'image','succeeded',{attempts:[attempt({result:result('image')})]})]);
function lostSingle(f,{visible}){
 const server={visible,taken:new Map()};
 f.route('POST','/api/runs',request=>{server.taken.set(request.body.requestId,request.body);throw new TypeError('Failed to fetch');});
 f.route('GET','/api/runs',request=>{const id=new URL(request.url).searchParams.get('requestId');return Response.json({runs:server.visible&&server.taken.has(id)?[singleView(id)]:[]});});
 return server;
}

test('Generate on a single node whose submission was lost follows the run in the ledger instead of sending a new one',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f,single());lostSingle(f,{visible:true});
  await drive(f,f.track(store.getState().runGenerateNodeInPlace('image')));
  assert.equal(submissions(f).length,1);
  const data=store.getState().graphNodes[0].data;
  assert.deepEqual([data.status,data.serverNodeId,data.imageUrl],['ready','n_image','/generated/n_image.png']);
  assert.ok(!data.runSubmission);
 });
});

test('Generate pressed again while the ledger does not know the lost submission sends nothing; once it does, the run is followed',async()=>{
 await withJobTrackingUi(async f=>{
  const {store,toasts}=setup(f,single());const server=lostSingle(f,{visible:false});
  await drive(f,f.track(store.getState().runGenerateNodeInPlace('image')));
  const first=submissions(f)[0].body.requestId;
  assert.equal(store.getState().graphNodes[0].data.runSubmission.requestId,first);
  assert.equal(store.getState().graphNodes[0].data.status,'error');
  assert.match(toasts.at(-1).message,/not confirmed whether the server took this run/);
  assert.equal(await store.getState().runGenerateNodeInPlace('image'),null);
  assert.equal(submissions(f).length,1,'the second press sent nothing');
  server.visible=true;
  await drive(f,f.track(store.getState().runGenerateNodeInPlace('image')));
  assert.equal(submissions(f).length,1,'following the run sends nothing');
  const data=store.getState().graphNodes[0].data;
  assert.deepEqual([data.status,data.serverNodeId],['ready','n_image']);assert.ok(!data.runSubmission);
 });
});

test('a pasted or exported copy of a node does not carry the guard, and a saved graph does not either',async()=>{
 const {sanitizeNodeData}=await import('../ui/src/lib/nodeClipboard.ts');
 const {RUNTIME_DATA_FIELDS}=await import('../shared/workflow/runtimeFields.ts');
 const guarded=imageNode('b',{runSubmission:{requestId:'np_b',at:1},recoveryRequestId:'np_b',batchRetry:{requestId:'np_b',slots:[1]}}).data;
 const copy=sanitizeNodeData(guarded);
 for(const key of ['runSubmission','recoveryRequestId','batchRetry'])assert.equal(key in copy,false,key);
 assert.ok(RUNTIME_DATA_FIELDS.has('runSubmission'),'templates and exported workflows leave it out');
});

test('which failures leave open whether the server took the run: no answer, or a gateway giving up; never an answer that names a code',()=>{
 const answer=(status,code)=>Object.assign(new Error('x'),{status,...(code?{code}:{})});
 assert.equal(isUnclearSubmitError(new TypeError('Failed to fetch')),true,'the connection dropped');
 for(const status of [500,502,503,504,408])assert.equal(isUnclearSubmitError(answer(status)),true,`${status} with no code`);
 for(const status of [400,401,404,409,422,429])assert.equal(isUnclearSubmitError(answer(status)),false,`${status} is the server refusing`);
 assert.equal(isUnclearSubmitError(answer(500,'FAKE_FAILURE')),false,'the app\'s own server said what happened');
 assert.equal(isUnclearSubmitError(answer(502,'NETWORK_FAILED')),false);
 assert.equal(isUnclearSubmitError(new Error('plain')),false);assert.equal(isUnclearSubmitError(null),false);
});
