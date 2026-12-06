import test from 'node:test';
import assert from 'node:assert/strict';
import {executionTestProcess} from './_executionTestProcess.ts';
import {openRouteHarness} from './_executionRouteHarness.ts';
if(executionTestProcess(import.meta.url)){
 const harness=await openRouteHarness();test.after(()=>harness.close());
 test('saved templates and legacy copies retain inputs/options, discard execution state, and use fresh IDs',async()=>{
  await harness.run('classic',{upstream(){throw Error('No upstream allowed');}},async f=>{
   const {nodeTemplateStore}=await import('../lib/nodeTemplateStore.ts');
   const graph={nodes:[{id:'original',type:'imageNode',position:{x:0,y:0},data:{prompt:'Editable original',provider:'api',model:'gpt-image-2',size:'1536x1024',status:'ready',imageUrl:'/generated/old.png',serverNodeId:'old-result',pendingRequestId:'old-job',recoveryRequestId:'old-job',kieTaskId:'old-task',workflowOutput:'old-final',workflowDraft:{version:1,presetIds:['cinematic'],insertedPrompts:[],requestOptions:{quality:'high',format:'jpeg'},promptMode:'direct'},referenceImages:['data:image/png;base64,fixture']}}],edges:[]};
   const saved=await nodeTemplateStore.create({name:'Reusable workflow fixture',graph});
   assert.equal(saved.graph.nodes[0]!.data!.status,'idle');assert.equal(saved.graph.nodes[0]!.data!.serverNodeId,undefined);
   assert.equal(saved.graph.nodes[0]!.data!.workflowOutput,undefined);assert.deepEqual(saved.graph.nodes[0]!.data!.workflowDraft,graph.nodes[0]!.data.workflowDraft);
   // Simulate a legacy record containing finished/pending job data. Instantiation must not mutate it.
   const {getDb,closeDb}=await import('../lib/db.ts');
   getDb().prepare('UPDATE assets SET metadata = ? WHERE id = ?').run(JSON.stringify({graph}),saved.id);closeDb();
   const first=await nodeTemplateStore.instantiate(saved.id),second=await nodeTemplateStore.instantiate(saved.id);
   assert.notEqual(first.nodes[0]!.id,second.nodes[0]!.id);assert.notEqual(first.nodes[0]!.id,'original');
   const data=first.nodes[0]!.data!;assert.equal(data.prompt,'Editable original');assert.equal(data.status,'idle');
   assert.deepEqual(data.workflowDraft,graph.nodes[0]!.data.workflowDraft);assert.deepEqual(data.referenceImages,graph.nodes[0]!.data.referenceImages);
   for(const field of ['serverNodeId','pendingRequestId','recoveryRequestId','kieTaskId','imageUrl','workflowOutput'])assert.equal(data[field],undefined,field);
   assert.deepEqual((await nodeTemplateStore.get(saved.id))!.graph,graph);assert.equal(f.calls.length,0);
   await nodeTemplateStore.remove(saved.id);
  });
 });
}
