import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createOneShotTransport } from '../scripts/kie-one-shot-transport.mjs';
test('durable one-shot budget blocks second create after uncertain submission/reopen and rejects pricier payloads',async()=>{
  const profile=await mkdtemp(join(tmpdir(),'imggen2-kie-budget-'));let calls=0;
  const state={requestId:'fixture-id',model:'gpt-image-2-text-to-image',createAttempts:0,queries:0};
  const settings={profile,state,prompt:'blue mug',persist:async()=>{},network:async()=>{calls++;throw Error('fixture transport unknown');}};
  const payload={model:state.model,input:{prompt:'blue mug',aspect_ratio:'1:1',resolution:'1K'}};
  const options={method:'POST',body:JSON.stringify(payload)};
  try {
    const transport=createOneShotTransport(settings);
    await assert.rejects(transport('https://api.kie.ai/api/v1/jobs/createTask',{...options,body:JSON.stringify({...payload,input:{...payload.input,resolution:'2K'}})}),/PAYLOAD_FORBIDDEN/);
    assert.equal(calls,0);
    await assert.rejects(transport('https://api.kie.ai/api/v1/jobs/createTask',options),/fixture transport unknown/);
    await assert.rejects(createOneShotTransport(settings)('https://api.kie.ai/api/v1/jobs/createTask',options),{code:'EEXIST'});
    assert.equal(calls,1);assert.equal(state.createAttempts,1);
    await assert.rejects(transport('https://api.kie.ai/api/v1/payments',options),/TRANSPORT_FORBIDDEN/);
    await assert.rejects(transport('https://other.invalid/api/v1/jobs/createTask',options),/TRANSPORT_FORBIDDEN/);
  }finally{await rm(profile,{recursive:true,force:true});}
});
