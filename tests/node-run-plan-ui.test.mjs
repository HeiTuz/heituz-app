import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';
import {loadUiModule} from './_renderUi.ts';

/**
 * "Run up to this node" and "run what changed": the app sends the panel and the images it holds (the engine builds every
 * request from the saved graph), asks the server for the plan, shows it, and starts only the plan the user confirmed. It then
 * follows the run in the ledger and each node takes the verdict of its own step. The real store runs against
 * a fake server; nothing here reaches a provider. The user's question is the app's dialog: the store awaits `ask(model)`, a plain
 * model of the plan (numbers and ids), and these tests answer it and read the model back; the words it is shown in are rendered
 * from the same model (`say`).
 */
let rendering;
/** The dialog as the user reads it, in `locale`, over the model the store handed to the ask. */
async function say(model,locale='en',holds=false){
 rendering??=await loadUiModule(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { RunPlanDialog } from "./ui/src/components/run-plan/RunPlanDialog.tsx";
  export const render = (locale, model, holds) => { Object.assign(useAppStore.getState(), { locale }); return renderToStaticMarkup(createElement(RunPlanDialog, { model, onSettle() {}, onOpenHolds: holds ? () => {} : undefined })); };`);
 return rendering.render(locale,model,holds);
}
const yes=(asked,over={})=>async model=>{asked.push(model);return {spendCap:null,dontAsk:false,...over};};
const imageNode=(id,over={})=>({id,type:'imageNode',position:{x:0,y:0},data:{clientId:id,serverNodeId:null,parentServerNodeId:null,imageUrl:null,status:'empty',pendingRequestId:null,prompt:`prompt of ${id}`,...over}});
function setup(f,{nodes=[imageNode('a'),imageNode('b')],edges=[{id:'e',source:'a',target:'b',sourceHandle:'source-right',targetHandle:'target-left'}]}={}){
 const store=f.runtime.useAppStore,toasts=[];
 store.setState({locale:'en',graphNodes:nodes,graphEdges:edges,activeSessionId:'session',activeSessionGraphVersion:7,sessionLoading:false,provider:'api',imageModel:'gpt-5.6-luna',quality:'high',format:'jpeg',moderation:'auto',getResolvedSize(){return '1024x1024';},imageToolModel:null,reasoningEffort:'low',webSearchEnabled:false,promptMode:'direct',selectedElementIds:[],storyboardActive:false,referenceLimit:5,multimode:false,videoModelSelected:false,activeGenerations:0,inFlight:[],recordGraphHistory(){},scheduleGraphSave(){},async flushGraphSave(){},startInFlightPolling(){},showToast(message,error){toasts.push({message,error:Boolean(error)});},showErrorCard(code){toasts.push({card:code});}});
 return {store,toasts};
}
const estimate={unit:'images',amount:1,source:'subscription-image-count'};
const reuse={policy:'if-same-input',candidate:null,applied:false};
const planStep=(over)=>({stepId:`stp_${over.nodeId}`,ordinal:0,nodeType:'image.generate',attemptId:`att_${over.nodeId}`,disposition:'run',dependsOn:[],inputsFinal:true,inputHash:'h',estimate,lane:{provider:'api',model:'gpt-5.6-luna',billing:'dev'},reuse,inputs:[],...over});
const planOf=(requestId,over={})=>({requestId,mode:'upstream',planHash:'plan-1',summary:{run:2,reuse:0,unchanged:0,estimate:{byUnit:{images:2},spend:2,unavailableSteps:0}},unchanged:[],spendCap:null,
 steps:[planStep({nodeId:'a',requestId:`${requestId}.0`}),planStep({nodeId:'b',ordinal:1,requestId,dependsOn:['stp_a'],inputsFinal:false})],...over});
const attempt=(over={})=>({attemptId:'att_x',number:1,state:'succeeded',supersedes:null,stage:null,reasonCode:null,reason:null,reconcilable:false,result:null,...over});
const stepView=(requestId,nodeId,state,over={})=>({stepId:`stp_${nodeId}`,ordinal:0,nodeId,nodeType:'image.generate',requestId,disposition:'run',dependsOn:[],estimate,reasonCode:null,reason:null,state,inputHash:'h',reuse,reusedFromAttemptId:null,clientSnapshot:null,attempts:[],...over});
const runView=(requestId,state,steps)=>({schema:'imggen2.run/1',runId:'run_1',requestId,sessionId:'session',graphVersion:7,mode:'upstream',source:'graph',state,planHash:'plan-1',summary:null,unchanged:[],spendCap:null,steps});
const posts=f=>f.requests.filter(r=>r.method==='POST'&&r.url.endsWith('/api/runs'));
async function drive(f,work,done){let finished=false;void work.then(()=>{finished=true;},()=>{finished=true;});for(let i=0;i<400&&!finished&&!(done?.()??false);i++){await setImmediate();for(const [id,t] of f.timers)if(t.delay===1000)await f.runTimer(id);}if(!done)await work;}
const result=(id)=>({nodeId:`n_${id}`,filename:`n_${id}.png`,sha256:`sha_${id}`,bytes:3});
function serve(f,{plan,views,capture={}}){
 f.route('POST','/api/runs',request=>{
  if(request.body.dryRun){capture.dry=request.body;return Response.json(plan(request.body.requestId));}
  capture.submit=request.body;return Response.json(plan(request.body.requestId),{status:202});
 });
 f.route('GET','/api/runs',request=>{const id=new URL(request.url).searchParams.get('requestId');const view=views.length>1?views.shift():views[0];return Response.json({runs:[typeof view==='function'?view(id):view]});});
 return capture;
}

test('the app sends a request for every node the target depends on, shows the plan, and starts exactly that plan; each node takes its own result',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f,{nodes:[imageNode('a',{referenceImages:['data:image/png;base64,AAA']}),imageNode('b')]});const capture={};const asked=[];
  serve(f,{capture,plan:planOf,views:[id=>runView(id,'running',[stepView(`${id}.0`,'a','succeeded',{attempts:[attempt({result:result('a')})]}),stepView(id,'b','submitting',{attempts:[attempt({state:'submitting'})]})]),
   id=>runView(id,'succeeded',[stepView(`${id}.0`,'a','succeeded',{attempts:[attempt({result:result('a')})]}),stepView(id,'b','succeeded',{attempts:[attempt({result:result('b')})]})])]});
  const work=f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes(asked)));
  await drive(f,work);
  // The plan was asked for first, with a request for each node and the version that was saved.
  assert.equal(posts(f).length,2);
  assert.equal(capture.dry.dryRun,true);assert.equal(capture.dry.mode,'upstream');assert.deepEqual(capture.dry.targets,['b']);
  assert.equal(capture.dry.graphVersion,7);assert.equal(capture.dry.sessionId,'session');
  // The app sends the panel and what it holds for the nodes, never a provider request or a snapshot: the engine builds both from the saved graph.
  for(const body of [capture.dry,capture.submit]){assert.equal(Object.hasOwn(body,'nodeRequests'),false);assert.equal(Object.hasOwn(body,'clientSnapshots'),false);}
  assert.equal(capture.dry.settings.provider,'api');assert.equal(capture.dry.settings.model,'gpt-5.6-luna');assert.equal(capture.dry.settings.quality,'high');assert.equal(capture.dry.settings.format,'jpeg');assert.equal(capture.dry.settings.size,'1024x1024');
  assert.deepEqual(capture.dry.nodeInputs,{a:{references:['data:image/png;base64,AAA']}},'only the images the app holds for the nodes of the run');
  assert.deepEqual(capture.submit.settings,capture.dry.settings,'the plan the user saw was made from the same panel values');
  assert.equal(f.requests.filter(r=>r.url.includes('/mpw/prepare')).length,0,'the app does not call MPW');
  // The user saw the counts and the use, and the submission carries the hash of exactly that plan.
  assert.equal(asked.length,1);const [model]=asked;
  assert.equal(model.variant,'plan');assert.equal(model.lead,'upstream');assert.equal(model.planHash,'plan-1');
  assert.deepEqual(model.counts,{run:2,reuse:0,unchanged:0,held:0});assert.deepEqual([model.totals.images,model.totals.credits,model.totals.unavailable],[2,0,0]);
  assert.deepEqual(model.rows.map(r=>[r.nodeId,r.kind,r.action,r.estimate.kind,r.estimate.n]),[['a','image','run','images',1],['b','image','run','images',1]]);
  const words=await say(model);
  assert.match(words,/Run up to this node\./);assert.match(words,/Run 2 · reuse 0 · skip 0/);assert.match(words,/1 image\(s\) \(your account\)/,'each step says what it uses');assert.match(words,/My account · 2 images/,'and the total says what the run uses in all');
  assert.equal(capture.submit.expectedPlanHash,'plan-1');assert.equal(capture.submit.dryRun,undefined);
  assert.equal(Object.hasOwn(capture.submit,'spendCap'),false,'a plan with no credit step sends no ceiling');
  // Each node took the result of its own step.
  const [a,b]=store.getState().graphNodes;
  assert.deepEqual([a.data.status,a.data.serverNodeId,a.data.imageUrl],['ready','n_a','/generated/n_a.png']);
  assert.deepEqual([b.data.status,b.data.serverNodeId,b.data.imageUrl],['ready','n_b','/generated/n_b.png']);
  assert.equal(a.data.pendingRequestId,null);assert.equal(store.getState().nodeRunPlan,null);
 });
});
test('the plan names what is reused and what is left alone, in the words of the mode',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f,{nodes:[imageNode('a',{serverNodeId:'n_a',imageUrl:'/generated/n_a.png',status:'ready'}),imageNode('b')]});const asked=[];
  const plan=id=>planOf(id,{mode:'dirty',summary:{run:1,reuse:0,unchanged:1,estimate:{byUnit:{credits:30},spend:30,unavailableSteps:1}},unchanged:[{nodeId:'a'}],steps:[planStep({nodeId:'b',requestId:id})]});
  serve(f,{plan,views:[id=>runView(id,'succeeded',[stepView(id,'b','succeeded',{attempts:[attempt({result:result('b')})]})])]});
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','dirty',store.setState,store.getState,yes(asked,{spendCap:30}))));
  const [model]=asked;
  assert.equal(model.lead,'dirty');assert.deepEqual(model.counts,{run:1,reuse:0,unchanged:1,held:0});
  assert.deepEqual([model.totals.credits,model.totals.unavailable,model.needsSpendCap,model.spendCapMin],[30,1,false,30],'a development lane quotes credits but is not one the user pays in: no ceiling is asked for');
  assert.deepEqual(model.rows.map(r=>[r.nodeId,r.action,r.kind]),[['b','run','image'],['a','unchanged','image']],'a node left alone is named, with the kind the app knows it by');
  const words=await say(model);
  assert.match(words,/Run only what changed\./);assert.match(words,/Run 1 · reuse 0 · skip 1/);assert.match(words,/30 credits/);assert.match(words,/1 step\(s\) cannot be priced/);
  assert.match(words,/Skip \(unchanged\)/);
  assert.equal(posts(f)[0].body.mode,'dirty');
  assert.equal(store.getState().graphNodes[0].data.serverNodeId,'n_a','a node left alone keeps what it shows');
 });
});
test('a node the ledger holds keeps its plan from being confirmed: the dialog offers the way to what needs a check, and nothing is submitted',async()=>{
 await withJobTrackingUi(async f=>{
  const hold={requestId:'held.0',runId:'run_held',attemptId:'att_a',state:'unknown',stage:null,reasonCode:null,reconcilable:true};
  const {store}=setup(f,{nodes:[imageNode('a',{ledgerHold:hold,status:'error'}),imageNode('b')]});const asked=[];
  serve(f,{plan:planOf,views:[runView('x','running',[])]});
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,async model=>{asked.push(model);return null;})));
  const [model]=asked;
  assert.equal(model.blocked,'held');assert.deepEqual(model.counts,{run:1,reuse:0,unchanged:0,held:1});
  assert.deepEqual(model.rows.map(r=>[r.nodeId,r.action]),[['a','held'],['b','run']],'the step of the held node is the one in doubt');
  const en=await say(model,'en',true),ko=await say(model,'ko',true);
  assert.match(en,/Show what needs a check/);assert.match(ko,/확인 필요 보기/);
  assert.doesNotMatch(en,/Run \(\d+ step/,'no run button while a step is held');
  assert.equal(posts(f).filter(p=>!p.body.dryRun).length,0,'only the question for the plan was sent');
 });
});
test('a plan with no held node still has its run button',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f);const asked=[];
  serve(f,{plan:planOf,views:[runView('x','running',[])]});
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,async model=>{asked.push(model);return null;})));
  assert.equal(asked[0].blocked,null);assert.match(await say(asked[0],'en',true),/Run \(2 step\(s\)\)/);
 });
});
test('a video node\'s images run as one plan: every target is planned and sent together, and a finished run answers yes',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f,{edges:[]});const capture={};const asked=[];
  const plan=id=>planOf(id,{steps:[planStep({nodeId:'a',requestId:id}),planStep({nodeId:'b',ordinal:1,requestId:`${id}.1`})]});
  serve(f,{capture,plan,views:[id=>runView(id,'succeeded',[stepView(id,'a','succeeded',{attempts:[attempt({result:result('a')})]}),stepView(`${id}.1`,'b','succeeded',{attempts:[attempt({result:result('b')})]})])]});
  const work=f.track(f.runtime.runNodePlanImpl('a','upstream',store.setState,store.getState,yes(asked),{targets:['b','a']}));
  await drive(f,work);
  assert.equal(await work,true,'the caller learns the images are there');
  assert.deepEqual(capture.dry.targets,['a','b']);assert.deepEqual(capture.submit.targets,['a','b']);
  assert.equal(asked.length,1,'one question for both images');
  assert.deepEqual(store.getState().graphNodes.map(n=>n.data.status),['ready','ready']);
 });
});
test('several targets only run upstream, and only image nodes; anything else sends nothing',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f,{edges:[],nodes:[imageNode('a'),imageNode('b'),{...imageNode('v'),type:'videoNode',data:{...imageNode('v').data,nodeType:'video-generate'}}]});
  serve(f,{plan:planOf,views:[runView('x','running',[])]});
  assert.equal(await f.runtime.runNodePlanImpl('a','dirty',store.setState,store.getState,yes([]),{targets:['b']}),false);
  assert.equal(await f.runtime.runNodePlanImpl('a','upstream',store.setState,store.getState,yes([]),{targets:['v']}),false);
  assert.equal(posts(f).length,0);assert.equal(store.getState().nodeRunPlan,null);
 });
});
test('declining the plan sends nothing and leaves every node as it was',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f);serve(f,{plan:planOf,views:[runView('x','running',[])]});
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,async()=>null)));
  assert.equal(posts(f).length,1,'only the question for the plan, no run');assert.equal(posts(f)[0].body.dryRun,true);
  assert.deepEqual(store.getState().graphNodes.map(n=>n.data.status),['empty','empty']);assert.equal(store.getState().nodeRunPlan,null);
 });
});
test('a step that failed leaves its own error and the step behind it is shown as not sent; nothing is submitted again',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f);
  serve(f,{plan:planOf,views:[id=>runView(id,'failed',[stepView(`${id}.0`,'a','failed',{attempts:[attempt({state:'failed',reasonCode:'invalid_value',reason:'bad request'})]}),
   stepView(id,'b','skipped',{reasonCode:'UPSTREAM_FAILED',reason:'A step this one needs failed, so it was not sent',attempts:[attempt({state:'canceled',reasonCode:'UPSTREAM_FAILED',reason:'A step this one needs failed, so it was not sent'})]})])]});
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes([]))));
  const [a,b]=store.getState().graphNodes;
  assert.equal(a.data.status,'error');assert.equal(a.data.ledgerHold??null,null);
  assert.equal(b.data.status,'error');assert.equal(b.data.errorInfo.code,'UPSTREAM_FAILED');assert.equal(f.runtime.refusalMessageKey(b.data.errorInfo.code),'toast.nodeSkippedUpstreamFailed');assert.equal(b.data.errorInfo.retryable,false);
  assert.equal(posts(f).filter(p=>!p.body.dryRun).length,1,'one submission, never repeated');
 });
});
const creditsLane={provider:'fal',model:'fal-nb2',billing:'credits'};
const creditsCapabilities=[{lane:'fal',model:'fal-nb2',renderer:null,billing:'credits'}];
const creditsPlan=id=>planOf(id,{summary:{run:2,reuse:0,unchanged:0,estimate:{byUnit:{credits:12},spend:12,unavailableSteps:0}},
 steps:[planStep({nodeId:'a',requestId:`${id}.0`,estimate:{unit:'credits',amount:6,source:'fal-price'},lane:creditsLane}),planStep({nodeId:'b',ordinal:1,requestId:id,dependsOn:['stp_a'],inputsFinal:false,estimate:{unit:'credits',amount:6,source:'fal-price'},lane:creditsLane})]});
const policyLine=async locale=>JSON.parse(await readFile(new URL(`../ui/src/i18n/${locale}.json`,import.meta.url),'utf8')).credits.policyNotice;
test('selected targets and reuse policy stay frozen across the quoted plan and submission',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f,{nodes:[imageNode('a'),imageNode('b'),imageNode('other')],edges:[]});
  const capture={},asked=[];
  serve(f,{capture,plan:planOf,views:[id=>runView(id,'succeeded',[
   stepView(`${id}.0`,'a','succeeded',{attempts:[attempt({result:result('a')})]}),
   stepView(id,'b','succeeded',{attempts:[attempt({result:result('b')})]})])]});
  const answer=async model=>{
   asked.push(model);
   store.setState({graphNodes:[imageNode('other',{prompt:'changed during confirmation'})]});
   return {spendCap:null,dontAsk:false};
  };
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,answer,
   {targets:['a'],reuse:'never',upstreamReuse:'never',forceConfirm:true})));
  assert.deepEqual(capture.dry.targets,['b','a']);
  assert.deepEqual(capture.submit.targets,capture.dry.targets);
  assert.deepEqual([capture.dry.reuse,capture.dry.upstreamReuse],['never','never']);
  assert.deepEqual([capture.submit.reuse,capture.submit.upstreamReuse],['never','never']);
  assert.deepEqual(capture.submit.nodeInputs,capture.dry.nodeInputs);
  assert.equal(capture.submit.expectedPlanHash,asked[0].planHash);
  assert.equal(posts(f).length,2);
 });
});
test('a policy refusal when a run that spends credits is started gets the credits line on the error card; one that spends none does not',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f);const cards=[];
  store.setState({modelCapabilities:creditsCapabilities,showErrorCard(code,params){cards.push({code,message:params?.fallbackMessage??''});}});
  let plan=creditsPlan;
  f.route('POST','/api/runs',request=>request.body.dryRun?Response.json(plan(request.body.requestId)):Response.json({error:{code:'MODERATION_REFUSED',message:'blocked by policy'}},{status:422}));
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes([],{spendCap:12}))));
  assert.equal(cards.length,1);assert.equal(cards[0].code,'MODERATION_REFUSED');assert.ok(cards[0].message.endsWith(await policyLine('en')),'the line closes the card text');
  plan=planOf;cards.length=0;
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes([]))));
  assert.equal(cards.length,1);assert.equal(cards[0].message.includes(await policyLine('en')),false,'an own-account run gets no credits line');
 });
});
test('a step refused by policy shows the credits line on its node card when its lane is billed in credits, and only then',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f);
  store.setState({modelCapabilities:creditsCapabilities});
  const refused=(over)=>({attempts:[attempt({state:'failed',reasonCode:'MODERATION_REFUSED',reason:'blocked by policy',...over})]});
  serve(f,{plan:planOf,views:[id=>runView(id,'failed',[stepView(`${id}.0`,'a','failed',refused({provider:'fal',model:'fal-nb2'})),stepView(id,'b','failed',refused({provider:'api',model:'gpt-5.6-luna'}))])]});
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes([]))));
  const [a,b]=store.getState().graphNodes;
  assert.equal(a.data.errorInfo.code,'MODERATION_REFUSED');assert.equal(a.data.errorInfo.creditsPolicy,true);
  assert.equal(b.data.errorInfo.code,'MODERATION_REFUSED');assert.equal(b.data.errorInfo.creditsPolicy,undefined);
 });
});
test('a step in doubt holds its node; the steps behind it are skipped and the run says it is blocked',async()=>{
 await withJobTrackingUi(async f=>{
  const {store,toasts}=setup(f);
  serve(f,{plan:planOf,views:[id=>runView(id,'blocked_unknown',[stepView(`${id}.0`,'a','unknown',{attempts:[attempt({attemptId:'att_a',state:'unknown',stage:'settled',reasonCode:'NETWORK_FAILED',reconcilable:true})]}),
   stepView(id,'b','skipped',{reasonCode:'UPSTREAM_UNKNOWN',attempts:[attempt({attemptId:'att_b',state:'canceled',reasonCode:'UPSTREAM_UNKNOWN'})]})])]});
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes([]))));
  const [a,b]=store.getState().graphNodes;
  assert.equal(a.data.status,'error');assert.equal(a.data.errorInfo.code,'JOB_TRACKING_TIMEOUT');
  assert.deepEqual([a.data.ledgerHold.attemptId,a.data.ledgerHold.state,a.data.ledgerHold.reconcilable],['att_a','unknown',true]);
  assert.match(a.data.ledgerHold.requestId,/\.0$/,'"check again" is asked about the step of this node, not about the target');
  assert.equal(b.data.errorInfo.code,'UPSTREAM_UNKNOWN');assert.equal(b.data.ledgerHold??null,null);
  assert.match(toasts.at(-1).message,/The run stopped because a step's result cannot be confirmed \(done 0, to check 1, skipped 1\)/);
  assert.equal(posts(f).filter(p=>!p.body.dryRun).length,1);
 });
});
test('a plan the server refuses is shown in the app\'s own words and nothing is started',async()=>{
 await withJobTrackingUi(async f=>{
  const {store,toasts}=setup(f);
  f.route('POST','/api/runs',()=>Response.json({error:{code:'SPEND_CAP_EXCEEDED',message:'The run would spend 4, over the cap of 3',details:{spendCap:3}}},{status:422}));
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,async()=>{throw new Error('must not ask');})));
  assert.equal(posts(f).length,1);assert.equal(store.getState().nodeRunPlan,null);
  assert.ok(toasts.length>=1,'the user is told');assert.deepEqual(store.getState().graphNodes.map(n=>n.data.status),['empty','empty']);
 });
});
test('a step without a credit price is refused while planning: the user reads it in every locale and no run is submitted',async()=>{
 await withJobTrackingUi(async f=>{
  const {store,toasts}=setup(f);
  f.route('POST','/api/runs',()=>Response.json({error:{code:'CREDIT_ESTIMATE_UNAVAILABLE',message:'This request has no credit price (none), so it is not sent'}},{status:422}));
  for(const locale of ['ko','en','zh-Hans','zh-Hant']){
   const dictionary=JSON.parse(await readFile(new URL(`../ui/src/i18n/${locale}.json`,import.meta.url),'utf8'));
   store.setState({locale});toasts.length=0;
   await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,async()=>{throw new Error('must not ask');})));
   assert.equal(toasts.at(-1)?.message,dictionary.toast.creditEstimateUnavailable,locale);
  }
  assert.ok(posts(f).length>=4&&posts(f).every(p=>p.body.dryRun===true),'only plan requests went out');
  assert.equal(posts(f).filter(p=>!p.body.dryRun).length,0);assert.equal(store.getState().nodeRunPlan,null);
 });
});
test('stopping the run asks the server to cancel it; nodes take what the ledger then says',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f);const cancels=[];let stopped=false;
  f.route('POST','/api/runs',request=>{if(request.body.dryRun)return Response.json(planOf(request.body.requestId));return Response.json(planOf(request.body.requestId),{status:202});});
  f.route('GET','/api/runs',request=>{const id=new URL(request.url).searchParams.get('requestId');
   return Response.json({runs:[stopped?runView(id,'canceled',[stepView(`${id}.0`,'a','canceled',{attempts:[attempt({state:'canceled'})]}),stepView(id,'b','canceled',{attempts:[attempt({state:'canceled'})]})])
    :runView(id,'running',[stepView(`${id}.0`,'a','submitting',{attempts:[attempt({state:'submitting'})]}),stepView(id,'b','planned',{attempts:[attempt({state:'planned'})]})])]});});
  const work=f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes([])));
  await drive(f,work,()=>store.getState().nodeRunPlan?.requestId);
  const active=store.getState().nodeRunPlan;assert.ok(active.requestId.startsWith('np_b_'));
  assert.deepEqual(store.getState().graphNodes.map(n=>n.data.pendingRequestId),[`${active.requestId}.0`,active.requestId],'every node of the run waits on its own step');
  f.route('POST',`/api/runs/${active.requestId}/cancel`,request=>{cancels.push(request.url);stopped=true;return Response.json({alreadyFinal:false,run:null});});
  await store.getState().cancelNodeRunPlan();
  assert.equal(cancels.length,1);assert.equal(store.getState().nodeRunPlan.stopping,true);
  await drive(f,work);
  assert.deepEqual(store.getState().graphNodes.map(n=>n.data.status),['empty','empty'],'a canceled node goes back to what it showed');
  assert.equal(store.getState().nodeRunPlan,null);
 });
});
test('reopening a session restores each node from its own step of the run',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f,{nodes:[imageNode('a',{status:'pending',pendingRequestId:'REQ.0'}),imageNode('b',{status:'pending',pendingRequestId:'REQ'})]});
  f.route('GET','/api/history',()=>Response.json({items:[]}));
  f.route('GET','/api/runs',()=>Response.json({runs:[runView('REQ','failed',[stepView('REQ.0','a','succeeded',{attempts:[attempt({result:result('a')})]}),
   stepView('REQ','b','failed',{attempts:[attempt({state:'failed',reasonCode:'invalid_value',reason:'refused'})]})])]}));
  await f.runtime.recoverGraphNodesFromHistory(store.getState,store.setState);
  const [a,b]=store.getState().graphNodes;
  assert.deepEqual([a.data.status,a.data.serverNodeId],['ready','n_a'],'a succeeded although the run as a whole failed');
  assert.equal(b.data.status,'error');
 });
});
test('which nodes a target depends on: image edges only, generation nodes only',async()=>{
 await withJobTrackingUi(async f=>{
  const nodes=[imageNode('r'),imageNode('x'),imageNode('t'),imageNode('lone'),{id:'txt',type:'textNode',position:{x:0,y:0},data:{nodeType:'text-input',prompt:'hi'}}];
  const edges=[{id:'e1',source:'r',target:'x',sourceHandle:'source-right',targetHandle:'target-left'},{id:'e2',source:'x',target:'t',sourceHandle:'source-right',targetHandle:'target-left'},{id:'e3',source:'txt',target:'t',sourceHandle:'prompt-out',targetHandle:'prompt-in'}];
  assert.deepEqual(f.runtime.upstreamNodeIds(nodes,edges,'t'),['r','x']);
  assert.deepEqual(f.runtime.upstreamNodeIds(nodes,edges,'r'),[]);
  assert.equal(f.runtime.hasUpstreamNodes(nodes,edges,'t'),true);
  assert.equal(f.runtime.hasUpstreamNodes(nodes,edges,'lone'),false,'nothing upstream: the single-node actions are the whole story');
 });
});
test('opening a session while a run of several nodes is still going keeps its waiting nodes and follows the run again',async()=>{
 await withJobTrackingUi(async f=>{
  const started=Date.now()-60_000;
  const {store}=setup(f,{nodes:[imageNode('a',{status:'pending',pendingRequestId:'REQ.0',recoveryRequestId:'REQ.0',pendingStartedAt:started}),imageNode('b',{status:'pending',pendingRequestId:'REQ',recoveryRequestId:'REQ',pendingStartedAt:started})]});
  f.route('GET','/api/inflight',()=>Response.json({jobs:[]}));f.route('GET','/api/history',()=>Response.json({items:[]}));
  const views=[runView('REQ','running',[stepView('REQ.0','a','submitting',{attempts:[attempt({state:'submitting'})]}),stepView('REQ','b','planned',{attempts:[attempt({state:'planned'})]})]),
   runView('REQ','succeeded',[stepView('REQ.0','a','succeeded',{attempts:[attempt({result:result('a')})]}),stepView('REQ','b','succeeded',{attempts:[attempt({result:result('b')})]})])];
  f.route('GET','/api/runs',()=>Response.json({runs:[views.length>1?views.shift():views[0]]}));
  const work=f.track(store.getState().reconcileGraphPending());
  await drive(f,work);
  for(let i=0;i<50&&store.getState().graphNodes.some(n=>n.data.status!=='ready');i++){await setImmediate();for(const [id,t] of f.timers)if(t.delay===1000)await f.runTimer(id);}
  assert.deepEqual(store.getState().graphNodes.map(n=>[n.data.status,n.data.serverNodeId]),[['ready','n_a'],['ready','n_b']],'neither node was written off as lost while the run was going');
  assert.equal(store.getState().nodeRunPlan,null);assert.equal(posts(f).length,0,'following a run submits nothing');
 });
});
test('a single-node run that the registry no longer knows is still written off as before',async()=>{
 await withJobTrackingUi(async f=>{
  const started=Date.now()-60_000;
  const {store}=setup(f,{nodes:[imageNode('a',{status:'pending',pendingRequestId:'ONE',recoveryRequestId:'ONE',pendingStartedAt:started})],edges:[]});
  f.route('GET','/api/inflight',()=>Response.json({jobs:[]}));f.route('GET','/api/history',()=>Response.json({items:[]}));
  f.route('GET','/api/runs',()=>Response.json({runs:[runView('ONE','running',[stepView('ONE','a','submitting',{attempts:[attempt({state:'submitting'})]})])]}));
  await store.getState().reconcileGraphPending();
  assert.equal(store.getState().graphNodes[0].data.status,'stale','the P4a behavior for one node is unchanged');assert.equal(store.getState().nodeRunPlan,null);
 });
});
test('a run that has only settled and doubtful steps left is not followed any longer, even though the ledger still calls it running',async()=>{
 await withJobTrackingUi(async f=>{
  const {store,toasts}=setup(f);
  serve(f,{plan:planOf,views:[id=>runView(id,'running',[stepView(`${id}.0`,'a','succeeded',{attempts:[attempt({result:result('a')})]}),
   stepView(id,'b','accepted',{attempts:[attempt({attemptId:'att_b',state:'accepted',stage:'resume-pending',reconcilable:true})]})])]});
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes([]))));
  const [a,b]=store.getState().graphNodes;
  assert.equal(a.data.status,'ready');
  assert.equal(b.data.status,'error');assert.equal(b.data.ledgerHold.stage,'resume-pending','the node waits for "check again"');
  assert.equal(store.getState().nodeRunPlan,null,'the page is not left following it for hours');
  assert.match(toasts.at(-1).message,/to check 1/);
 });
});
test('moving to another session while the plan is shown leaves that session\'s nodes alone; the run goes on on the server',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f);let submitted=0;
  f.route('POST','/api/runs',request=>{if(request.body.dryRun)return Response.json(planOf(request.body.requestId));submitted++;store.setState({activeSessionId:'another'});return Response.json(planOf(request.body.requestId),{status:202});});
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes([]))));
  assert.equal(submitted,1);
  assert.deepEqual(store.getState().graphNodes.map(n=>n.data.status),['empty','empty'],'nothing of the other session is marked as waiting');
  assert.equal(store.getState().nodeRunPlan,null);
 });
});
test('a text → MPW → image chain has something upstream, so the image node offers "run up to here"; a node with no prompt source or image parent does not',async()=>{
 await withJobTrackingUi(async f=>{
  const text={id:'txt',type:'textNode',position:{x:0,y:0},data:{nodeType:'text-input',prompt:'a harbour'}};
  const mpw={id:'mpw',type:'mpwNode',position:{x:0,y:0},data:{nodeType:'mpw',prompt:''}};
  const element={id:'el',type:'elementReferenceNode',position:{x:0,y:0},data:{nodeType:'element-reference',elementId:'e1'}};
  const nodes=[text,mpw,imageNode('img'),imageNode('textOnly'),imageNode('withElement'),imageNode('lone')];
  const edges=[{id:'e1',source:'txt',target:'mpw',sourceHandle:'prompt-out',targetHandle:'prompt-in'},{id:'e2',source:'mpw',target:'img',sourceHandle:'prompt-out',targetHandle:'prompt-in'},
   {id:'e3',source:'txt',target:'textOnly',sourceHandle:'prompt-out',targetHandle:'prompt-in'}];
  assert.equal(f.runtime.hasUpstreamNodes(nodes,edges,'img'),true,'text → MPW → image');
  assert.equal(f.runtime.hasUpstreamNodes(nodes,edges,'textOnly'),true,'text → image');
  assert.equal(f.runtime.hasUpstreamNodes(nodes,edges,'lone'),false);
  const withElement=[...nodes,element],elementEdges=[...edges,{id:'e4',source:'el',target:'withElement',sourceHandle:'source-right',targetHandle:'target-left'}];
  assert.equal(f.runtime.hasUpstreamNodes(withElement,elementEdges,'withElement'),false,'an Element is an input, not a step that runs');
  assert.deepEqual(f.runtime.upstreamNodeIds(nodes,edges,'img'),[],'the nodes the app reads references from are still the generation nodes only');
 });
});
test('the app\'s dialog is the default ask: it shows the plan model, and a yes with the ceiling it carries starts exactly that plan',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f);const capture={};
  const plan=id=>planOf(id,{summary:{run:2,reuse:0,unchanged:0,estimate:{byUnit:{credits:12},spend:12,unavailableSteps:0}},steps:[planStep({nodeId:'a',requestId:`${id}.0`,lane:{provider:'kie',model:'m',billing:'credits'},estimate:{unit:'credits',amount:5,source:'quote'}}),
   planStep({nodeId:'b',ordinal:1,requestId:id,dependsOn:['stp_a'],lane:{provider:'kie',model:'m',billing:'credits'},estimate:{unit:'credits',amount:7,source:'quote'}})]});
  serve(f,{capture,plan,views:[id=>runView(id,'succeeded',[stepView(`${id}.0`,'a','succeeded',{attempts:[attempt({result:result('a')})]}),stepView(id,'b','succeeded',{attempts:[attempt({result:result('b')})]})])]});
  const detach=f.runtime.attachConfirmHost();
  const work=f.track(store.getState().runNodePlan('b','upstream'));
  await drive(f,work,()=>f.runtime.currentConfirm()!==null);
  const shown=f.runtime.currentConfirm();
  assert.equal(shown.variant,'plan');assert.deepEqual([shown.totals.credits,shown.needsSpendCap,shown.spendCapMin,shown.spendCapDefault,shown.blocked],[12,true,12,12,null]);
  assert.equal(posts(f).filter(p=>!p.body.dryRun).length,0,'nothing is started while the dialog is open');
  f.runtime.settleConfirm(true,{spendCap:20,dontAsk:false});
  await drive(f,work);detach();
  assert.equal(capture.submit.spendCap,20);assert.equal(capture.submit.expectedPlanHash,'plan-1');
 });
});
test('with no dialog to answer, a plan is not started: the answer is no',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f);serve(f,{plan:planOf,views:[runView('x','running',[])]});
  await drive(f,f.track(store.getState().runNodePlan('b','upstream')));
  assert.deepEqual(posts(f).map(p=>Boolean(p.body.dryRun)),[true],'only the question for the plan');
  assert.equal(store.getState().nodeRunPlan,null);
 });
});
test('"don\'t ask again" is remembered for a single priced subscription image, and only for that setup',async()=>{
 await withJobTrackingUi(async f=>{
  const {store}=setup(f,{nodes:[imageNode('b')],edges:[]});const asked=[];let lane={provider:'oauth',model:'gpt-6-luna',billing:'subscription'};
  const plan=id=>planOf(id,{summary:{run:1,reuse:0,unchanged:0,estimate:{byUnit:{images:1},spend:1,unavailableSteps:0}},steps:[planStep({nodeId:'b',requestId:id,lane})]});
  serve(f,{plan,views:[id=>runView(id,'succeeded',[stepView(id,'b','succeeded',{attempts:[attempt({result:result('b')})]})])]});
  const run=ask=>drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,ask)));
  await run(yes(asked,{dontAsk:true}));assert.equal(asked.length,1);assert.equal(asked[0].allowDontAsk,true);
  await run(yes(asked));assert.equal(asked.length,1,'the same setup is not asked again');
  assert.equal(posts(f).filter(p=>!p.body.dryRun).length,2,'both runs were started');
  lane={provider:'oauth',model:'another-model',billing:'subscription'};
  await run(yes(asked));assert.equal(asked.length,2,'another model asks again');
  lane={provider:'kie',model:'m',billing:'credits'};await run(yes(asked,{spendCap:9}));
  assert.equal(asked.length,3);assert.equal(asked[2].allowDontAsk,false,'a plan that spends credits never offers the box');
 });
});
test('"retry the failed cells only" always shows the dialog, asks for the failed count, and a no changes nothing',async()=>{
 await withJobTrackingUi(async f=>{
  const cells=Array.from({length:8},(_,slot)=>slot===2?{slot,state:'failed',reasonCode:'OAUTH_RATE_LIMITED',reason:'busy'}:slot===6?{slot,state:'failed',reasonCode:'MODERATION_REFUSED',reason:'refused'}
   :{slot,state:'done',url:`/generated/v${slot}.png`,nodeId:`out_${slot}`});
  const failedNode=()=>imageNode('b',{n:8,status:'error',batchCells:cells,batchTotal:8,batchImages:cells.filter(c=>c.state==='done').map(c=>({nodeId:c.nodeId,url:c.url}))});
  const {store}=setup(f,{nodes:[failedNode()],edges:[]});const capture={};const asked=[];const lane={provider:'oauth',model:'gpt-6-luna',billing:'subscription'};
  const plan=id=>planOf(id,{summary:{run:1,reuse:0,unchanged:0,estimate:{byUnit:{images:1},spend:1,unavailableSteps:0}},steps:[planStep({nodeId:'b',requestId:id,lane})]});
  serve(f,{capture,plan,views:[id=>runView(id,'succeeded',[stepView(id,'b','succeeded',{attempts:[attempt({result:result('b')})]})])]});
  // "Don't ask again" is remembered for exactly this setup (one subscription image)...
  await drive(f,f.track(f.runtime.runNodePlanImpl('b','upstream',store.setState,store.getState,yes(asked,{dontAsk:true}))));
  assert.equal(asked.length,1);const startedBefore=posts(f).filter(p=>!p.body.dryRun).length;
  store.setState({graphNodes:[failedNode()]});const before=structuredClone(store.getState().graphNodes[0].data);
  // ...and the retry still asks: only the busy cell is retried (the refused one is left out), and the plan asks for one image.
  const detach=f.runtime.attachConfirmHost();
  const work=f.track(store.getState().retryFailedBatchCells('b'));
  await drive(f,work,()=>f.runtime.currentConfirm()!==null);
  assert.notEqual(f.runtime.currentConfirm(),null,'the dialog is shown although this setup was not to be asked again');
  assert.equal(capture.dry.count,1);assert.equal(capture.dry.dryRun,true);assert.deepEqual(capture.dry.targets,['b']);
  f.runtime.settleConfirm(false);
  await drive(f,work);detach();
  assert.equal(posts(f).filter(p=>!p.body.dryRun).length,startedBefore,'nothing is started on a no');
  assert.deepEqual(store.getState().graphNodes[0].data,before,'the cells, images and status are as they were');
  assert.equal(store.getState().nodeRunPlan,null);
 });
});
test('"retry the failed cells only" keeps the earlier results and puts the new image in the failed slot',async()=>{
 await withJobTrackingUi(async f=>{
  const cells=Array.from({length:3},(_,slot)=>slot===1?{slot,state:'canceled',reasonCode:null,reason:null}:{slot,state:'done',url:`/generated/v${slot}.png`,nodeId:`out_${slot}`});
  const {store}=setup(f,{nodes:[imageNode('b',{n:3,status:'error',batchCells:cells,batchTotal:3,batchImages:cells.filter(c=>c.state==='done').map(c=>({nodeId:c.nodeId,url:c.url}))})],edges:[]});
  const capture={};const asked=[];
  const plan=id=>planOf(id,{summary:{run:1,reuse:0,unchanged:0,estimate:{byUnit:{images:1},spend:1,unavailableSteps:0}},steps:[planStep({nodeId:'b',requestId:id})]});
  serve(f,{capture,plan,views:[id=>runView(id,'succeeded',[stepView(id,'b','succeeded',{attempts:[attempt({result:result('b')})]})])]});
  const detach=f.runtime.attachConfirmHost();
  const work=f.track(store.getState().retryFailedBatchCells('b'));
  await drive(f,work,()=>f.runtime.currentConfirm()!==null);
  f.runtime.settleConfirm(true,{spendCap:null,dontAsk:false});
  await drive(f,work);detach();
  assert.equal(capture.dry.count,1);assert.equal(capture.submit.count,1,'the submission is the plan the user saw');
  assert.equal(capture.submit.expectedPlanHash,'plan-1');
  const data=store.getState().graphNodes[0].data;
  assert.deepEqual(data.batchImages.map(i=>i.url),['/generated/v0.png','/generated/n_b.png','/generated/v2.png']);
  assert.deepEqual(data.batchCells.map(c=>c.state),['done','done','done']);assert.equal(data.batchRetry,null);
  assert.equal(posts(f).filter(p=>!p.body.dryRun).length,1,'one submission, the confirmed one');
 });
});
