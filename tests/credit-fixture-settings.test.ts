import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {creditFixtureSettings} from '../lib/credits/fixtureSettings.js';
import {createCreditFixtureRuntime} from '../lib/credits/fixtureRuntime.js';
const env={IMGGEN2_CREDIT_FIXTURE:'1',NODE_ENV:'development',IMGGEN2_HOST:'127.0.0.1'};
test('test budget is opt-in, isolated and rejects production, remote, malformed settings',()=>{
 assert.deepEqual(creditFixtureSettings('/tmp/root',{}),{configDir:'/tmp/root/.credit-fixture-data',startingBalance:30,profile:'default'});
 const enabled={...env,IMGGEN2_CREDIT_FIXTURE_PROFILE:'test-budget',IMGGEN2_CREDIT_FIXTURE_BALANCE:'1000000'};
 assert.deepEqual(creditFixtureSettings('/tmp/root',enabled),{configDir:'/tmp/root/.credit-fixture-test-data',startingBalance:1000000,profile:'test-budget'});
 for(const change of [{NODE_ENV:'production'},{IMGGEN2_HOST:'0.0.0.0'},{IMGGEN2_CREDIT_FIXTURE:'0'}])assert.throws(()=>creditFixtureSettings('/tmp/root',{...enabled,...change}),/DEVELOPMENT_ONLY/);
 for(const value of ['0','-1','Infinity','1e6','1.5','1000000001'])assert.throws(()=>creditFixtureSettings('/tmp/root',{...env,IMGGEN2_CREDIT_FIXTURE_BALANCE:value}),/BALANCE_INVALID/);
 assert.throws(()=>creditFixtureSettings('/tmp/root',{...env,IMGGEN2_CREDIT_FIXTURE_BALANCE:'1000000'}),/PROFILE_REQUIRED/);
 assert.throws(()=>creditFixtureSettings('/tmp/root',{...env,IMGGEN2_CREDIT_FIXTURE_PROFILE:'../other'}),/PROFILE_REQUIRED/);
});
test('large trial wallet preserves actual mock holds, commits and previous wallets',async()=>{
 const db=new Database(':memory:');db.exec('CREATE TABLE _meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
 try{
  const ordinary=createCreditFixtureRuntime(db),old=ordinary.account(ordinary.newSession())!;
  const configured=createCreditFixtureRuntime(db,{balance:creditFixtureSettings('/tmp/root',{...env,IMGGEN2_CREDIT_FIXTURE_PROFILE:'test-budget',IMGGEN2_CREDIT_FIXTURE_BALANCE:'1000000'}).startingBalance});
  const account=configured.account(configured.newSession())!;
  const input={modelId:'fixture-standard',prompt:'Mock only',options:{aspectRatio:'1:1',resolution:'1K'}};
  const q=configured.service.quote(account,input),job=configured.service.reserve(account,q.quoteId,'unknown',input);configured.setOutcome(job.requestId,'unknown');await configured.service.execute(account,job.requestId);
  assert.deepEqual(configured.store.wallet(account),{available:999993,held:7,spent:0});
  const next=configured.service.quote(account,input),success=configured.service.reserve(account,next.quoteId,'success',input);configured.setOutcome(success.requestId,'success');await configured.service.execute(account,success.requestId);await configured.service.reconcile(account,success.requestId);await configured.service.reconcile(account,success.requestId);
  assert.deepEqual(configured.store.wallet(account),{available:999986,held:7,spent:7});assert.deepEqual(configured.store.wallet(old),{available:30,held:0,spent:0});
 }finally{db.close();}
});
test('route registration requires matching isolated profile and retains production guard',async()=>{
 const {default:express}=await import('express');const {configureCreditFixtureRoutes}=await import('../routes/creditFixture.js');
 const keys=['IMGGEN2_CREDIT_FIXTURE','NODE_ENV','IMGGEN2_HOST','IMGGEN2_CREDIT_FIXTURE_PROFILE','IMGGEN2_CREDIT_FIXTURE_BALANCE'];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));Object.assign(process.env,{...env,IMGGEN2_CREDIT_FIXTURE_PROFILE:'test-budget',IMGGEN2_CREDIT_FIXTURE_BALANCE:'1000000'});
 const db=new Database(':memory:');db.exec('CREATE TABLE _meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
 try{
  const runtime=createCreditFixtureRuntime(db),ctx={rootDir:'/tmp/root',config:{storage:{configDir:'/tmp/root/.credit-fixture-test-data'}}} as import('../lib/runtimeContext.js').RuntimeContext;
  assert.doesNotThrow(()=>configureCreditFixtureRoutes(express(),ctx,runtime));
  assert.throws(()=>configureCreditFixtureRoutes(express(),{...ctx,config:{...ctx.config,storage:{...ctx.config.storage,configDir:'/tmp/root/.credit-fixture-data'}}},runtime),/PROFILE_REQUIRED/);
  process.env.NODE_ENV='production';assert.throws(()=>configureCreditFixtureRoutes(express(),ctx,runtime),/DEVELOPMENT_ONLY/);
 }finally{db.close();for(const key of keys){if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}}
});
