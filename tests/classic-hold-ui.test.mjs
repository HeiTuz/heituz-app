import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';

/**
 * The classic screens (composer, generate button) and a cancel after submission, as the user sees them (P4c). A request whose
 * outcome is in doubt is listed with "결과 확인 필요", "다시 확인" (reads only) and a confirmed "새로 생성"; there is no retry.
 * The real store runs against a fake server. (What the notice renders is tests/classic-hold-notice.test.ts.)
 */
const hold=(over={})=>({runId:'run_1',requestId:'req-1',attemptId:'att_1',state:'unknown',stage:'settled',reconcilable:false,reasonCode:'NETWORK_FAILED',reason:null,surface:'generate',intentKey:'gi-aaaa',sessionId:null,prompt:'a harbour at dawn',provider:'oauth',model:'gpt-6-luna',createdAt:1,...over});
const run=(requestId,state,attempts)=>({schema:'imggen2.run/1',runId:'run_1',requestId,state,steps:[{nodeId:'gi-aaaa',clientSnapshot:null,reuse:{policy:'never',candidate:null,applied:false},attempts}]});
const toastsOf=(store)=>{const log=[];store.setState({showToast(message,error){log.push({message,error:Boolean(error)});}});return log;};
const posts=f=>f.requests.filter(r=>r.method==='POST');

test('an unknown outcome on a classic screen is a notice, not an error card: the holds are read from the ledger and nothing is sent',async()=>{
 await withJobTrackingUi(async f=>{const store=f.runtime.useAppStore;store.setState({locale:'en'});const toasts=toastsOf(store);
  f.route('GET','/api/runs/holds',()=>Response.json({holds:[hold()]}));
  const error=Object.assign(new Error('lost'),{code:'NETWORK_FAILED',outcome:'unknown',intentKey:'gi-aaaa',attemptId:'att_1'});
  assert.equal(store.getState().noteClassicFailure(error,'req-1'),true);
  for(let i=0;i<20&&store.getState().classicHolds.length===0;i++)await setImmediate();
  assert.deepEqual(store.getState().classicHolds.map(h=>h.attemptId),['att_1']);
  assert.deepEqual(toasts.map(t=>t.message),['Job tracking expired; upstream completion is unknown. Inspect history before retrying.']);
  assert.equal(posts(f).length,0);
 });
});
test('an ordinary failure is not a notice: the caller shows its usual error',async()=>{
 await withJobTrackingUi(async f=>{const store=f.runtime.useAppStore;const toasts=toastsOf(store);
  assert.equal(store.getState().noteClassicFailure(Object.assign(new Error('bad'),{code:'INVALID_REQUEST',status:400}),'req-2'),false);
  assert.equal(toasts.length,0);assert.deepEqual(store.getState().classicHolds,[]);
  assert.equal(f.requests.filter(r=>r.url.endsWith('/api/runs/holds')).length,0);
 });
});
test('a server that refuses a repeat because an earlier attempt is in doubt shows the notice and says nothing new was sent',async()=>{
 await withJobTrackingUi(async f=>{const store=f.runtime.useAppStore;store.setState({locale:'en'});const toasts=toastsOf(store);
  f.route('GET','/api/runs/holds',()=>Response.json({holds:[hold()]}));
  const refusal=Object.assign(new Error('held'),{code:'RUN_STEP_UNCERTAIN',status:409,details:{intentKey:'gi-aaaa',holds:[{attemptId:'att_1'}]}});
  assert.equal(store.getState().noteClassicFailure(refusal,'req-3'),true);
  for(let i=0;i<20&&store.getState().classicHolds.length===0;i++)await setImmediate();
  assert.match(toasts[0].message,/not sent again|did not send|earlier/i);
  assert.equal(store.getState().classicHolds.length,1);assert.equal(posts(f).length,0);
 });
});
test('check again: a result found releases the hold and shows it in the history, without sending anything',async()=>{
 await withJobTrackingUi(async f=>{const store=f.runtime.useAppStore;store.setState({locale:'en',classicHolds:[hold({reconcilable:true})]});const toasts=toastsOf(store);
  let holds=[hold({reconcilable:true})];
  f.route('GET','/api/runs/holds',()=>Response.json({holds}));
  f.route('GET','/api/history',()=>Response.json({items:[]}));
  f.route('POST','/api/runs/req-1/reconcile',()=>{holds=[];return Response.json({action:'settled-from-files',lookupStarted:false,run:run('req-1','succeeded',[])});});
  await store.getState().reconcileClassicHold('att_1');
  assert.deepEqual(store.getState().classicHolds,[]);assert.equal(toasts.at(-1).error,false);
  assert.deepEqual(posts(f).map(r=>new URL(r.url).pathname),['/api/runs/req-1/reconcile']);
 });
});
test('check again with nothing new keeps the hold, says so, and can be pressed again',async()=>{
 await withJobTrackingUi(async f=>{const store=f.runtime.useAppStore;store.setState({locale:'en',classicHolds:[hold({reconcilable:true})]});const toasts=toastsOf(store);
  f.route('GET','/api/runs/holds',()=>Response.json({holds:[hold({reconcilable:true})]}));
  let calls=0;f.route('POST','/api/runs/req-1/reconcile',()=>{calls++;return Response.json({action:'still-unknown',lookupStarted:false,run:run('req-1','unknown',[])});});
  await store.getState().reconcileClassicHold('att_1');await store.getState().reconcileClassicHold('att_1');
  assert.equal(calls,2);assert.equal(store.getState().classicHolds.length,1);assert.notEqual(store.getState().classicHolds[0].checking,true);
  assert.deepEqual(toasts.map(t=>t.message),['The result still cannot be confirmed.','The result still cannot be confirmed.']);
 });
});
test('generate anew asks first with a model of what it will do, sends nothing if declined; a request this window did not make cannot be sent from memory',async()=>{
 await withJobTrackingUi(async f=>{const store=f.runtime.useAppStore;store.setState({locale:'en',classicHolds:[hold()]});const toasts=toastsOf(store);const asked=[];
  f.runtime.rememberClassicRequest('req-1',{kind:'generate',payload:{prompt:'a harbour at dawn',n:1}});f.runtime.bindClassicIntent('req-1','gi-aaaa');
  const sent=[];store.setState({runClassicAnew:async(kind,payload,ids)=>{sent.push({kind,payload,ids});}});
  await store.getState().generateClassicAnew('att_1',async m=>{asked.push(m);return false;});
  assert.equal(asked.length,1);
  assert.deepEqual({variant:asked[0].variant,prompt:asked[0].prompt,attemptIds:asked[0].attemptIds,count:asked[0].count,provider:asked[0].provider,model:asked[0].model},
   {variant:'anew',prompt:'a harbour at dawn',attemptIds:['att_1'],count:1,provider:'oauth',model:'gpt-6-luna'},'the model carries the numbers the dialog shows');
  assert.deepEqual(sent,[]);assert.equal(posts(f).length,0,'declining sends nothing');
  await store.getState().generateClassicAnew('att_1',async()=>true);
  assert.deepEqual(sent.map(s=>[s.kind,s.ids,s.payload.prompt]),[['generate',['att_1'],'a harbour at dawn']],'the decision names exactly the attempts in doubt');
  f.runtime.forgetClassicMemoryForTests();sent.length=0;asked.length=0;
  await store.getState().generateClassicAnew('att_1',async m=>{asked.push(m);return true;});
  assert.deepEqual(sent,[]);assert.deepEqual(asked,[],'nothing to confirm when nothing can be sent');assert.equal(toasts.at(-1).error,true,'it says why nothing was sent');
 });
});
test('generate anew with no dialog host to answer is a refusal, not a hang and not a send',async()=>{
 await withJobTrackingUi(async f=>{const store=f.runtime.useAppStore;store.setState({locale:'en',classicHolds:[hold()]});
  f.runtime.rememberClassicRequest('req-1',{kind:'generate',payload:{prompt:'a harbour at dawn',n:1}});f.runtime.bindClassicIntent('req-1','gi-aaaa');
  const sent=[];store.setState({runClassicAnew:async(kind,payload,ids)=>{sent.push(ids);}});
  await store.getState().generateClassicAnew('att_1');
  assert.deepEqual(sent,[]);assert.equal(posts(f).length,0);
 });
});
test('a decision to generate anew names every attempt of the intent that is in doubt, and the request asks for as many images',async()=>{
 await withJobTrackingUi(async f=>{const store=f.runtime.useAppStore;
  store.setState({classicHolds:[hold(),hold({attemptId:'att_2',requestId:'req-1.1'}),hold({attemptId:'att_other',intentKey:'gi-bbbb'})]});
  f.runtime.rememberClassicRequest('req-1',{kind:'generate',payload:{prompt:'p',n:2}});f.runtime.bindClassicIntent('req-1','gi-aaaa');
  const sent=[],asked=[];store.setState({runClassicAnew:async(kind,payload,ids)=>{sent.push({ids,payload});}});
  await store.getState().generateClassicAnew('att_1',async m=>{asked.push(m);return true;});
  assert.deepEqual(sent.map(s=>s.ids),[['att_1','att_2']]);
  assert.equal(asked[0].count,2,'the dialog counts the attempts named');
  const body=f.runtime.classicAnewPayload('generate',{payload:sent[0].payload,supersedesAttemptIds:sent[0].ids},'flight-1');
  assert.deepEqual({n:body.n,ids:body.supersedesAttemptIds,requestId:body.requestId},{n:2,ids:['att_1','att_2'],requestId:'flight-1'},'n is the number of attempts named');
 });
});
test('over a chain of generate-anew decisions, only the newest attempt is named (and asked for)',async()=>{
 await withJobTrackingUi(async f=>{const store=f.runtime.useAppStore;
  store.setState({classicHolds:[hold({supersedes:null}),hold({attemptId:'att_2',requestId:'req-2',supersedes:'att_1'})]});
  f.runtime.rememberClassicRequest('req-2',{kind:'generate',payload:{prompt:'p',n:1}});f.runtime.bindClassicIntent('req-2','gi-aaaa');
  const sent=[],asked=[];store.setState({runClassicAnew:async(kind,payload,ids)=>{sent.push(ids);}});
  await store.getState().generateClassicAnew('att_1',async m=>{asked.push(m);return true;});
  assert.deepEqual(sent,[['att_2']]);
  assert.deepEqual([asked[0].attemptIds,asked[0].count],[['att_2'],1]);
  assert.deepEqual(f.runtime.holdsToDecideOver(store.getState().classicHolds,'gi-aaaa').map(h=>h.attemptId),['att_2']);
 });
});
test('a hold that is gone by the time the dialog is answered is not generated anew: only what the user was shown is sent',async()=>{
 await withJobTrackingUi(async f=>{const store=f.runtime.useAppStore;store.setState({locale:'en',classicHolds:[hold()]});const toasts=toastsOf(store);
  f.runtime.rememberClassicRequest('req-1',{kind:'generate',payload:{prompt:'p',n:1}});f.runtime.bindClassicIntent('req-1','gi-aaaa');
  const sent=[];store.setState({runClassicAnew:async(kind,payload,ids)=>{sent.push(ids);}});
  await store.getState().generateClassicAnew('att_1',async()=>{store.setState({classicHolds:[]});return true;});
  assert.deepEqual(sent,[]);assert.equal(posts(f).length,0);
  assert.deepEqual(toasts.at(-1),{message:'The state changed while you were confirming, so nothing was generated. Check the list again.',error:true});
 });
});
test('a multimode decision keeps its own count: the request is not given an n',async()=>{
 await withJobTrackingUi(async f=>{
  const body=f.runtime.classicAnewPayload('multimode',{payload:{prompt:'p',maxImages:3},supersedesAttemptIds:['att_1']},'flight-2');
  assert.deepEqual({maxImages:body.maxImages,ids:body.supersedesAttemptIds,n:body.n},{maxImages:3,ids:['att_1'],n:undefined});
 });
});
const cancelBody=(outcome,holds=[])=>({requestId:'req-c',active:true,aborted:true,cancel:{runId:'run_c',outcome,settled:true,holds}});
test('a cancel the server says came after submission ends the call as "result needs checking", not as a cancel',async()=>{
 await withJobTrackingUi(async f=>{
  f.route('DELETE','/api/inflight/req-c',()=>Response.json(cancelBody('unknown',[{attemptId:'att_c',requestId:'req-c',state:'unknown',stage:'settled',reasonCode:'CANCELED_AFTER_SUBMIT',reconcilable:false}])));
  const fallback=new DOMException('Aborted','AbortError');
  const error=await f.runtime.cancelAndExplain('req-c',fallback);
  assert.equal(f.runtime.isCanceledInDoubt(error),true);assert.equal(error.outcome,'unknown');assert.equal(error.attemptId,'att_c');assert.equal(error.runId,'run_c');
  assert.equal(f.runtime.isClassicDoubt(error),true);
 });
});
test('a cancel before anything was submitted, an unanswered cancel, and a job the server does not know all stay a plain abort',async()=>{
 await withJobTrackingUi(async f=>{const fallback=new DOMException('Aborted','AbortError');
  f.route('DELETE','/api/inflight/req-a',()=>Response.json(cancelBody('canceled')));
  assert.equal(await f.runtime.cancelAndExplain('req-a',fallback),fallback);
  f.route('DELETE','/api/inflight/req-b',()=>Response.json({requestId:'req-b',active:true,aborted:true}));
  assert.equal(await f.runtime.cancelAndExplain('req-b',fallback),fallback);
  f.route('DELETE','/api/inflight/req-d',()=>new Response('boom',{status:500}));
  assert.equal(await f.runtime.cancelAndExplain('req-d',fallback),fallback);
 });
});
function setupNode(f){
 const store=f.runtime.useAppStore,toasts=[];
 const image={id:'image',type:'imageNode',position:{x:0,y:0},data:{clientId:'image',serverNodeId:null,parentServerNodeId:null,imageUrl:null,status:'empty',pendingRequestId:null,prompt:'a harbour'}};
 store.setState({graphNodes:[image],graphEdges:[],activeSessionId:'session',activeSessionGraphVersion:3,sessionLoading:false,provider:'api',imageModel:'gpt-5.6-luna',quality:'high',format:'jpeg',moderation:'auto',getResolvedSize(){return '1024x1024';},imageToolModel:null,reasoningEffort:'low',webSearchEnabled:false,promptMode:'direct',selectedElementIds:[],storyboardActive:false,referenceLimit:5,multimode:false,videoModelSelected:false,activeGenerations:0,inFlight:[],recordGraphHistory(){},scheduleGraphSave(){},async flushGraphSave(){},startInFlightPolling(){},showToast(message,error){toasts.push({message,error:Boolean(error)});},showErrorCard(code){toasts.push({card:code});}});
 return {store,toasts};
}
async function until(f,predicate){for(let i=0;i<200;i++){if(predicate())return;for(const [id,t] of f.timers)if(t.delay===50)await f.runTimer(id);await setImmediate();}assert.ok(predicate(),'fixture did not reach the expected state');}
async function startNode(f,store){f.route('POST','/api/runs',()=>Response.json({},{status:202}));const running=f.track(store.getState().runGenerateNodeInPlace('image'));await until(f,()=>f.ledger.events.some(e=>e.startsWith('stream:create')));f.openStream();await until(f,()=>posts(f).some(r=>r.url.endsWith('/api/runs')));return {running,request:posts(f).find(r=>r.url.endsWith('/api/runs')).node};}
test('a node canceled after its request was submitted shows "result needs checking" at once, with the attempt to look at and no retry',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setupNode(f);store.setState({locale:'en'});const {running,request}=await startNode(f,store);
  f.route('DELETE',`/api/inflight/${request.requestId}`,()=>Response.json({requestId:request.requestId,active:true,aborted:true,cancel:{runId:'run_c',outcome:'unknown',settled:true,holds:[{attemptId:'att_c',requestId:request.requestId,state:'unknown',stage:'settled',reasonCode:'CANCELED_AFTER_SUBMIT',reconcilable:false}]}}));
  await store.getState().cancelInFlightJob(request.requestId);await running.catch(()=>{});
  for(let i=0;i<20&&store.getState().graphNodes[0].data.status!=='error';i++)await setImmediate();
  const data=store.getState().graphNodes[0].data;
  assert.equal(data.status,'error');assert.equal(data.errorInfo.code,'JOB_TRACKING_TIMEOUT');assert.equal(data.errorInfo.retryable,false);
  assert.equal(data.ledgerHold.attemptId,'att_c');assert.equal(data.pendingRequestId,null);
 });
});
test('a node canceled before anything was submitted is an ordinary abort that may be started again',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setupNode(f);const {running,request}=await startNode(f,store);
  f.route('DELETE',`/api/inflight/${request.requestId}`,()=>Response.json({requestId:request.requestId,active:true,aborted:true,cancel:{runId:'run_c',outcome:'canceled',settled:true,holds:[]}}));
  await store.getState().cancelInFlightJob(request.requestId);await running.catch(()=>{});
  for(let i=0;i<20;i++)await setImmediate();
  const data=store.getState().graphNodes[0].data;
  assert.equal(data.ledgerHold??null,null,'nothing was submitted, so nothing is in doubt');assert.equal(data.errorInfo.retryable,true,'it can be started again as before');assert.notEqual(data.errorInfo.code,'JOB_TRACKING_TIMEOUT');
 });
});
