import test from 'node:test';
import assert from 'node:assert/strict';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';
function graph(){return {nodes:[
 {id:'t',type:'textNode',position:{x:0,y:0},data:{nodeType:'text-input',prompt:'Editable original',workflowDraft:{version:1,presetIds:['cinematic'],insertedPrompts:[],promptMode:'direct',requestOptions:{size:'1536x1024',quality:'high',format:'jpeg'}}}},
 {id:'m',type:'mpwNode',position:{x:300,y:0},data:{nodeType:'mpw',prompt:'',mpwEnabled:true,mpwEngine:'codex',mpwModel:'gpt-6-luna',workflowOutput:'Old final',workflowPhase:'ready'}},
 {id:'i',type:'imageNode',position:{x:600,y:0},data:{status:'ready',prompt:'',provider:'api',model:'gpt-5.6-luna',size:'1536x1024',workflowDraft:{version:1,presetIds:['cinematic'],insertedPrompts:[],promptMode:'direct',requestOptions:{size:'1536x1024',quality:'high',format:'jpeg'}},referenceImages:['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'],serverNodeId:'old-result',parentServerNodeId:'old-parent',extraParentServerNodeIds:['old-extra'],pendingRequestId:'old-job',recoveryRequestId:'old-job',kieTaskId:'old-task',imageUrl:'/generated/old.png',partialImageUrl:'old-partial',errorInfo:{code:'old'},videoContinuity:{root:'old'}}},
 ],edges:[{id:'a',source:'t',target:'m',sourceHandle:'prompt-out',targetHandle:'prompt-in'},{id:'b',source:'m',target:'i',sourceHandle:'prompt-out',targetHandle:'prompt-in'}]};}
function setup(f){const store=f.runtime.useAppStore;store.setState({activeSessionId:'reused',activeSessionGraphVersion:1,sessionLoading:false,activeGenerations:0,graphNodes:[],graphEdges:[],recordGraphHistory(){},scheduleGraphSave(){},async flushGraphSave(){},showToast(){},startInFlightPolling(){},inFlight:[],quality:'low',format:'webp',provider:'oauth',imageModel:'gpt-6-luna',selectedElementIds:[],multimode:false,videoModelSelected:false});return store;}
test('legacy saved workflow reuses only inputs; references are persisted and no execution starts',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f),input=graph(),before=structuredClone(input);
  assert.equal(await f.runtime.reuseNodeTemplate(input),true);assert.deepEqual(input,before);
  const nodes=store.getState().graphNodes,image=nodes[2];
  assert.equal(image.data.serverNodeId,null);assert.equal(image.data.parentServerNodeId,null);assert.equal(image.data.pendingRequestId,null);assert.equal(image.data.imageUrl,null);assert.equal(image.data.status,'empty');
  for(const key of ['recoveryRequestId','kieTaskId','extraParentServerNodeIds','partialImageUrl','errorInfo','videoContinuity'])assert.equal(image.data[key],undefined,key);
  assert.equal(nodes[1].data.workflowOutput,undefined);assert.equal(nodes[0].data.prompt,'Editable original');
  assert.equal(image.data.workflowDraft.requestOptions.quality,'high');assert.equal(nodes[1].data.mpwEnabled,true);
  assert.deepEqual(f.runtime.loadNodeRefs('reused','i'),image.data.referenceImages);assert.equal(f.requests.length,0);
 });
});
test('reused workflow reaches the node executor with its saved options and MPW choices in the graph; the app builds no request and calls no MPW',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f);await f.runtime.reuseNodeTemplate(graph());
  f.runtime.useMpwStore.setState({enabled:false,engine:'claude',models:{codex:'changed',claude:'changed'}});
  f.route('POST','/api/mpw/prepare',()=>{throw new Error('the app must not call MPW: the engine runs the prompt chain');});
  const stop=()=>Response.json({error:{code:'FAKE_STOP',message:'No model called'}},{status:400});
  f.route('POST','/api/runs',stop);f.route('POST','/api/nodes/generate',stop);
  await store.getState().runGenerateNodeInPlace('i');
  const request=f.requests.find(r=>r.method==='POST'&&r.url.endsWith('/api/runs'));assert.ok(request);
  assert.equal(f.requests.filter(r=>r.url.includes('/mpw/prepare')).length,0);
  const body=request.body;assert.equal(Object.hasOwn(body,'nodeRequests'),false);assert.deepEqual(body.targets,['i']);assert.equal(body.mode,'node');assert.equal(body.upstreamReuse,'never');
  // What the engine reads from the saved graph is what the reuse restored: the node's own lane and options, and the MPW choice of the MPW node.
  const [text,mpw,image]=store.getState().graphNodes;
  assert.deepEqual([image.data.provider,image.data.model,image.data.workflowDraft.requestOptions.quality,image.data.workflowDraft.requestOptions.format],['api','gpt-5.6-luna','high','jpeg']);
  assert.deepEqual([mpw.data.mpwEngine,mpw.data.mpwModel,mpw.data.mpwEnabled],['codex','gpt-6-luna',true]);
  // The panel and the MPW preferences travel only as stand-ins for a node that carries nothing of its own.
  assert.deepEqual(body.settings.mpw,{engine:'claude',models:{codex:'changed',claude:'changed'}});assert.equal(body.settings.provider,'oauth');
  assert.deepEqual(body.nodeInputs.i.references,['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB']);
  assert.equal(body.nodeInputs.i.parentNodeId,undefined,'a restored node has no parent to send');assert.equal(text.data.prompt,'Editable original');
 });
});
test('active execution and failed reference persistence preserve the current graph',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f);store.setState({activeGenerations:1});await assert.rejects(f.runtime.reuseNodeTemplate(graph()),/BUSY/);assert.equal(store.getState().graphNodes.length,0);
  store.setState({activeGenerations:0});f.storage.setItem=()=>{throw Error('fixture quota');};
  await assert.rejects(f.runtime.reuseNodeTemplate(graph()),/REFERENCE_SAVE_FAILED/);assert.equal(store.getState().graphNodes.length,0);assert.equal(f.requests.length,0);
 });
});
