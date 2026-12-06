import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const result=await build({entryPoints:['ui/src/lib/customerDisplay.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {customerResult,customerErrorMessage,customerModelLabel}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
test('managed result display omits nested supplier diagnostics without changing the saved record',()=>{
  const original={image:'',url:'/generated/local.png',filename:'local.png',provider:'kie',model:'gpt-image-2-5-sunburst-text-to-image',
    size:'kie-sunburst:1:1:4K',prompt:'Customer instruction',userPrompt:'Original instruction',requestId:'trace_123',
    providerUrl:'https://api.kie.ai/internal',kie:{taskId:'internal-task'},usage:{providerCost:0.08},internal:{endpoint:'https://fal.run'},
    quality:'internal-only',sessionId:'s_123'};
  const snapshot=structuredClone(original),display=customerResult(original),serialized=JSON.stringify(display);
  assert.ok(!/kie|fal|text-to-image|internal-task|providerCost|internal-only/i.test(serialized));
  assert.equal(display.model,'GPT Image 2.5 Sunburst');assert.equal(display.size,'1:1 · 4K');
  assert.equal(display.userPrompt,original.userPrompt);assert.equal(display.requestId,'trace_123');
  assert.deepEqual(original,snapshot);
});
test('supplier errors expose a safe message and validated trace only',()=>{
  const message=customerErrorMessage('KIE failed at https://api.kie.ai: cost=0.08 model=gpt-image-2-text-to-image','trace_123');
  assert.match(message,/trace_123/);assert.ok(!/kie|https|0\.08|text-to-image/i.test(message));
  assert.ok(!customerErrorMessage('fal error','<script>fal.run</script>').includes('<script>'));
  assert.ok(!customerErrorMessage('Unlabelled upstream endpoint https://internal.invalid 500','trace_abc',true).includes('https://'));
});
test('direct user connections preserve their own metadata and model names',()=>{
  const item={image:'',provider:'oauth',model:'gpt-image-2',providerUrl:'https://direct.example'};
  assert.equal(customerResult(item),item);assert.equal(customerModelLabel('gpt-image-2'),'gpt-image-2');
});
