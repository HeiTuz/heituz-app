import test from 'node:test';
import assert from 'node:assert/strict';
import { createCreditFixtureStore } from '../ui/src/store/creditFixtureStore.ts';
import type { CreditFixtureApi,FixtureJob } from '../ui/src/lib/creditFixtureApi.ts';
const input={modelId:'fixture-standard',prompt:'kept input',options:{aspectRatio:'1:1',resolution:'1K'}};
const q=(quoteId:string)=>({quoteId,policyVersion:'TEST',inputDigest:'fixture',chargeCredits:7,expiresAt:Date.now()+10_000});
function apiFixture() {
  let submits=0;
  const api:CreditFixtureApi={session:async()=>({fixtureOnly:true}),status:async()=>({fixtureOnly:true,pricingConfigured:true,wallet:{available:30,held:0,spent:0},models:[]}),
    quote:async()=>q('quote'),submit:async(_input,quoteId)=>{submits++;return {requestId:'job',quoteId,state:'accepted',chargeCredits:7,result:null};},
    jobs:async()=>({jobs:[]}),
    job:async()=>({requestId:'job',quoteId:'quote',state:'success',chargeCredits:7,result:null})};
  return {api,submits:()=>submits};
}
test('late quote never replaces latest model/option quote',async()=>{
  const f=apiFixture();let complete:(value:ReturnType<typeof q>)=>void=()=>{};
  f.api.quote=async data=>data.modelId===input.modelId?await new Promise(resolve=>{complete=resolve;}):q('latest');
  const store=createCreditFixtureStore(f.api),first=store.getState().requestQuote(input);
  await store.getState().requestQuote({...input,modelId:'fixture-premium'});complete(q('stale'));await first;
  assert.equal(store.getState().quote?.quoteId,'latest');
});
test('expired/changed input and repeated click are blocked before submit; input survives errors',async()=>{
  const f=apiFixture(),store=createCreditFixtureStore(f.api);await store.getState().requestQuote(input);
  await store.getState().execute({...input,prompt:'changed'});assert.equal(f.submits(),0);assert.equal(store.getState().error,'CREDIT_QUOTE_INVALID');
  store.setState({quote:{...q('expired'),expiresAt:1}});await store.getState().execute(input);assert.equal(f.submits(),0);
  await store.getState().requestQuote(input);await Promise.all([store.getState().execute(input),store.getState().execute(input)]);
  assert.equal(f.submits(),1);assert.equal(input.prompt,'kept input');await store.getState().execute(input);assert.equal(f.submits(),1);
});
test('missing price/insufficient balance/other-owner errors preserve local input and cannot show zero-credit success',async()=>{
  for(const code of ['CREDIT_PRICING_UNAVAILABLE','CREDIT_INSUFFICIENT_BALANCE','CREDIT_JOB_NOT_FOUND']) {
    const f=apiFixture(),store=createCreditFixtureStore(f.api);
    if(code==='CREDIT_PRICING_UNAVAILABLE')f.api.quote=async()=>{throw Error(code);};
    else f.api.submit=async()=>{throw Error(code);};
    await store.getState().requestQuote(input);await store.getState().execute(input);
    assert.equal(store.getState().job,null);assert.equal(store.getState().busy,false);
    assert.ok(store.getState().error);assert.equal(input.prompt,'kept input');
  }
});
test('transport failure keeps original idempotency key for explicit retry; no automatic submit',async()=>{
  const f=apiFixture(),store=createCreditFixtureStore(f.api),keys:string[]=[];
  f.api.submit=async(_input,_quote,key)=>{keys.push(key);throw Error('fixture disconnect');};
  await store.getState().requestQuote(input);await store.getState().execute(input);
  assert.equal(keys.length,1);await store.getState().execute(input);assert.deepEqual(keys,[keys[0],keys[0]]);
  store.setState({job:{requestId:'other-owner',quoteId:'q',state:'unknown',chargeCredits:7,result:null} as FixtureJob});
  f.api.job=async()=>{throw Error('CREDIT_JOB_NOT_FOUND');};await store.getState().refresh();
  assert.equal(store.getState().error,'CREDIT_JOB_NOT_FOUND');assert.equal(keys.length,2);
});
test('overlapping initialization creates only one server fixture session',async()=>{
  const f=apiFixture();let sessions=0;
  f.api.session=async()=>{sessions++;await Promise.resolve();return {fixtureOnly:true};};
  const store=createCreditFixtureStore(f.api);
  await Promise.all([store.getState().initialize(),store.getState().initialize()]);
  assert.equal(sessions,1);assert.equal(store.getState().ready,true);assert.equal(store.getState().initializing,false);
});

test('new UI session restores own pending/unknown/completed jobs and wallet without submit',async()=>{
  const f=apiFixture();
  const completed={requestId:'completed',quoteId:'q1',state:'success',chargeCredits:7,result:{storageKey:'/saved',resultId:'completed',contentHash:'hash'}};
  const unknown={requestId:'unknown',quoteId:'q2',state:'unknown',chargeCredits:7,result:null};
  const pending={requestId:'pending',quoteId:'q3',state:'accepted',chargeCredits:7,result:null};
  f.api.jobs=async()=>({jobs:[pending,unknown,completed]});
  f.api.status=async()=>({fixtureOnly:true,pricingConfigured:true,wallet:{available:9,held:14,spent:7},models:[]});
  f.api.job=async id=>id==='pending'?{...pending,state:'success',result:{...completed.result,resultId:id}}:unknown;
  const store=createCreditFixtureStore(f.api);await store.getState().initialize();
  assert.equal(store.getState().job?.state,'success');assert.equal(store.getState().jobs.length,3);
  store.getState().select('unknown');await store.getState().refresh();assert.equal(store.getState().job?.state,'unknown');
  store.getState().select('completed');assert.equal(store.getState().job?.result?.storageKey,'/saved');
  assert.deepEqual(store.getState().wallet,{available:9,held:14,spent:7});assert.equal(f.submits(),0);
});
