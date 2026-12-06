import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';

/**
 * A node whose earlier generation may have been billed is shown as such: no retry, "check again"
 * (reads only) and an explicit, confirmed "generate anew". The server's ledger is the authority;
 * these tests drive the real store against a fake server.
 */
function setup(f){
 const store=f.runtime.useAppStore,toasts=[];
 const image={id:'image',type:'imageNode',position:{x:0,y:0},data:{clientId:'image',serverNodeId:null,parentServerNodeId:null,imageUrl:null,status:'empty',pendingRequestId:null,prompt:'a harbour'}};
 store.setState({graphNodes:[image],graphEdges:[],activeSessionId:'session',activeSessionGraphVersion:3,sessionLoading:false,provider:'api',imageModel:'gpt-5.6-luna',quality:'high',format:'jpeg',moderation:'auto',getResolvedSize(){return '1024x1024';},imageToolModel:null,reasoningEffort:'low',webSearchEnabled:false,promptMode:'direct',selectedElementIds:[],storyboardActive:false,referenceLimit:5,multimode:false,videoModelSelected:false,activeGenerations:0,inFlight:[],recordGraphHistory(){},scheduleGraphSave(){},async flushGraphSave(){},startInFlightPolling(){},showToast(message,error){toasts.push({message,error:Boolean(error)});},showErrorCard(code){toasts.push({card:code});}});
 return {store,toasts};
}
async function until(f,predicate){for(let i=0;i<200;i++){if(predicate())return;for(const [id,t] of f.timers)if(t.delay===50)await f.runTimer(id);await setImmediate();}assert.ok(predicate(),'fixture did not reach the expected state');}
const posts=f=>f.requests.filter(r=>r.method==='POST'&&r.url.endsWith('/api/runs'));
async function start(f,store){f.route('POST','/api/runs',()=>Response.json({},{status:202}));const running=f.track(store.getState().runGenerateNodeInPlace('image'));await until(f,()=>f.ledger.events.some(e=>e.startsWith('stream:create')));f.openStream();await until(f,()=>posts(f).length>0);return {running,request:posts(f)[0].node,submission:posts(f)[0].body};}
const attempt=(over={})=>({attemptId:'att_1',number:1,state:'unknown',supersedes:null,stage:'settled',reasonCode:'NETWORK_FAILED',reconcilable:false,...over});
const run=(requestId,state,attempts,extra={})=>({schema:'imggen2.run/1',runId:'run_1',requestId,state,steps:[{nodeId:'image',clientSnapshot:null,reuse:{policy:'never',candidate:null,applied:false},attempts,...extra}]});
const heldNode=(store,over={})=>{const node=store.getState().graphNodes[0];store.setState({graphNodes:[{...node,data:{...node.data,status:'error',ledgerHold:{requestId:'req-held',runId:'run_1',attemptId:'att_1',state:'unknown',stage:'settled',reasonCode:'NETWORK_FAILED',reconcilable:true},...over}}]});};

test('an error whose ledger outcome is unknown is shown as unknown whatever its code says: no retry, and the holding attempt is remembered',async()=>{
 await withJobTrackingUi(async f=>{const {store,toasts}=setup(f);store.setState({locale:'en'});const {running,request}=await start(f,store);
  f.route('GET','/api/runs',()=>Response.json({runs:[run(request.requestId,'unknown',[attempt({reconcilable:true})])]}));
  f.emit('error',{requestId:request.requestId,code:'NETWORK_FAILED',error:'The connection ended',status:502,outcome:'unknown',runId:'run_1',attemptId:'att_1'});await running;
  const data=store.getState().graphNodes[0].data;
  assert.equal(data.status,'error');assert.equal(data.errorInfo.code,'JOB_TRACKING_TIMEOUT','the same display as a reopened unknown run');assert.equal(data.errorInfo.retryable,false);
  assert.deepEqual([data.ledgerHold.attemptId,data.ledgerHold.state,data.ledgerHold.reconcilable],['att_1','unknown',true]);
  assert.deepEqual(toasts.map(t=>t.message),['Job tracking expired; upstream completion is unknown. Inspect history before retrying.'],'the unknown-outcome notice, not a network error card');
  assert.equal(posts(f).length,1);
 });
});
test('the same code without an unknown outcome is an ordinary failure that may be retried',async()=>{
 await withJobTrackingUi(async f=>{const {store,toasts}=setup(f);const {running,request}=await start(f,store);
  f.emit('error',{requestId:request.requestId,code:'NETWORK_FAILED',error:'The connection ended',status:502});await running;
  const data=store.getState().graphNodes[0].data;
  assert.equal(data.errorInfo.code,'NETWORK_FAILED');assert.equal(data.ledgerHold??null,null);assert.deepEqual(toasts.map(t=>t.card),['NETWORK_FAILED']);
 });
});
test('an unknown outcome is shown as unknown even when the ledger cannot be asked',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);const {running,request}=await start(f,store);
  f.route('GET','/api/runs',()=>new Response('{}',{status:500}));
  f.emit('error',{requestId:request.requestId,code:'PROVIDER_RECEIPT_LOST',error:'lost',status:502,outcome:'unknown'});await running;
  const data=store.getState().graphNodes[0].data;assert.equal(data.errorInfo.code,'JOB_TRACKING_TIMEOUT');assert.equal(data.errorInfo.retryable,false);assert.equal(data.ledgerHold??null,null);
 });
});
test('a server that refuses because the node is held by an attempt in doubt puts the node in the held state and sends nothing more',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);store.setState({locale:'en'});
  f.route('POST','/api/runs',()=>Response.json({error:{code:'RUN_STEP_UNCERTAIN',message:'An earlier generation of this node may have finished',details:{runId:'run_9',requestId:'req-old',attemptId:'att_9',state:'accepted',stage:'resume-pending',reconcilable:true}}},{status:409}));
  const id=await store.getState().runGenerateNodeInPlace('image');assert.equal(id,null);
  const data=store.getState().graphNodes[0].data;
  assert.equal(data.status,'error');assert.equal(data.pendingRequestId,null);assert.deepEqual([data.ledgerHold.requestId,data.ledgerHold.attemptId,data.ledgerHold.state,data.ledgerHold.reconcilable],['req-old','att_9','accepted',true]);
  assert.equal(data.errorInfo.code,'RUN_STEP_UNCERTAIN');assert.equal(data.errorInfo.retryable,false);assert.equal(f.runtime.refusalMessageKey(data.errorInfo.code),'toast.nodeHeldUncertain');
  assert.equal(posts(f).length,1,'one refused submission, not repeated');
 });
});
test('check again: a result found on the server restores the node and releases the hold, without submitting anything',async()=>{
 await withJobTrackingUi(async f=>{const {store,toasts}=setup(f);heldNode(store);
  const found=run('req-held','succeeded',[attempt({state:'succeeded',reconcilable:false,result:{nodeId:'n_found',filename:'n_found.png',sha256:'ab',bytes:3}})]);
  f.route('POST','/api/runs/req-held/reconcile',()=>Response.json({action:'settled-from-files',lookupStarted:false,run:found}));
  await store.getState().reconcileNodeHold('image');
  const data=store.getState().graphNodes[0].data;assert.equal(data.status,'ready');assert.equal(data.imageUrl,'/generated/n_found.png');assert.equal(data.serverNodeId,'n_found');assert.equal(data.ledgerHold,null);
  assert.equal(posts(f).length,0);assert.equal(toasts.at(-1).error,false);
 });
});
test('check again with nothing new keeps the hold, says so, and can be pressed again',async()=>{
 await withJobTrackingUi(async f=>{const {store,toasts}=setup(f);store.setState({locale:'en'});heldNode(store);let calls=0;
  f.route('POST','/api/runs/req-held/reconcile',()=>{calls++;return Response.json({action:'still-unknown',lookupStarted:false,run:run('req-held','unknown',[attempt({reconcilable:true})])});});
  await store.getState().reconcileNodeHold('image');await store.getState().reconcileNodeHold('image');
  const data=store.getState().graphNodes[0].data;assert.equal(calls,2);assert.equal(data.status,'error');assert.equal(data.ledgerHold.attemptId,'att_1');assert.equal(data.ledgerHold.checking,false);
  assert.deepEqual(toasts.map(t=>t.message),['The result still cannot be confirmed.','The result still cannot be confirmed.']);assert.equal(posts(f).length,0);
 });
});
test('check again on an accepted task: the server starts the lookup, the app follows it until the result is stored',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);heldNode(store,{state:'accepted',stage:'resume-pending'});
  const polls=[run('req-held','running',[attempt({state:'accepted',stage:'resumed',reconcilable:true})]),
   run('req-held','succeeded',[attempt({state:'succeeded',reconcilable:false,result:{nodeId:'n_late',filename:'n_late.png',sha256:'cd',bytes:4}})])];
  f.route('POST','/api/runs/req-held/reconcile',()=>Response.json({action:'needs-lookup',lookupStarted:true,run:polls[0]},{status:202}));
  f.route('GET','/api/runs',()=>Response.json({runs:[polls.shift()??run('req-held','succeeded',[])]}));
  const working=f.track(store.getState().reconcileNodeHold('image'));
  for(let turn=0;turn<20&&store.getState().graphNodes[0].data.status!=='ready';turn++){await setImmediate();for(const [id,t] of f.timers)if(t.delay===2000)await f.runTimer(id);}
  await working;
  const data=store.getState().graphNodes[0].data;assert.equal(data.status,'ready');assert.equal(data.imageUrl,'/generated/n_late.png');assert.equal(data.ledgerHold,null);assert.equal(posts(f).length,0,'a lookup is never a submission');
 });
});
test('a lookup that parks the task again ends the check and leaves the hold for another try',async()=>{
 await withJobTrackingUi(async f=>{const {store,toasts}=setup(f);store.setState({locale:'en'});heldNode(store,{state:'accepted',stage:'resume-pending'});
  const parked=run('req-held','running',[attempt({state:'accepted',stage:'resume-pending',reconcilable:true})]);
  f.route('POST','/api/runs/req-held/reconcile',()=>Response.json({action:'needs-lookup',lookupStarted:true,run:{...parked,steps:[{...parked.steps[0],attempts:[attempt({state:'accepted',stage:'resumed',reconcilable:true})]}]}},{status:202}));
  f.route('GET','/api/runs',()=>Response.json({runs:[parked]}));
  const working=f.track(store.getState().reconcileNodeHold('image'));
  for(let turn=0;turn<20;turn++){await setImmediate();for(const [id,t] of f.timers)if(t.delay===2000)await f.runTimer(id);}
  await working;
  const data=store.getState().graphNodes[0].data;assert.equal(data.status,'error');assert.equal(data.ledgerHold.stage,'resume-pending');assert.equal(data.ledgerHold.checking,false);assert.equal(toasts.at(-1).message,'The result still cannot be confirmed.');
 });
});
/** The app's dialog, answered `ok` as soon as it opens; the models it was asked to show are collected. */
function answering(f,ok){const asked=[];const detach=f.runtime.attachConfirmHost();
 const off=f.runtime.subscribeConfirm(()=>{const model=f.runtime.currentConfirm();if(model){asked.push(model);f.runtime.settleConfirm(ok);}});
 return {asked,stop(){off();detach();}};}
test('generate anew asks first in the app\'s dialog, naming the one attempt and the billing risk, and sends nothing if declined',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);store.setState({locale:'en'});heldNode(store);const dialog=answering(f,false);
  await store.getState().generateNodeAnew('image');dialog.stop();
  assert.equal(dialog.asked.length,1);const [model]=dialog.asked;
  assert.deepEqual([model.variant,model.attemptIds,model.count,model.prompt,model.provider,model.model],['anew',['att_1'],1,'a harbour','api','gpt-5.6-luna']);
  assert.equal(posts(f).length,0);assert.equal(store.getState().graphNodes[0].data.ledgerHold.attemptId,'att_1');
 });
});
test('with no dialog on screen generate anew sends nothing',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);heldNode(store);
  await store.getState().generateNodeAnew('image');assert.equal(posts(f).length,0);assert.equal(store.getState().graphNodes[0].data.ledgerHold.attemptId,'att_1');
 });
});
test('if the hold changed while the dialog was open, what the user saw is not what would be sent: nothing is, and the user is told',async()=>{
 await withJobTrackingUi(async f=>{const {store,toasts}=setup(f);store.setState({locale:'en'});heldNode(store);const detach=f.runtime.attachConfirmHost();
  const working=store.getState().generateNodeAnew('image');
  const node=store.getState().graphNodes[0];store.setState({graphNodes:[{...node,data:{...node.data,ledgerHold:{...node.data.ledgerHold,attemptId:'att_2'}}}]});
  f.runtime.settleConfirm(true);await working;detach();
  assert.equal(posts(f).length,0);assert.match(toasts.at(-1).message,/state changed while you were confirming/);
 });
});
test('a confirmed generate anew names the attempt in doubt, and a result makes the node ready with no hold',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);heldNode(store);const dialog=answering(f,true);
  f.route('POST','/api/runs',()=>Response.json({},{status:202}));
  const working=f.track(store.getState().generateNodeAnew('image'));
  await until(f,()=>f.ledger.events.some(e=>e.startsWith('stream:create')));f.openStream();await until(f,()=>posts(f).length>0);
  assert.equal(posts(f)[0].body.supersedesAttemptId,'att_1','the decision names exactly that attempt');assert.equal(store.getState().graphNodes[0].data.ledgerHold,null);
  const request=posts(f)[0].node;
  f.emit('done',{requestId:request.requestId,nodeId:'n_new',url:'/generated/n_new.jpeg',image:'data:image/jpeg;base64,FAKE',filename:'n_new.jpeg',model:request.model,provider:request.provider,size:request.size,quality:request.quality,format:'jpeg',actualPrompt:request.prompt,elapsed:1,webSearchCalls:0,parentNodeId:null});
  await working;dialog.stop();
  const data=store.getState().graphNodes[0].data;assert.equal(data.status,'ready');assert.equal(data.imageUrl,'/generated/n_new.jpeg');assert.equal(data.ledgerHold,null);
 });
});
test('a plain generate on a held node is never sent with a supersede decision it did not make',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);heldNode(store);
  f.route('POST','/api/runs',()=>Response.json({error:{code:'RUN_STEP_UNCERTAIN',message:'held',details:{runId:'run_1',requestId:'req-held',attemptId:'att_1',state:'unknown',reconcilable:true}}},{status:409}));
  await store.getState().runGenerateNodeInPlace('image');
  assert.equal(Object.hasOwn(posts(f)[0].body,'supersedesAttemptId'),false);
 });
});
test('reopening: a held node asks the ledger and follows it - still unknown, found, or released',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);heldNode(store);f.route('GET','/api/history',()=>Response.json({items:[]}));
  f.route('GET','/api/runs',()=>Response.json({runs:[run('req-held','unknown',[attempt({reconcilable:true})])]}));
  await f.runtime.recoverGraphNodesFromHistory(store.getState,store.setState);
  assert.equal(store.getState().graphNodes[0].data.ledgerHold.attemptId,'att_1');assert.equal(store.getState().graphNodes[0].data.status,'error');
  f.route('GET','/api/runs',()=>Response.json({runs:[run('req-held','running',[attempt({state:'accepted',stage:'resume-pending',reconcilable:true})])]}));
  await f.runtime.recoverGraphNodesFromHistory(store.getState,store.setState);
  assert.deepEqual([store.getState().graphNodes[0].data.ledgerHold.state,store.getState().graphNodes[0].data.ledgerHold.stage],['accepted','resume-pending'],'an accepted task waiting for a lookup is a hold, not a running job');
  f.route('GET','/api/runs',()=>Response.json({runs:[run('req-held','succeeded',[attempt({state:'succeeded',result:{nodeId:'n_done',filename:'n_done.png',sha256:'ab',bytes:1}})])]}));
  await f.runtime.recoverGraphNodesFromHistory(store.getState,store.setState);
  const data=store.getState().graphNodes[0].data;assert.equal(data.status,'ready');assert.equal(data.imageUrl,'/generated/n_done.png');assert.equal(data.ledgerHold,null);
  assert.equal(posts(f).length,0);
 });
});
test('reopening a node whose run took an earlier result (no attempt of its own) restores that result',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);const node=store.getState().graphNodes[0];
  store.setState({graphNodes:[{...node,data:{...node.data,status:'pending',recoveryRequestId:'req-reuse',pendingRequestId:null}}]});
  f.route('GET','/api/history',()=>Response.json({items:[]}));
  f.route('GET','/api/runs',()=>Response.json({runs:[{...run('req-reuse','succeeded',[]),steps:[{nodeId:'image',clientSnapshot:null,attempts:[],reusedFromAttemptId:'att_old',reuse:{policy:'if-same-input',applied:true,candidate:{attemptId:'att_old',resultNodeId:'n_before',resultFilename:'n_before.png',resultSha256:'ab'}}}]}]}));
  await f.runtime.recoverGraphNodesFromHistory(store.getState,store.setState);
  const data=store.getState().graphNodes[0].data;assert.equal(data.status,'ready');assert.equal(data.imageUrl,'/generated/n_before.png');assert.equal(data.serverNodeId,'n_before');assert.equal(data.recoveryRequestId,null);
 });
});
const REFUSAL=Object.freeze({
 en:'The saved graph breaks workflow rules, so nothing was run. Fix the connections and run it again.',
 ko:'저장된 그래프가 워크플로 규칙을 어기고 있어 실행하지 않았습니다. 연결을 고친 뒤 다시 실행하세요.',
 'zh-Hans':'已保存的图不符合工作流规则，因此没有运行。请修正连线后重试。',
 'zh-Hant':'已儲存的圖不符合工作流程規則，因此沒有執行。請修正連線後重試。'});
for(const [locale,text] of Object.entries(REFUSAL)){
 test(`a graph that breaks workflow rules is explained in ${locale}, on the node and in the notice, and nothing is retried`,async()=>{
  await withJobTrackingUi(async f=>{const {store,toasts}=setup(f);store.setState({locale});
   f.route('POST','/api/runs',()=>Response.json({error:{code:'WORKFLOW_INVALID',message:'The saved graph breaks 2 workflow rule(s); fix them before running',details:{issueCount:2,issues:[]}}},{status:422}));
   await store.getState().runGenerateNodeInPlace('image');
   const data=store.getState().graphNodes[0].data;assert.equal(data.status,'error');assert.equal(data.errorInfo.code,'WORKFLOW_INVALID');assert.equal(f.runtime.refusalMessageKey(data.errorInfo.code),'toast.workflowInvalid','the node card shows the localized wording for this key');
   assert.deepEqual(toasts.map(t=>t.message),[text]);assert.equal(posts(f).length,1);
  });
 });
}
