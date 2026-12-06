import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { buildDevelopmentPolicy } from '../lib/credits/developmentPolicy.ts';
import { createCreditFixtureRuntime } from '../lib/credits/fixtureRuntime.ts';
const data={modelId:'gpt-image-2',prompt:'mock policy input',options:{aspectRatio:'1:1',resolution:'1K'}};
test('changed policy cannot reprice an existing quote/reservation; pinned provider and duplicate settlement remain exact',async()=>{
  const db=new Database(':memory:');db.exec('CREATE TABLE _meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  let now=1000;const oldPolicy=buildDevelopmentPolicy(),newPolicy=buildDevelopmentPolicy({usdKrw:2000});
  const old=createCreditFixtureRuntime(db,{policy:oldPolicy,now:()=>now,balance:100});
  const token=old.newSession(),account=old.account(token)!;
  try {
    const oldQuote=old.service.quote(account,data);assert.equal(oldQuote.chargeCredits,8);
    const next=createCreditFixtureRuntime(db,{policy:newPolicy,now:()=>now});
    const fresh=next.service.quote(account,data);assert.equal(fresh.chargeCredits,11);assert.notEqual(fresh.policyVersion,oldQuote.policyVersion);
    const job=next.service.reserve(account,oldQuote.quoteId,'original',data);
    assert.equal(job.policyVersion,oldPolicy.version);assert.equal(job.chargeCredits,8);
    const stored=next.store.job(job.requestId)!;assert.equal(stored.binding.providerId,'kie');assert.equal(stored.binding.providerCost.amountMicros,30000);
    assert.deepEqual(stored.pricingSnapshot,oldPolicy);next.setOutcome(job.requestId,'success');
    await Promise.all([next.service.execute(account,job.requestId),next.service.execute(account,job.requestId)]);
    for(let i=0;i<5;i++)await next.service.reconcile(account,job.requestId);
    assert.deepEqual(next.store.wallet(account),{available:92,held:0,spent:8});
    assert.deepEqual(next.store.ledger(job.requestId).map(e=>[e.kind,e.credits,e.policyVersion]),[['reserve',8,oldPolicy.version],['commit',8,oldPolicy.version]]);
    now=999999;assert.equal(next.service.reserve(account,oldQuote.quoteId,'original',data).requestId,job.requestId);
    assert.throws(()=>next.service.reserve(account,fresh.quoteId,'expired',data),/QUOTE_EXPIRED/);
    const failedQuote=next.service.quote(account,data),failed=next.service.reserve(account,failedQuote.quoteId,'failure',data);next.setOutcome(failed.requestId,'failed');
    await next.service.execute(account,failed.requestId);for(let i=0;i<4;i++)await next.service.reconcile(account,failed.requestId);
    assert.deepEqual(next.store.wallet(account),{available:92,held:0,spent:8});
    assert.deepEqual(next.store.ledger(failed.requestId).map(e=>[e.kind,e.credits,e.policyVersion]),[['reserve',11,newPolicy.version],['release',11,newPolicy.version]]);
    assert.throws(()=>next.service.quote(account,{...data,options:{...data.options,background:'auto'}}),/PRICING_UNAVAILABLE/);
    const unknownQuote=next.service.quote(account,data),unknown=next.service.reserve(account,unknownQuote.quoteId,'unknown',data);next.setOutcome(unknown.requestId,'unknown');
    await next.service.execute(account,unknown.requestId);now+=999999;await old.service.reconcile(account,unknown.requestId);
    assert.equal(old.service.status(account,unknown.requestId).policyVersion,newPolicy.version);assert.equal(old.store.wallet(account)?.held,11);
    assert.equal((db.prepare("SELECT count(*) AS n FROM _meta WHERE key LIKE 'provider.kie.%'").get() as {n:number}).n,3);
  }finally{db.close();}
});
