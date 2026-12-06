import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';
function setup(f,mpw=false){const store=f.runtime.useAppStore;f.runtime.useMpwStore.setState({enabled:mpw,engine:'codex',models:{codex:'gpt-6-luna',claude:'fixture-claude'}});
 const image={id:'image',type:'imageNode',position:{x:600,y:0},data:{clientId:'image',serverNodeId:null,parentServerNodeId:null,imageUrl:null,status:'empty',pendingRequestId:null,prompt:'Final original',referenceImages:['data:image/png;base64,ORIGINAL']}};
 const nodes=mpw?[{id:'text',type:'textNode',position:{x:0,y:0},data:{nodeType:'text-input',prompt:'Editable original'}},{id:'mpw',type:'mpwNode',position:{x:300,y:0},data:{nodeType:'mpw',prompt:'',mpwEnabled:true}},image]:[image];
 const edges=mpw?[{id:'a',source:'text',target:'mpw',sourceHandle:'prompt-out',targetHandle:'prompt-in'},{id:'b',source:'mpw',target:'image',sourceHandle:'prompt-out',targetHandle:'prompt-in'}]:[];
 let flushes=0;store.setState({graphNodes:nodes,graphEdges:edges,activeSessionId:'session',activeSessionGraphVersion:3,sessionLoading:false,provider:'api',imageModel:'gpt-5.6-luna',quality:'high',format:'jpeg',moderation:'auto',getResolvedSize(){return '1536x1024';},imageToolModel:null,reasoningEffort:'low',webSearchEnabled:false,promptMode:'direct',selectedElementIds:[],storyboardActive:false,referenceLimit:5,multimode:false,videoModelSelected:false,activeGenerations:0,inFlight:[],recordGraphHistory(){},scheduleGraphSave(){},async flushGraphSave(){flushes++;},startInFlightPolling(){},showToast(){}});
 return {store,flushes:()=>flushes};}
async function until(f,predicate){for(let i=0;i<100;i++){if(predicate())return;for(const [id,t] of f.timers)if(t.delay===50)await f.runTimer(id);await setImmediate();}assert.ok(predicate(),'fixture did not reach event');}
async function start(f,store,mpw=false){f.serveEngineRuns();f.route('POST','/api/runs',()=>Response.json({}, {status:202}));const running=f.track(store.getState().runGenerateNodeInPlace('image'));await until(f,()=>f.ledger.events.some(e=>e.startsWith('stream:create')));f.openStream();await until(f,()=>f.requests.some(r=>r.method==='POST'&&r.url.endsWith('/api/runs')));const posted=f.requests.find(r=>r.method==='POST'&&r.url.endsWith('/api/runs'));return {running,request:posted.node,submission:posted.body,snapshot:await f.engineSnapshot(posted,mpw?[{enabled:true,engine:'codex',model:'gpt-6-luna'}]:[])};}
const done=request=>({requestId:request.requestId,nodeId:'version-1',url:'/generated/version-1.jpeg',image:'data:image/jpeg;base64,FAKE',filename:'version-1.jpeg',model:request.model,provider:request.provider,size:request.size,quality:request.quality,format:'jpeg',actualPrompt:request.prompt,elapsed:1,webSearchCalls:0,parentNodeId:null});
test('large image response keeps the persisted execution metadata below the graph data limit',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);const {running,request}=await start(f,store);
  f.emit('done',{...done(request),image:'A'.repeat(2_500_000)});await running;
  const data=store.getState().graphNodes[0].data;
  assert.equal(Object.hasOwn(data.resultExecution.result,'image'),false);
  assert.ok(JSON.stringify(data.resultExecution).length<100_000);
  const reopened=f.runtime.mapSessionToGraph({id:'session',graphVersion:1,nodes:[{id:'image',x:0,y:0,data:JSON.parse(JSON.stringify(data))}],edges:[]}).graphNodes[0].data;
  assert.equal(reopened.imageUrl,'/generated/version-1.jpeg');
  assert.equal(reopened.resultExecution.result.actualPrompt,request.prompt);
  assert.equal(reopened.resultExecution.request.requestId,request.requestId);
 });
});
test('delayed completion binds clicked input and preserves a newer edited draft',async()=>{
 await withJobTrackingUi(async f=>{const {store,flushes}=setup(f);const {running,request,submission}=await start(f,store);
  assert.ok(flushes()>0);assert.equal(store.getState().graphNodes[0].data.pendingExecution,undefined,'the execution ledger, not the graph, keeps the submission');
  assert.equal(submission.graphVersion,3);assert.deepEqual(submission.targets,['image']);assert.equal(submission.mode,'node');assert.equal(submission.requestId,request.requestId);
  // The app sends the panel and the images it holds, not a provider request and not a snapshot: the engine builds both from the saved graph.
  assert.equal(Object.hasOwn(submission,'nodeRequests'),false);assert.equal(Object.hasOwn(submission,'clientSnapshot'),false);assert.equal(Object.hasOwn(submission,'clientSnapshots'),false);
  assert.equal(submission.upstreamReuse,'never','pressing Generate on a node asks for fresh work, as it always did');
  assert.equal(submission.settings.quality,'high');assert.equal(submission.settings.format,'jpeg');assert.equal(submission.settings.provider,'api');assert.equal(submission.settings.model,'gpt-5.6-luna');assert.equal(submission.settings.size,'1536x1024');
  assert.deepEqual(Object.keys(submission.nodeInputs),['image']);assert.deepEqual(submission.nodeInputs.image.references,['data:image/png;base64,ORIGINAL']);
  const saved=JSON.parse(JSON.stringify(store.getState().graphNodes[0]));assert.equal(saved.data.pendingRequestId,request.requestId);
  store.setState({graphNodes:[{...saved,data:{...saved.data,prompt:'New editable draft',model:'gpt-5.4',size:'1024x1024',referenceImages:['data:image/png;base64,EDITED'],workflowDraft:{version:1,presetIds:[],insertedPrompts:[],promptMode:'direct',requestOptions:{quality:'low',format:'png'}}}}]});
  f.emit('done',done(request));await running;const data=store.getState().graphNodes[0].data;
  assert.equal(data.prompt,'New editable draft');assert.equal(data.model,'gpt-5.4');assert.equal(data.size,'1024x1024');assert.equal(data.workflowDraft.requestOptions.quality,'low');
  assert.equal(data.resultExecution.result.nodeId,'version-1');assert.equal(data.resultExecution.result.model,'gpt-5.6-luna');assert.equal(data.resultExecution.result.quality,'high');assert.equal(data.resultExecution.result.size,'1536x1024');assert.equal(data.pendingExecution,undefined);
  // What the node keeps about how its result was made is the snapshot the engine built with the request (read from the run view).
  const execution=data.resultExecution;assert.equal(execution.request.requestId,request.requestId);assert.equal(execution.request.quality,'high');
  assert.equal(execution.referenceDigests[0].length,64);assert.equal(Object.hasOwn(execution.request,'references'),false);
  assert.equal(f.requests.filter(r=>r.method==='POST').length,1);
  assert.ok(f.requests.some(r=>r.method==='GET'&&r.url.includes('/api/runs?requestId=')),'the snapshot is read from the ledger after the run');
 });
});
test('global edits while the pending node is saved cannot change clicked options; the app never calls MPW itself',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f,true),gate=f.defer();store.setState({graphNodes:store.getState().graphNodes.map(n=>n.id==='image'?{...n,data:{...n.data,referenceImages:['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB']}}:n)});
  let saving=false;store.setState({async flushGraphSave(){saving=true;await gate.promise;}});
  f.serveEngineRuns({mpw:[{enabled:true,engine:'codex',model:'gpt-6-luna'}],promptSteps:[{stepId:'stp_mpw',ordinal:0,nodeId:'mpw',nodeType:'mpw.enhance',requestId:'prompt-step-id',state:'succeeded',disposition:'run',reuse:{policy:'if-same-input',candidate:null,applied:false},reusedFromAttemptId:null,resultText:'Final enhanced only',attempts:[],clientSnapshot:null}]});
  f.route('POST','/api/runs',()=>Response.json({}, {status:202}));
  const running=f.track(store.getState().runGenerateNodeInPlace('image'));await until(f,()=>saving);
  // The panel changes while the clicked node is being saved: the run goes out with the values of the click.
  store.setState({quality:'low',format:'webp',imageModel:'gpt-5.4',getResolvedSize(){return '1024x1024';}});gate.resolve();
  await until(f,()=>f.ledger.events.some(e=>e.startsWith('stream:create')));f.openStream();await until(f,()=>f.requests.some(r=>r.url.endsWith('/api/runs')));
  const submission=f.requests.find(r=>r.url.endsWith('/api/runs')).body,request=f.requests.find(r=>r.url.endsWith('/api/runs')).node;
  assert.equal(submission.settings.quality,'high');assert.equal(submission.settings.format,'jpeg');assert.equal(submission.settings.model,'gpt-5.6-luna');assert.equal(submission.settings.size,'1536x1024');
  assert.deepEqual(submission.settings.mpw,{engine:'codex',models:{codex:'gpt-6-luna',claude:'fixture-claude'}},'the MPW choice of the click travels as a setting; the engine runs MPW');
  assert.deepEqual(submission.nodeInputs.image.references,['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB']);
  assert.equal(Object.hasOwn(submission,'nodeRequests'),false);
  f.emit('done',done(request));await running;
  assert.equal(f.requests.filter(r=>r.url.includes('/mpw/prepare')).length,0,'the app does not call MPW');
  assert.equal(f.requests.filter(r=>r.method==='POST').length,1);
  const [text,mpwNode,image]=store.getState().graphNodes;assert.equal(text.data.prompt,'Editable original');
  assert.equal(mpwNode.data.workflowOutput,'Final enhanced only','the prompt node shows what its engine step wrote');assert.equal(mpwNode.data.workflowPhase,'ready');assert.equal(mpwNode.data.workflowOrigin,'run','and that the step ran, not reused');
  assert.equal(image.data.resultExecution.mpw[0].model,'gpt-6-luna');
 });
});
test('old stream phases and completion cannot replace a newer request owner',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);const {running,request}=await start(f,store);const old=store.getState().graphNodes[0];store.setState({graphNodes:[{...old,data:{...old.data,pendingRequestId:'new-owner',recoveryRequestId:'new-owner',pendingPhase:'new-phase',prompt:'New owner'}}]});
  f.emit('partial',{requestId:request.requestId,image:'old-partial'});f.emit('phase',{requestId:request.requestId,phase:'old-phase'});f.emit('done',done(request));await running;
  const data=store.getState().graphNodes[0].data;assert.equal(data.pendingRequestId,'new-owner');assert.equal(data.pendingPhase,'new-phase');assert.equal(data.imageUrl,null);assert.equal(data.resultExecution,undefined);assert.equal(data.prompt,'New owner');
 });
});
const ledgerRun=(request,state,snapshot,attempt={})=>({schema:'imggen2.run/1',runId:'run_1',requestId:request.requestId,state,steps:[{clientSnapshot:snapshot,attempts:[{state,...attempt}]}]});
async function reopened(f,store,request,node){
 store.setState({graphNodes:[{...node,data:{...node.data,status:'empty',pendingRequestId:null,recoveryRequestId:request.requestId,prompt:'New reopened draft',model:'gpt-5.4',size:'1024x1024'}}]});
}
test('a reopened pending node adopts the ledger result with its stored snapshot, without rewriting the draft or resubmitting',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);const {running,request,snapshot}=await start(f,store);const node=JSON.parse(JSON.stringify(store.getState().graphNodes[0]));
  f.emit('done',done(request));await running;await reopened(f,store,request,node);
  f.route('GET','/api/history',()=>Response.json({items:[]}));
  f.route('GET','/api/runs',()=>Response.json({runs:[]}));await f.runtime.recoverGraphNodesFromHistory(store.getState,store.setState);assert.equal(store.getState().graphNodes[0].data.recoveryRequestId,request.requestId,'no ledger record and no history: nothing to adopt yet');
  f.route('GET','/api/runs',()=>Response.json({runs:[ledgerRun(request,'running',snapshot)]}));await f.runtime.recoverGraphNodesFromHistory(store.getState,store.setState);assert.equal(store.getState().graphNodes[0].data.recoveryRequestId,request.requestId,'still running: left to the normal reconciliation');
  f.route('GET','/api/runs',()=>Response.json({runs:[ledgerRun(request,'succeeded',snapshot,{result:{nodeId:'version-1',filename:'version-1.jpeg',sha256:'ab',bytes:3}})]}));await f.runtime.recoverGraphNodesFromHistory(store.getState,store.setState);
  const data=store.getState().graphNodes[0].data;assert.equal(data.status,'ready');assert.equal(data.imageUrl,'/generated/version-1.jpeg');assert.equal(data.serverNodeId,'version-1');assert.equal(data.recoveryRequestId,null);
  assert.equal(data.prompt,'New reopened draft');assert.equal(data.model,'gpt-5.4');assert.equal(data.size,'1024x1024');assert.equal(data.resultExecution.result.quality,'high');assert.equal(data.resultExecution.result.requestId,request.requestId);
  const requests=f.requests.length;await f.runtime.recoverGraphNodesFromHistory(store.getState,store.setState);assert.equal(f.requests.length,requests,'an adopted node asks nothing more');assert.equal(f.requests.filter(r=>r.method==='POST').length,1);
 });
});
test('a reopened node whose run ended unknown is shown as unknown with no retry, and nothing is submitted',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);const {running,request,snapshot}=await start(f,store);const node=JSON.parse(JSON.stringify(store.getState().graphNodes[0]));
  f.emit('error',{requestId:request.requestId,code:'OAUTH_IMAGE_TIMEOUT',error:'timed out'});await running;await reopened(f,store,request,node);
  f.route('GET','/api/history',()=>Response.json({items:[]}));
  f.route('GET','/api/runs',()=>Response.json({runs:[ledgerRun(request,'unknown',snapshot,{reasonCode:'ENGINE_RESTARTED_DURING_SUBMISSION'})]}));
  await f.runtime.recoverGraphNodesFromHistory(store.getState,store.setState);
  const data=store.getState().graphNodes[0].data;assert.equal(data.status,'error');assert.equal(data.errorInfo.code,'JOB_TRACKING_TIMEOUT');assert.equal(data.errorInfo.retryable,false);assert.equal(data.recoveryRequestId,null);assert.equal(data.pendingRequestId,null);
  assert.equal(f.requests.filter(r=>r.method==='POST').length,1,'the original submission only');
 });
});
test('a reopened node with a failed or canceled run settles; one the ledger does not know is matched by history',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);const {running,request,snapshot}=await start(f,store);const node=JSON.parse(JSON.stringify(store.getState().graphNodes[0]));
  f.emit('done',done(request));await running;
  f.route('GET','/api/history',()=>Response.json({items:[]}));
  await reopened(f,store,request,node);f.route('GET','/api/runs',()=>Response.json({runs:[ledgerRun(request,'failed',snapshot,{reason:'provider said no',reasonCode:'SAFETY_REFUSAL'})]}));
  await f.runtime.recoverGraphNodesFromHistory(store.getState,store.setState);assert.equal(store.getState().graphNodes[0].data.status,'error');assert.equal(store.getState().graphNodes[0].data.recoveryRequestId,null);
  await reopened(f,store,request,node);f.route('GET','/api/runs',()=>Response.json({runs:[ledgerRun(request,'canceled',snapshot)]}));
  await f.runtime.recoverGraphNodesFromHistory(store.getState,store.setState);assert.equal(store.getState().graphNodes[0].data.status,'empty');assert.equal(store.getState().graphNodes[0].data.recoveryRequestId,null);
  await reopened(f,store,request,node);f.route('GET','/api/runs',()=>Response.json({runs:[]}));
  f.route('GET','/api/history',()=>Response.json({items:[{...done(request),createdAt:2,sessionId:'session',clientNodeId:'image'}]}));
  await f.runtime.recoverGraphNodesFromHistory(store.getState,store.setState);assert.equal(store.getState().graphNodes[0].data.status,'ready');assert.equal(store.getState().graphNodes[0].data.imageUrl,'/generated/version-1.jpeg');
  assert.equal(f.requests.filter(r=>r.method==='POST').length,1);
 });
});
test('failed pending snapshot save blocks generation submission',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);store.setState({async flushGraphSave(){throw Error('Fixture save failure');}});await store.getState().runGenerateNodeInPlace('image');assert.equal(f.requests.filter(r=>r.method==='POST').length,0);});
});
test('graph reconciliation that replaces the request owner prevents orphan submission',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);store.setState({async flushGraphSave(){store.setState({graphNodes:store.getState().graphNodes.map(n=>({...n,data:{...n.data,pendingRequestId:'reconciled-owner',recoveryRequestId:'reconciled-owner'}}))});}});await store.getState().runGenerateNodeInPlace('image');assert.equal(f.requests.filter(r=>r.method==='POST').length,0);assert.equal(store.getState().graphNodes[0].data.pendingRequestId,'reconciled-owner');});
});
test('a refused run request (stale graph version) surfaces on the node and is not submitted again',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);
  f.route('POST','/api/runs',()=>Response.json({error:{code:'GRAPH_VERSION_MISMATCH',message:'The saved graph changed since this run was requested',details:{expectedVersion:3,currentVersion:4}}},{status:409}));
  const id=await store.getState().runGenerateNodeInPlace('image');
  assert.equal(id,null);const data=store.getState().graphNodes[0].data;
  assert.equal(data.status,'error');assert.equal(data.pendingRequestId,null);assert.match(data.error,/saved graph changed/);
  assert.equal(f.requests.filter(r=>r.method==='POST').length,1,'a refused submission is never retried by the app');
 });
});
test('a node without a saved graph version is not run: the run is planned from the saved graph',async()=>{
 await withJobTrackingUi(async f=>{const {store}=setup(f);store.setState({activeSessionGraphVersion:null});
  await store.getState().runGenerateNodeInPlace('image');
  assert.equal(f.requests.filter(r=>r.method==='POST').length,0);assert.equal(store.getState().graphNodes[0].data.status,'error');
 });
});
