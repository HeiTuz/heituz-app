import test from 'node:test';
import assert from 'node:assert/strict';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';

/**
 * The node execution consent (P5b S1, S6): the decision is made through a Promise that the app's dialog answers. What the
 * dialog is asked to show is plain data (numbers and ids, no sentence), so a language switch needs no new model. These functions
 * send nothing.
 */
const node=(id,prompt,data={})=>({id,type:'imageNode',position:{x:0,y:0},data:{clientId:id,serverNodeId:null,parentServerNodeId:null,imageUrl:null,status:'empty',pendingRequestId:null,prompt,provider:'api',model:'gpt-5.6-luna',size:'1024x1024',referenceImages:[],...data}});
const state=(f)=>{const store=f.runtime.useAppStore;store.setState({locale:'en',quality:'high',provider:'api',imageModel:'gpt-5.6-luna',videoModelSelected:false,getResolvedSize(){return '1024x1024';}});return store.getState();};

test('the execution consent hands the ask a model of what will be sent and returns what it answers',async()=>{
 await withJobTrackingUi(async f=>{const s=state(f);const asked=[];
  const nodes=[node('a','a harbour at dawn',{referenceImages:['x','y']}),node('b','a lighthouse',{provider:'gemini-api',model:'node-model',size:'1536x1024'})];
  assert.equal(await f.runtime.confirmNodeExecutionAsync(nodes,s,async m=>{asked.push(m);return true;}),true);
  assert.equal(await f.runtime.confirmNodeExecutionAsync(nodes,s,async()=>false),false);
  assert.equal(asked.length,1);const model=asked[0];
  assert.equal(model.variant,'execute');assert.equal(model.count,2);assert.equal(model.quality,'high');
  assert.deepEqual(model.rows.map(r=>[r.nodeId,r.provider,r.model,r.size,r.refs,r.prompt]),
   [['a','api','gpt-5.6-luna','1024x1024',2,'a harbour at dawn'],['b','gemini-api','node-model','1536x1024',0,'a lighthouse']],'each node as it will be sent');
  assert.equal(Object.hasOwn(model,'notice'),false,'a model, not a sentence');
  assert.equal(f.requests.filter(r=>r.method==='POST').length,0);
 });
});
test('the execution model clips a long prompt and falls back to the workspace panel for what a node leaves unset',async()=>{
 await withJobTrackingUi(async f=>{const s=state(f);
  const bare=node('a','p'.repeat(300),{provider:undefined,model:undefined,size:undefined});
  const [row]=f.runtime.executeDialogModel([bare],s).rows;
  assert.deepEqual([row.provider,row.model,row.size,row.prompt.length],['api','gpt-5.6-luna','1024x1024',120]);
 });
});
test('the execution consent never asks about nothing',async()=>{
 await withJobTrackingUi(async f=>{const s=state(f);let called=0;
  assert.equal(await f.runtime.confirmNodeExecutionAsync([],s,async()=>{called++;return true;}),false);
  assert.equal(called,0);
 });
});
test('with no dialog on screen the answer is no: a decision that can cost is never taken for the user',async()=>{
 await withJobTrackingUi(async f=>{const s=state(f);
  assert.equal(await f.runtime.confirmNodeExecutionAsync([node('a','p')],s),false);
 });
});
test('the generate-anew model names the one attempt in doubt, with the node\'s own prompt and model',async()=>{
 await withJobTrackingUi(async f=>{const s=state(f);
  const model=f.runtime.nodeAnewModel(node('a','a harbour at dawn'),'att_7',s);
  assert.deepEqual([model.variant,model.attemptIds,model.count,model.prompt,model.provider,model.model],['anew',['att_7'],1,'a harbour at dawn','api','gpt-5.6-luna']);
  assert.equal(model.createdAt,null,'a node held by the ledger keeps no time of its own');
  assert.ok(model.settings.some(r=>r.label==='Prompt'&&r.value==='a harbour at dawn')&&model.settings.some(r=>r.label==='Model'),'the node\'s own values are in the table');
 });
});
