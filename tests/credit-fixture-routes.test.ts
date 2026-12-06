import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import express from 'express';
import { executionTestProcess } from './_executionTestProcess.ts';
import type { RuntimeContext } from '../lib/runtimeContext.ts';
if (executionTestProcess(import.meta.url)) {
  const root=await mkdtemp(join(tmpdir(),'imggen2-credit-http-'));
  Object.assign(process.env,{HOME:root,IMGGEN2_CONFIG_DIR:root,DOTENV_CONFIG_PATH:join(root,'empty.env'),IMGGEN2_LOG_LEVEL:'silent',
    IMGGEN2_CREDIT_FIXTURE:'1',IMGGEN2_HOST:'127.0.0.1',NODE_ENV:'development'});
  await writeFile(join(root,'empty.env'),'');await writeFile(join(root,'config.json'),'{}');
  const { configureCreditFixtureRoutes }=await import('../routes/creditFixture.ts');
  const { createCreditFixtureRuntime,creditFixtureEnabled }=await import('../lib/credits/fixtureRuntime.ts');
  test.after(()=>rm(root,{recursive:true,force:true}));
  const data={modelId:'fixture-standard',prompt:'fixture',options:{aspectRatio:'1:1',resolution:'1K'}};
  async function fixture(run:(api:ReturnType<typeof client>,advance:()=>void)=>Promise<void>,settings={pricing:true,balance:30}) {
    const db=new Database(':memory:');db.exec('CREATE TABLE _meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
    let now=Date.now();const runtime=createCreditFixtureRuntime(db,{...settings,now:()=>now});
    const app=express();app.use(express.json());
    configureCreditFixtureRoutes(app,{rootDir:root,config:{storage:{configDir:join(root,'.credit-fixture-data')}}} as RuntimeContext,runtime);
    const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
    const address=server.address();const origin=`http://127.0.0.1:${typeof address==='object'&&address?address.port:0}`;
    try{await run(client(origin),()=>{now+=20_000;});}finally{await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();}
  }
  function client(origin:string) {
    return async(path:string,body?:unknown,cookie='')=>{
      const res=await fetch(origin+'/api/credit-fixture/'+path,{headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},
        ...(body!==undefined?{method:'POST',body:JSON.stringify(body)}:{})});
      return {code:res.status,data:await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]??''};
    };
  }
  test('server session owns requests; body identity, other jobs/quotes and missing session reject',()=>fixture(async api=>{
    assert.equal((await api('status')).code,401);
    const a=(await api('session',{})).cookie,b=(await api('session',{})).cookie;
    const q=(await api('quote',{input:data},a)).data;
    assert.equal((await api('quote',{input:data,accountId:'body-owner'},a)).data.error.code,'CREDIT_BODY_IDENTITY_FORBIDDEN');
    assert.equal((await api('jobs',{input:data,quoteId:q.quoteId,idempotencyKey:'key',outcome:'success'},b)).data.error.code,'CREDIT_QUOTE_INVALID');
    const job=(await api('jobs',{input:data,quoteId:q.quoteId,idempotencyKey:'key',outcome:'success'},a)).data;
    assert.equal((await api('jobs/'+job.requestId,undefined,b)).code,404);
    assert.equal((await api('jobs',undefined,b)).data.jobs.length,0);
    assert.equal((await api('jobs',undefined,a)).data.jobs[0].requestId,job.requestId);
    assert.equal((await api('jobs/'+job.requestId+'/image',undefined,b)).code,404);
    assert.ok(!JSON.stringify(q).includes('provider'));assert.ok(!JSON.stringify(job).includes('kie'));
    assert.match((await api('status',undefined,a)).data.wallet.held.toString(),/^7$/);
  }));
  test('expired quote, changed options and insufficient balance never submit or reserve',()=>fixture(async(api,advance)=>{
    const cookie=(await api('session',{})).cookie,q=(await api('quote',{input:data},cookie)).data;
    const post=(input=data)=>api('jobs',{input,quoteId:q.quoteId,idempotencyKey:'key',outcome:'success'},cookie);
    assert.equal((await post({...data,options:{...data.options,resolution:'2K'}})).data.error.code,'CREDIT_QUOTE_INVALID');
    advance();assert.equal((await post()).data.error.code,'CREDIT_QUOTE_EXPIRED');
    const fresh=(await api('quote',{input:data},cookie)).data;
    assert.equal((await api('jobs',{input:data,quoteId:fresh.quoteId,idempotencyKey:'fresh',outcome:'success'},cookie)).data.error.code,'CREDIT_INSUFFICIENT_BALANCE');
    assert.deepEqual((await api('status',undefined,cookie)).data.wallet,{available:3,held:0,spent:0});
  },{pricing:true,balance:3}));
  test('repeated click and status poll settle once; failure releases and unknown keeps hold',()=>fixture(async api=>{
    const cookie=(await api('session',{})).cookie;
    for(const outcome of ['success','failed','unknown']) {
      const q=(await api('quote',{input:data},cookie)).data,body={input:data,quoteId:q.quoteId,idempotencyKey:outcome,outcome};
      const [a,b]=await Promise.all([api('jobs',body,cookie),api('jobs',body,cookie)]);
      assert.equal(a.data.requestId,b.data.requestId);
      let last;for(let i=0;i<5;i++)last=(await api('jobs/'+a.data.requestId,undefined,cookie)).data;
      assert.equal(last.state,outcome);
    }
    assert.deepEqual((await api('status',undefined,cookie)).data.wallet,{available:16,held:7,spent:7});
  }));
  test('missing prices never imply free; production and remote binding cannot activate fixture',()=>fixture(async api=>{
    const cookie=(await api('session',{})).cookie;
    assert.equal((await api('status',undefined,cookie)).data.pricingConfigured,false);
    assert.equal((await api('quote',{input:data},cookie)).data.error.code,'CREDIT_PRICING_UNAVAILABLE');
    assert.deepEqual((await api('status',undefined,cookie)).data.wallet,{available:30,held:0,spent:0});
    for(const env of [{IMGGEN2_CREDIT_FIXTURE:'1',NODE_ENV:'production',IMGGEN2_HOST:'127.0.0.1'},
      {IMGGEN2_CREDIT_FIXTURE:'1',NODE_ENV:'development',IMGGEN2_HOST:'0.0.0.0'}]) assert.throws(()=>creditFixtureEnabled(env),/DEVELOPMENT_ONLY/);
    assert.equal(creditFixtureEnabled({}),false);
    assert.throws(()=>configureCreditFixtureRoutes(express(),{rootDir:root,
      config:{storage:{configDir:join(root,'regular-profile')}}} as RuntimeContext),/PROFILE_REQUIRED/);
  },{pricing:false,balance:30}));
  test('full fixture app blocks the shared generated route even when a file exists',async()=>{
    const {buildApp}=await import('../server.ts'),{config}=await import('../config.ts');
    const dir=join(root,'.credit-fixture-data','generated');await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'other-customer.png'),'private fake result');
    const app=buildApp({rootDir:root,config:{...config,storage:{...config.storage,configDir:join(root,'.credit-fixture-data'),generatedDir:dir}}} as RuntimeContext);
    const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
    const address=server.address();const origin=`http://127.0.0.1:${typeof address==='object'&&address?address.port:0}`;
    try { assert.equal((await fetch(origin+'/generated/other-customer.png')).status,404);
      assert.equal((await fetch(origin+'/api/health')).status,200);
    } finally { app.locals.disposeLocalLanAccess();await new Promise<void>(resolve=>server.close(()=>resolve())); }
  });

}
