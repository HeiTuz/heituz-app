import test from 'node:test';
import assert from 'node:assert/strict';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';
import {selectImageOptions} from '../lib/engine/request/options.ts';
function setup(f,draft=false){
 const store=f.runtime.useAppStore;f.runtime.useMpwStore.setState({enabled:false});
 const requestOptions={quality:'medium',format:'png',size:'1536x1024',moderation:'auto'};
 store.setState({quality:'low',format:'webp',provider:'api',imageModel:'gpt-5.6-luna',imageToolModel:null,promptMode:'direct',getResolvedSize(){return '1536x1024';},
  graphNodes:[{id:'image',type:'imageNode',position:{x:0,y:0},data:{clientId:'image',serverNodeId:null,parentServerNodeId:null,pendingRequestId:null,imageUrl:null,status:'empty',prompt:'Final execution text',provider:'api',model:'gpt-5.6-luna',size:'1536x1024',...(draft?{workflowDraft:{version:1,presetIds:['cinematic'],insertedPrompts:[],requestOptions,promptMode:'direct'}}:{})}}],graphEdges:[],activeSessionId:"options",activeSessionGraphVersion:1,async flushGraphSave(){},activeGenerations:0,inFlight:[],multimode:false,videoModelSelected:false,selectedElementIds:[],recordGraphHistory(){},scheduleGraphSave(){},startInFlightPolling(){},showToast(){}});
 return store;
}
for(const draft of [false,true])test(`node quality/format edit snapshots existing ${draft?'draft':'legacy'} inputs without execution`,async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f,draft),before=structuredClone(store.getState().graphNodes[0]);
  assert.equal(f.runtime.updateNodeImageOption('image','quality','high'),true);assert.equal(f.runtime.updateNodeImageOption('image','format','jpeg'),true);
  const saved=JSON.parse(JSON.stringify(store.getState().graphNodes[0]));
  assert.equal(saved.data.prompt,before.data.prompt);assert.deepEqual(saved.data.workflowDraft.presetIds,draft?['cinematic']:[]);
  assert.equal(f.requests.length,0);store.setState({quality:'medium',format:'png',graphNodes:[saved]});
  const view=f.runtime.nodeImageOptionView(saved.data,store.getState());assert.equal(view.quality,'high');assert.equal(view.format,'jpeg');
  const stop=()=>Response.json({error:{code:'FAKE_STOP',message:'No real provider called'}},{status:400});f.route('POST','/api/runs',stop);f.route('POST','/api/nodes/generate',stop);
  await store.getState().runGenerateNodeInPlace('image');const request=f.requests.find(r=>r.method==='POST');
  // The engine builds the request from the saved graph, so the node's own edit has to be in the node when it is saved and sent;
  // the submission carries the panel (which only stands in for a node without its own value) and no per-node option of its own.
  const own=store.getState().graphNodes[0].data;assert.equal(own.workflowDraft.requestOptions.quality,'high');assert.equal(own.workflowDraft.requestOptions.format,'jpeg');
  assert.equal(request.body.settings.quality,'medium');assert.equal(request.body.settings.format,'png');
  assert.equal(Object.hasOwn(request.body,'nodeRequests'),false);assert.deepEqual(request.body.nodeInputs??{},{},'no input of this node besides the saved graph');
 });
});
test('model/provider changes hide unsupported options and never send stale quality/format to Sunburst',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f,true);assert.equal(f.runtime.updateNodeImageOption('image','quality','max'),false);
  f.runtime.updateNodeImageOption('image','quality','high');f.runtime.updateNodeImageOption('image','format','jpeg');
  const data={...store.getState().graphNodes[0].data,provider:'kie',model:'gpt-image-2-5-sunburst-text-to-image',size:'kie-sunburst:1:1:1K'};
  store.setState({graphNodes:[{...store.getState().graphNodes[0],data}]});
  const view=f.runtime.nodeImageOptionView(data,store.getState());assert.equal(view.support.has('quality'),false);assert.equal(view.support.has('format'),false);
  assert.equal(f.runtime.updateNodeImageOption('image','quality','high'),false);assert.equal(data.workflowDraft.requestOptions.quality,'high');
  const stop=()=>Response.json({error:{code:'FAKE_STOP',message:'No real provider called'}},{status:400});f.route('POST','/api/runs',stop);f.route('POST','/api/nodes/generate',stop);
  await store.getState().runGenerateNodeInPlace('image');const request=f.requests.find(r=>r.method==='POST');assert.ok(request);
  // The app no longer filters the options of the request: the node keeps its own lane (and the quality the user set before switching)
  // in the saved graph, the submission adds no option of its own, and the engine's filter drops what the Sunburst lane does not take.
  const own=store.getState().graphNodes[0].data;assert.deepEqual([own.provider,own.model,own.size],['kie','gpt-image-2-5-sunburst-text-to-image','kie-sunburst:1:1:1K']);
  assert.equal(Object.hasOwn(request.body,'nodeRequests'),false);assert.deepEqual(request.body.nodeInputs??{},{});
  const sent=selectImageOptions(own.provider,own.model,{...own.workflowDraft.requestOptions,size:own.size});
  assert.equal(Object.hasOwn(sent,'quality'),false);assert.equal(Object.hasOwn(sent,'format'),false);assert.equal(sent.size,'kie-sunburst:1:1:1K');
 });
});
test('renderer-specific qualities and busy node edits obey existing support contract',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f,true),node=store.getState().graphNodes[0];node.data.workflowDraft.requestOptions.imageToolModel='gpt-image-2.5-flare';
  assert.equal(f.runtime.updateNodeImageOption('image','quality','max'),true);
  const saved=store.getState().graphNodes[0];saved.data.workflowDraft.requestOptions.imageToolModel=undefined;
  assert.equal(f.runtime.nodeImageOptionView(saved.data,store.getState()).quality,'medium');
  assert.equal(f.runtime.imageRequestOptions('api','gpt-5.6-luna',saved.data.workflowDraft.requestOptions).quality,'medium');
  store.setState({graphNodes:[{...saved,data:{...saved.data,status:'pending'}}]});assert.equal(f.runtime.updateNodeImageOption('image','format','png'),false);
  assert.equal(f.requests.length,0);
 });
});
test('video nodes never gain image quality/format controls',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f,true),node=store.getState().graphNodes[0];store.setState({graphNodes:[{...node,data:{...node.data,video:{duration:4}}}]});
  const view=f.runtime.nodeImageOptionView(store.getState().graphNodes[0].data,store.getState());
  assert.equal(view.support.has('quality'),false);assert.equal(view.support.has('format'),false);
  assert.equal(f.runtime.updateNodeImageOption('image','quality','high'),false);assert.equal(f.requests.length,0);
 });
});
