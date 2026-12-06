import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setImmediate} from 'node:timers/promises';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';
import {loadUiModule} from './_renderUi.ts';
import {fireIdleTimer} from './_dirtyPreviewWait.ts';

/**
 * The "changed" marks (P5b S12): after a graph is saved and left alone for a moment, the app asks the server what a run of only what
 * changed would do (a dry run) and marks the nodes it would run again. The real store runs against a fake server; nothing here
 * reaches a provider, and the server's answers are the ones the engine gives (tests/run-upstream-api.test.ts, dirty-preview-mpw).
 */

const node=(id,type,data)=>({id,type,position:{x:0,y:0},data:{clientId:id,serverNodeId:null,parentServerNodeId:null,imageUrl:null,status:'empty',pendingRequestId:null,prompt:`prompt of ${id}`,...data}});
const textNode=(id='text')=>node(id,'textNode',{nodeType:'text-input'});
const mpwNode=(id='mpw',over={})=>node(id,'mpwNode',{nodeType:'mpw',mpwEnabled:true,workflowPhase:'ready',workflowOutput:'a written prompt',workflowOrigin:'run',...over});
const imageNode=(id='image',over={})=>node(id,'imageNode',{serverNodeId:`n_${id}`,imageUrl:`/generated/n_${id}.png`,status:'ready',...over});
const promptEdge=(source,target)=>({id:`${source}-${target}`,source,target,sourceHandle:'prompt-out',targetHandle:'prompt-in'});
const imageEdge=(source,target)=>({id:`${source}-${target}`,source,target,sourceHandle:'source-right',targetHandle:'target-left'});
const CHAIN=()=>({nodes:[textNode(),mpwNode(),imageNode()],edges:[promptEdge('text','mpw'),promptEdge('mpw','image')]});

function setup(f,{nodes,edges}=CHAIN(),over={}){
 const store=f.runtime.useAppStore;
 f.runtime.resetDirtyPreviewForTests();
 store.setState({locale:'en',uiMode:'node',graphNodes:nodes,graphEdges:edges,activeSessionId:'session',activeSessionGraphVersion:7,sessionLoading:false,provider:'api',imageModel:'gpt-5.6-luna',quality:'high',format:'jpeg',moderation:'auto',
  getResolvedSize(){return '1024x1024';},imageToolModel:null,reasoningEffort:'low',webSearchEnabled:false,promptMode:'direct',selectedElementIds:[],storyboardActive:false,nodeRunPlan:null,nodeBatchRunning:false,...over});
 return store;
}
const estimate={unit:'images',amount:1,source:'subscription-image-count'};
const reuse={policy:'if-same-input',candidate:null,applied:false};
const step=(nodeId,disposition,nodeType='image.generate')=>({stepId:`stp_${nodeId}`,ordinal:0,nodeId,nodeType,requestId:`r_${nodeId}`,attemptId:disposition==='run'?`att_${nodeId}`:null,disposition,dependsOn:[],inputsFinal:true,inputHash:'h',estimate,lane:{provider:'api',model:'gpt-5.6-luna',billing:'dev'},reuse,inputs:[]});
const planOf=(requestId,steps,unchanged=[])=>({requestId,mode:'dirty',planHash:`plan-${steps.map(s=>s.disposition).join('')}`,summary:{run:steps.filter(s=>s.disposition==='run').length,reuse:0,unchanged:unchanged.length,estimate:{byUnit:{},spend:0,unavailableSteps:0}},unchanged,spendCap:null,steps,dryRun:true});
const MPW_CHANGED=[step('mpw','run','mpw.enhance'),step('image','run')];
const NOTHING_CHANGED=[step('mpw','reuse','mpw.enhance'),step('image','reuse')];
const dryRuns=f=>f.requests.filter(r=>r.method==='POST'&&r.url.endsWith('/api/runs'));
const marksOf=f=>f.runtime.useDirtyPreviewStore.getState().marks;

test('only the MPW setting changed: the mpw node and the image node both wear "changed", and the question is a dirty dry run of the leaf',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f);
  f.route('POST','/api/runs',request=>Response.json(planOf(request.body.requestId,MPW_CHANGED)));
  await f.track(f.runtime.runDirtyPreview(store.getState));
  assert.deepEqual(marksOf(f),{mpw:'changed',image:'changed'});
  assert.equal(f.runtime.useDirtyPreviewStore.getState().sessionId,'session');
  const [body]=dryRuns(f).map(r=>r.body);
  assert.equal(dryRuns(f).length,1);
  assert.deepEqual([body.dryRun,body.mode,body.targets,body.reuse,body.sessionId,body.graphVersion],[true,'dirty',['image'],'if-same-input','session',7]);
  assert.equal(body.settings.provider,'api','the plan is made from the same panel values a run would use');
 });
});

test('nothing changed: the target takes its earlier result and no node is marked',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f);
  f.route('POST','/api/runs',request=>Response.json(planOf(request.body.requestId,NOTHING_CHANGED)));
  await f.track(f.runtime.runDirtyPreview(store.getState));
  assert.deepEqual(marksOf(f),{});
 });
});

test('a node that never ran has nothing that changed: it is not marked, and a graph with no result asks nothing',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f,{nodes:[textNode(),mpwNode('mpw',{workflowPhase:undefined,workflowOutput:''}),imageNode('image',{serverNodeId:null,imageUrl:null,status:'empty'})],edges:CHAIN().edges});
  f.route('POST','/api/runs',request=>Response.json(planOf(request.body.requestId,MPW_CHANGED)));
  await f.track(f.runtime.runDirtyPreview(store.getState));
  assert.equal(dryRuns(f).length,0,'no result anywhere: nothing to be changed from, no question');
  assert.deepEqual(marksOf(f),{});
  // The image has a result, the prompt writer does not (a reloaded graph keeps no output for it): it counts through the node it feeds.
  store.setState({graphNodes:[textNode(),mpwNode('mpw',{workflowPhase:undefined,workflowOutput:''}),imageNode()]});
  await f.track(f.runtime.runDirtyPreview(store.getState));
  assert.deepEqual(marksOf(f),{mpw:'changed',image:'changed'});
 });
});

test('one dry run at a time: a save that arrives while one is out is answered after it, never beside it',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f);const gates=[];let inFlight=0,most=0;
  f.route('POST','/api/runs',async request=>{
   inFlight+=1;most=Math.max(most,inFlight);
   const gate=f.defer();gates.push(gate);await gate.promise;
   inFlight-=1;return Response.json(planOf(request.body.requestId,MPW_CHANGED));
  });
  const first=f.track(f.runtime.runDirtyPreview(store.getState));
  await setImmediate();
  assert.equal(dryRuns(f).length,1);
  // Two more saves while the first question is out.
  await f.track(f.runtime.runDirtyPreview(store.getState));
  await f.track(f.runtime.runDirtyPreview(store.getState));
  assert.equal(dryRuns(f).length,1,'asked once while one is on its way');
  gates[0].resolve();await first;
  assert.deepEqual(marksOf(f),{mpw:'changed',image:'changed'});
  // The saves that came in meanwhile ask again after the idle time, as one question.
  const idle=[...f.timers].filter(([,t])=>t.delay===f.runtime.PREVIEW_IDLE_MS);
  assert.equal(idle.length,1,'one pending question, however many saves came in');
  store.setState({graphNodes:store.getState().graphNodes.map(n=>n.id==='mpw'?{...n,data:{...n.data,mpwModel:'other'}}:n)});
  const again=f.track(f.runTimer(idle[0][0]));
  await setImmediate();
  gates[1]?.resolve();await again;
  assert.equal(dryRuns(f).length,2);
  assert.equal(most,1,'never two dry runs at once');
 });
});

test('a dry run that fails leaves its nodes "not checked", not unmarked; the next save asks again',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f);let answer='fail';
  f.route('POST','/api/runs',request=>answer==='fail'?Response.json({error:{code:'RUN_BLOCKED',message:'blocked'}},{status:409}):Response.json(planOf(request.body.requestId,NOTHING_CHANGED)));
  await f.track(f.runtime.runDirtyPreview(store.getState));
  assert.deepEqual(marksOf(f),{mpw:'unknown',image:'unknown'},'the text node wears nothing');
  answer='ok';
  await f.track(f.runtime.runDirtyPreview(store.getState));
  assert.equal(dryRuns(f).length,2,'the same graph is asked again after a question that could not be answered');
  assert.deepEqual(marksOf(f),{});
 });
});

test('the same graph is not asked twice (moving a node changes nothing); a changed prompt is',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f);
  f.route('POST','/api/runs',request=>Response.json(planOf(request.body.requestId,NOTHING_CHANGED)));
  await f.track(f.runtime.runDirtyPreview(store.getState));
  store.setState({graphNodes:store.getState().graphNodes.map(n=>({...n,position:{x:90,y:40}})),activeSessionGraphVersion:8});
  await f.track(f.runtime.runDirtyPreview(store.getState));
  assert.equal(dryRuns(f).length,1,'a save that only moved nodes asks nothing');
  store.setState({graphNodes:store.getState().graphNodes.map(n=>n.id==='text'?{...n,data:{...n.data,prompt:'something else'}}:n),activeSessionGraphVersion:9});
  await f.track(f.runtime.runDirtyPreview(store.getState));
  assert.equal(dryRuns(f).length,2);
 });
});

test('while a run is under way nothing is asked; the answer of a graph that moved on is thrown away',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f,CHAIN(),{nodeRunPlan:{requestId:'x',target:'image',mode:'upstream',stopping:false}});
  const gates=[];
  f.route('POST','/api/runs',async request=>{const gate=f.defer();gates.push(gate);await gate.promise;return Response.json(planOf(request.body.requestId,MPW_CHANGED));});
  await f.track(f.runtime.runDirtyPreview(store.getState));
  assert.equal(dryRuns(f).length,0,'a run is under way');
  store.setState({nodeRunPlan:null});
  const work=f.track(f.runtime.runDirtyPreview(store.getState));
  await setImmediate();
  store.setState({activeSessionGraphVersion:8});
  gates[0].resolve();await work;
  assert.deepEqual(marksOf(f),{},'the graph was saved again meanwhile: the answer is about a graph that is gone');
  // Outside the node screen no question is asked either.
  store.setState({uiMode:'classic',activeSessionGraphVersion:9});
  await f.track(f.runtime.runDirtyPreview(store.getState));
  assert.equal(dryRuns(f).length,1);
 });
});

const idleTimers=f=>[...f.timers].filter(([,t])=>t.delay===f.runtime.PREVIEW_IDLE_MS);
/**
 * Lets the pending idle timer fire. `answered`: the question it starts will be asked, so its answer (new marks in the store) is waited
 * for; a question that is dropped (not the node screen, a run under way, a session loading) is decided before the app's first await.
 */
const askNow=(f,answered=true)=>fireIdleTimer(f,{answered});

test('a setting a run is made with changes the marks without a save: the panel values and the prompt writer ask again, a node that only moves asks nothing',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f);let answer=NOTHING_CHANGED;
  f.route('POST','/api/runs',request=>Response.json(planOf(request.body.requestId,answer)));
  const stop=f.runtime.watchDirtyPreview(store);
  try{
   assert.equal(idleTimers(f).length,1,'watching asks once, so a canvas opened on results gets its marks');
   await askNow(f);
   assert.equal(dryRuns(f).length,1);
   assert.deepEqual(marksOf(f),{});
   // The default prompt-writer engine and model are in the question, so changing them is a change for every node that inherits them.
   answer=MPW_CHANGED;
   f.runtime.useMpwStore.setState({engine:'claude',models:{...f.runtime.useMpwStore.getState().models,claude:'a-model'}});
   assert.equal(idleTimers(f).length,1);
   await askNow(f);
   assert.equal(dryRuns(f).length,2);
   assert.deepEqual([dryRuns(f)[1].body.settings.mpw.engine,dryRuns(f)[1].body.settings.mpw.models.claude],['claude','a-model']);
   assert.deepEqual(marksOf(f),{mpw:'changed',image:'changed'},'no save happened: the settings alone moved the marks');
   // The panel values too.
   store.setState({quality:'low'});
   assert.equal(idleTimers(f).length,1);
   await askNow(f);
   assert.equal(dryRuns(f)[2].body.settings.quality,'low');
   // Nothing a question depends on moved: no timer.
   store.setState({graphNodes:store.getState().graphNodes.map(n=>({...n,position:{x:5,y:5}})),selectedElementIds:['x']});
   assert.equal(idleTimers(f).length,0);
  }finally{stop();}
 });
});

test('coming back to the node screen, a run that ends and a session that finishes opening each ask again; stopping the watch stops the asking',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f,CHAIN(),{uiMode:'classic'});
  f.route('POST','/api/runs',request=>Response.json(planOf(request.body.requestId,MPW_CHANGED)));
  const stop=f.runtime.watchDirtyPreview(store);
  const settle=(answered)=>askNow(f,answered);
  try{
   await settle(false);
   assert.equal(dryRuns(f).length,0,'not the node screen: the question is dropped');
   store.setState({uiMode:'node'});
   await settle(true);
   assert.equal(dryRuns(f).length,1);
   // A run starts (nothing is asked while it is under way) and ends: the end asks, even with no save in between.
   store.setState({nodeRunPlan:{requestId:'x',target:'image',mode:'upstream',stopping:false}});
   await settle(false);
   assert.equal(dryRuns(f).length,1);
   store.setState({nodeRunPlan:null,graphNodes:store.getState().graphNodes.map(n=>n.id==='mpw'?{...n,data:{...n.data,mpwModel:'other'}}:n)});
   await settle(true);
   assert.equal(dryRuns(f).length,2);
   // Another session finishing its load.
   store.setState({sessionLoading:true,activeSessionId:'other'});
   await settle(false);
   store.setState({sessionLoading:false});
   await settle(true);
   assert.equal(dryRuns(f).length,3);
  }finally{stop();}
  store.setState({quality:'medium'});
  assert.equal(idleTimers(f).length,0,'a stopped watch asks nothing');
 });
});

test('several leaves are asked one after another, and what each says is put together',async()=>{
 await withJobTrackingUi(async f=>{
  const store=setup(f,{nodes:[imageNode('a'),imageNode('b'),imageNode('c')],edges:[imageEdge('a','b')]});
  let open=0,most=0;
  f.route('POST','/api/runs',async request=>{
   open+=1;most=Math.max(most,open);await setImmediate();open-=1;
   return Response.json(planOf(request.body.requestId,request.body.targets[0]==='c'?[step('c','run')]:[step('a','reuse'),step('b','reuse')]));
  });
  await f.track(f.runtime.runDirtyPreview(store.getState));
  assert.deepEqual(dryRuns(f).map(r=>r.body.targets[0]),['b','c'],'a is read by b, so it is covered by b');
  assert.equal(most,1);
  assert.deepEqual(marksOf(f),{c:'changed'});
 });
});

test('a graph with more leaves than the cap checks the first ones and says "not checked" for the rest',async()=>{
 await withJobTrackingUi(async f=>{
  const ids=['a','b','c','d','e','f','g','h'];
  const store=setup(f,{nodes:ids.map(id=>imageNode(id)),edges:[]});
  f.route('POST','/api/runs',request=>Response.json(planOf(request.body.requestId,[step(request.body.targets[0],'reuse')])));
  await f.track(f.runtime.runDirtyPreview(store.getState));
  assert.equal(dryRuns(f).length,f.runtime.MAX_PREVIEW_TARGETS);
  assert.deepEqual(marksOf(f),{g:'unknown',h:'unknown'});
 });
});

test('the badge: a dot and a word in each language, and the marks of another session are not shown',async()=>{
 const ui=await loadUiModule(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { useDirtyPreviewStore } from "./ui/src/store/dirtyPreviewStore";
  import { DirtyBadge } from "./ui/src/components/node-canvas/DirtyBadge.tsx";
  export function render(locale, session, marks, id) {
    Object.assign(useAppStore.getState(), { locale, activeSessionId: "s1" });
    useDirtyPreviewStore.setState({ sessionId: session, marks });
    return renderToStaticMarkup(createElement(DirtyBadge, { nodeId: id }));
  }`,[{ name: 'marks-stand-in', setup(b) {
   // Server rendering reads a zustand store's initial state; this render is about the state the test just gave it.
   b.onResolve({ filter: /store\/dirtyPreviewStore$/ }, () => ({ path: 'marks', namespace: 'marks-stand-in' }));
   b.onLoad({ filter: /.*/, namespace: 'marks-stand-in' }, () => ({ loader: 'js', contents: [
    'const state = { sessionId: null, marks: {} };',
    'export const useDirtyPreviewStore = Object.assign((select) => select(state), { getState: () => state, setState: (patch) => Object.assign(state, patch) });'].join('\n') }));
  } }]);
 const marks={mpw:'changed',image:'unknown'};
 assert.match(ui.render('en','s1',marks,'mpw'),/data-mark="changed"[^>]*>Changed</);
 assert.match(ui.render('ko','s1',marks,'mpw'),/>바뀜</);
 assert.match(ui.render('en','s1',marks,'image'),/data-mark="unknown"[^>]*>Not checked</);
 assert.match(ui.render('ko','s1',marks,'image'),/>확인 안 됨</);
 assert.match(ui.render('zh-Hans','s1',marks,'mpw'),/>已变更</);
 assert.match(ui.render('zh-Hant','s1',marks,'image'),/>未檢查</);
 assert.equal(ui.render('en','s1',marks,'text'),'','a node with no mark wears none');
 assert.equal(ui.render('en','another',marks,'mpw'),'','marks made for another session are not shown');
});

test('the node canvas watches the settings for as long as it is open (the wiring the store tests start from)',()=>{
 const canvas=readFileSync('ui/src/components/NodeCanvas.tsx','utf8');
 assert.match(canvas,/useEffect\(\(\) => watchDirtyPreview\(useAppStore\), \[\]\)/,'mounting starts the watch and unmounting stops it');
 assert.match(canvas,/import \{ watchDirtyPreview \} from "\.\.\/store\/storeDirtyPreview"/);
});
