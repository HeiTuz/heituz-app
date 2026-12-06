import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import sharp from 'sharp';
import {executionTestProcess} from './_executionTestProcess.ts';
import {openRouteHarness} from './_executionRouteHarness.ts';
import {KIE_SUNBURST_MODEL} from '../lib/kie/schema.ts';
const json=(data:unknown)=>Response.json({code:200,data});
if(executionTestProcess(import.meta.url)) {
 const harness=await openRouteHarness();test.after(()=>harness.close());
 const png=await sharp({create:{width:8,height:8,channels:3,background:'#eee'}}).png().toBuffer();
 test('Sunburst real HTTP pipeline mock saves distinct model and recovers a successful checkpoint without submission',async()=>{
  await harness.run('classic',{context:{kieApiKey:'fixture-only-sunburst',kiePollDelayMs:0},upstream(call){
   if(call.url.endsWith('createTask'))return json({taskId:'sunburst-fixture-task'});
   if(call.url.includes('recordInfo'))return json({taskId:'sunburst-fixture-task',state:'success',resultJson:JSON.stringify({resultUrls:['https://fixture.invalid/sunburst.png']})});
   return new Response(png,{headers:{'content-type':'image/png'}});
  }},async f=>{
   const response=await f.post({provider:'kie',model:KIE_SUNBURST_MODEL,prompt:'Sunburst synthetic fixture',mode:'direct',size:'kie-sunburst:1:1:2K:opaque'});
   assert.equal(response.status,200,await response.clone().text());await f.waitSettled();const result=await response.json();
   const submitted=JSON.parse(f.calls.find(c=>c.method==='POST')!.body);
   assert.equal(submitted.model,KIE_SUNBURST_MODEL);assert.deepEqual(submitted.input,{prompt:result.actualPrompt,aspect_ratio:'1:1',resolution:'2K',background:'opaque'});
   const filename=result.filename??result.images?.[0]?.filename;assert.ok(filename);
   const bytes=await readFile(join(f.generatedDir,filename));
   const meta=JSON.parse(await readFile(join(f.generatedDir,filename+'.json'),'utf8'));assert.equal(meta.model,KIE_SUNBURST_MODEL);
   const {listHistoryRows}=await import('../lib/historyList.ts');assert.equal((await listHistoryRows(f.generatedDir)).find(row=>row.filename===filename)?.model,KIE_SUNBURST_MODEL);
   const {createDbKieTaskStore}=await import('../lib/kie/dbTaskStore.ts');const receipt=await createDbKieTaskStore().read(f.requestId);
   assert.equal(receipt?.recovery?.body.model,KIE_SUNBURST_MODEL);assert.equal(f.calls.filter(c=>c.method==='POST').length,1);
   (await import('../lib/db.ts')).closeDb();await (await import('../lib/kie/recovery.ts')).resumeKieJob(f.ctx,f.requestId);
   assert.deepEqual(await readFile(join(f.generatedDir,filename)),bytes);assert.equal((await listHistoryRows(f.generatedDir)).length,1);
   assert.equal(f.calls.filter(c=>c.method==='POST').length,1);
  });
 });
 test('Sunburst accepted task resumes from persisted model snapshot with GET only, never recreates unknown',async()=>{
  await harness.run('classic',{context:{kieApiKey:'fixture-only-sunburst'},upstream(call){
   assert.equal(call.method,'GET');if(call.url.includes('recordInfo'))return json({taskId:'sunburst-resume-task',state:'success',resultJson:JSON.stringify({resultUrls:['https://fixture.invalid/resume.png']})});
   return new Response(png,{headers:{'content-type':'image/png'}});
  }},async f=>{
   const {createDbKieTaskStore}=await import('../lib/kie/dbTaskStore.ts');const store=createDbKieTaskStore();
   const snapshot={surface:'classic' as const,actualPrompt:'Saved Sunburst prompt',body:{provider:'kie',model:KIE_SUNBURST_MODEL,size:'kie-sunburst:4:3:2K:opaque',prompt:'Original editable text',mode:'direct'}};
   await store.reserve({requestId:'sunburst-resume',fingerprint:'fixture',taskId:'sunburst-resume-task',status:'accepted',ownerPid:0,recovery:snapshot});
   await store.reserve({requestId:'sunburst-unknown',fingerprint:'fixture-unknown',status:'unknown',ownerPid:0,recovery:snapshot});
   (await import('../lib/db.ts')).closeDb();const {resumeKieJob}=await import('../lib/kie/recovery.ts');
   await resumeKieJob(f.ctx,'sunburst-resume');await resumeKieJob(f.ctx,'sunburst-unknown');
   const rows=await (await import('../lib/historyList.ts')).listHistoryRows(f.generatedDir);
   assert.equal(rows.length,1);assert.equal(rows[0]!.model,KIE_SUNBURST_MODEL);assert.equal(rows[0]!.actualPrompt,'Saved Sunburst prompt');
   assert.equal(f.calls.length,2);assert.ok(f.calls.every(c=>c.method==='GET'));
   assert.equal((await createDbKieTaskStore().read('sunburst-unknown'))?.status,'unknown');
  });
 });
 test('Sunburst existing node generation preserves its own model and creates one task',async()=>{
  await harness.run('node',{context:{kieApiKey:'fixture-only-sunburst',kiePollDelayMs:0},upstream(call){
   if(call.url.endsWith('createTask'))return json({taskId:'sunburst-node-task'});
   if(call.url.includes('recordInfo'))return json({taskId:'sunburst-node-task',state:'success',resultJson:JSON.stringify({resultUrls:['https://fixture.invalid/node.png']})});
   return new Response(png,{headers:{'content-type':'image/png'}});
  }},async f=>{
   const response=await f.post({provider:'kie',model:KIE_SUNBURST_MODEL,prompt:'User node final text',userPrompt:'Editable workflow source',mode:'direct',sessionId:'sunburst-session',clientNodeId:'user-node',size:'kie-sunburst:1:1:1K'});
   assert.equal(response.status,200,await response.clone().text());await f.waitSettled();
   const {createDbKieTaskStore}=await import('../lib/kie/dbTaskStore.ts');const saved=await createDbKieTaskStore().read(f.requestId);
   assert.equal(saved?.recovery?.surface,'node');assert.equal(saved?.recovery?.body.model,KIE_SUNBURST_MODEL);
   assert.equal(JSON.parse(f.calls.find(c=>c.method==='POST')!.body).model,KIE_SUNBURST_MODEL);
   const rows=await (await import('../lib/historyList.ts')).listHistoryRows(f.generatedDir);
   assert.equal(rows[0]!.model,KIE_SUNBURST_MODEL);assert.equal(f.calls.filter(c=>c.method==='POST').length,1);
   assert.equal(rows[0]!.userPrompt,'User node final text');assert.equal(rows[0]!.actualPrompt,'User node final text');
   assert.ok(!JSON.stringify(rows[0]).includes('Editable workflow source'));
  });
 });

}
