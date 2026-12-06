import test from 'node:test';
import assert from 'node:assert/strict';
import {KIE_MODEL,KIE_SUNBURST_MODEL,kieImagePayload} from '../lib/kie/schema.ts';
import {kieSizeValue,kieSizeOptions,isKieSize} from '../lib/kie/options.ts';
import {developmentPrice,buildDevelopmentPolicy} from '../lib/credits/developmentPolicy.ts';
import {developmentFixturePricing} from '../lib/credits/developmentPricing.ts';
import {imageRequestOptions} from '../ui/src/lib/imageOptionSupport.ts';
import {summarySize} from '../ui/src/lib/generationSummary.ts';
// Independent lists from selected Sunburst form and docs.kie.ai/43286810e0.
const ratios=['auto','1:1','3:2','2:3','16:9','9:16','4:3','3:4','21:9','27:16','16:27','9:8','8:9'];
test('Sunburst distinct model and verified combinations map UI → payload; Image 2 stays separate',()=>{
 let count=0;
 for(const resolution of ['1K','2K','4K'] as const)for(const ratio of ratios) {
  if(resolution!=='1K'&&['27:16','16:27','9:8','8:9'].includes(ratio))continue;
  for(const background of ['auto','opaque','transparent'] as const) {
   const size=kieSizeValue(ratio as Parameters<typeof kieSizeValue>[0],resolution,background,KIE_SUNBURST_MODEL);
   assert.equal(isKieSize(size),true);assert.equal(kieSizeOptions(size,KIE_MODEL),null);
   const ui=imageRequestOptions('kie',KIE_SUNBURST_MODEL,{size,quality:'high',format:'png',webSearchEnabled:true});
   assert.deepEqual(ui,{provider:'kie',model:KIE_SUNBURST_MODEL,size});
   assert.deepEqual(kieImagePayload({model:ui.model,prompt:'Synthetic fixture',...kieSizeOptions(size,KIE_SUNBURST_MODEL)!}),
    {model:KIE_SUNBURST_MODEL,input:{prompt:'Synthetic fixture',aspect_ratio:ratio,resolution,background}});
   assert.equal(summarySize(size),`${ratio} · ${resolution}`);count++;
  }
 }
 assert.equal(count,93);
 assert.equal(kieImagePayload({prompt:'Old model'}).model,KIE_MODEL);
 assert.equal(imageRequestOptions('api','gpt-6',{size:'kie-sunburst:1:1:2K'}).size,undefined);
 for(const ratio of ['5:4','4:5','3:1','1:3','9:21','2:1','1:2'])assert.throws(()=>kieImagePayload({model:KIE_SUNBURST_MODEL,prompt:'X',aspect_ratio:ratio}));
 for(const ratio of ['27:16','16:27','9:8','8:9'])assert.throws(()=>kieImagePayload({model:KIE_SUNBURST_MODEL,prompt:'X',aspect_ratio:ratio,resolution:'2K'}));
});
test('same verified costs yield independent Sunburst 8/13/20 credit quotes and pinned model mapping',()=>{
 const policy=buildDevelopmentPolicy(),pricing=developmentFixturePricing(policy);
 for(const [resolution,credits] of [['1K',8],['2K',13],['4K',20]] as const) {
  assert.equal(developmentPrice(policy,{modelId:'gpt-image-2-5-sunburst',resolution}).chargeCredits,credits);
  const input={modelId:'gpt-image-2-5-sunburst',prompt:'fixture',options:{resolution,aspectRatio:'1:1'}};
  const quote=pricing.resolve!(input);assert.equal(quote.mapping.providerModelId,KIE_SUNBURST_MODEL);assert.equal(quote.chargeCredits,credits);
  assert.equal(pricing.resolve!({...input,modelId:'gpt-image-2'}).mapping.providerModelId,KIE_MODEL);
 }
});


test('model is part of submission identity; reusing Image 2 request ID cannot create Sunburst',async()=>{
 const {createKieClient}=await import('../lib/kie/client.ts');
 const rows=new Map<string,import('../lib/kie/taskStore.ts').KieReceipt>();let submits=0;
 const client=createKieClient({apiKey:'fixture-only',store:{read:async id=>rows.get(id)??null,
  reserve:async receipt=>{if(rows.has(receipt.requestId))return false;rows.set(receipt.requestId,structuredClone(receipt));return true;},
  write:async receipt=>{rows.set(receipt.requestId,structuredClone(receipt));}},fetch:async()=>{submits++;return Response.json({code:200,data:{taskId:'fixture-task'}});}});
 await client.submit('same-id',{model:KIE_MODEL,prompt:'Fixture'});
 await assert.rejects(client.submit('same-id',{model:KIE_SUNBURST_MODEL,prompt:'Fixture'}),{code:'KIE_REQUEST_CONFLICT'});
 assert.equal(submits,1);
});
