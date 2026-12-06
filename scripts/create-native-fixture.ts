// Separate process: provider/process/network traps never affect the Electron launcher.
import assert from 'node:assert/strict';
import express from 'express';
import { readFile, writeFile, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { openRouteHarness, responsesSse } from '../tests/_executionRouteHarness.ts';
let creditMode=false;
let draftMode=false;
let versionMode=false;
let creditNodeMode=false;
let reopenCredit:(()=>void)|undefined;
let creditNodeGeneratedDir='';
let releaseVersion:(()=>void)|undefined;
const versionGate=new Promise<void>(resolve=>{releaseVersion=resolve;});
async function mountCredit(app:express.Express,ctx:import('../lib/runtimeContext.ts').RuntimeContext) {
  const {getDb}=await import('../lib/db.ts');
  const {buildDevelopmentPolicy}=await import('../lib/credits/developmentPolicy.ts');
  const {createCreditFixtureRuntime}=await import('../lib/credits/fixtureRuntime.ts');
  let credit=express();
  Object.assign(process.env,{IMGGEN2_CREDIT_FIXTURE:'1',NODE_ENV:'development',IMGGEN2_HOST:'127.0.0.1'});
  const creditCtx={...ctx,config:{...ctx.config,storage:{...ctx.config.storage,configDir:join(ctx.rootDir,'.credit-fixture-data')}}};
  const {configureCreditFixtureRoutes}=await import('../routes/creditFixture.ts');
  creditNodeGeneratedDir=join(creditCtx.config.storage.configDir,'generated');
  reopenCredit=()=>{credit=express();configureCreditFixtureRoutes(credit,creditCtx,createCreditFixtureRuntime(getDb(),{policy:buildDevelopmentPolicy()}));};
  reopenCredit();
  app.get('/api/health',(_req,res)=>res.json({ok:true,creditFixture:creditMode,creditNodeFixture:creditNodeMode}));
  app.use((req,res,next)=>(creditMode||(creditNodeMode&&req.path.startsWith('/api/credit-fixture/')))?credit(req,res,next):next());
}

const harness = await openRouteHarness();
const png = await sharp({create:{width:64,height:64,channels:3,background:'#ddd'}}).png().toBuffer();
const jpeg=await sharp(png).jpeg().toBuffer();
try {
  await harness.run('classic', {context:{apiKey:'fixture-only-api',kieApiKey:'fixture-only',kiePollDelayMs:0},
    configureApp:async(app,ctx)=>{
      app.get('/fixture-reference.png',(_req,res)=>res.type('image/png').send(png));
      app.get('/fixture-release-version',(_req,res)=>{releaseVersion?.();res.json({released:true});});
      (await import('../routes/models.ts')).registerModelsRoutes(app,ctx,{detectAgyInstalled:async()=>false,listComfyWorkflows:async()=>[]});
      (await import('../routes/events.ts')).registerEventsRoute(app,ctx);
      (await import('../routes/history.ts')).registerHistoryRoutes(app,ctx);
      (await import('../routes/sessions.ts')).registerSessionRoutes(app,ctx);
      (await import('../routes/nodeTemplates.ts')).registerNodeTemplateRoutes(app,ctx);
      (await import('../routes/nodes.ts')).registerNodeRoutes(app,ctx);
      await mountCredit(app,ctx);
      app.use('/generated',express.static(ctx.config.storage.generatedDir));
      app.use(express.static(resolve('ui/dist')));
      app.use((req,res)=>{
        if(req.method!=='GET')return res.status(503).json({error:{code:'FIXTURE_UNSUPPORTED'}});
        const data:Record<string,unknown>={
          '/api/auth/lan/session':{mode:'local',authenticated:true,expiresAt:null},
          '/api/github/star':{prompted:true,state:null},'/api/comfy/workflows':{workflows:[]},
          '/api/billing':{providers:[]},
          '/api/inflight':{jobs:[]},'/api/assets':{items:[]},
          '/api/oauth/status':{status:'auth_required',auth:{loggedIn:false}},
        };
        return res.json(data[req.path]??{ok:true});
      });
    },async upstream(call){
      if(call.url==='https://api.openai.com/v1/responses'){
        await versionGate;
        return responsesSse([{type:'response.output_item.done',item:{type:'image_generation_call',result:jpeg.toString('base64')}},
          {type:'response.completed',response:{usage:{total_tokens:0}}}]);
      }
      if(call.url.endsWith('createTask'))return Response.json({code:200,data:{taskId:'native-create-fake'}});
      if(call.url.includes('recordInfo'))return Response.json({code:200,data:{taskId:'native-create-fake',state:'success',resultJson:JSON.stringify({resultUrls:['https://fixture.invalid/native.png']})}});
      assert.equal(call.url,'https://fixture.invalid/native.png');
      return new Response(png,{headers:{'content-type':'image/png'}});
    }},async f=>{
      process.send?.({origin:f.baseURL});
      for await (const message of messages()) {
        if(message==='draft'){draftMode=true;process.send?.({draft:true});}
        if(message==='credit-node'){creditNodeMode=true;process.send?.({creditNode:true});}
        if(message==='version'){versionMode=true;process.send?.({version:true});}
        if(message==='credit'){creditMode=true;process.send?.({credit:true});}
        if(message==='reopen') {
          creditMode=false;
          await f.waitSettled();
          const {closeDb,getDb}=await import('../lib/db.ts');closeDb();getDb();if(creditNodeMode)reopenCredit?.();
          process.send?.({reopened:true});
        }
        if(message==='stop') {
          if(versionMode)releaseVersion?.();
          await f.waitSettled();
          const output=resolve('output/create-workspace/native-flow');
          if(creditNodeMode){assert.equal(f.calls.length,0);await creditNodeEvidence(output);await writeFile(join(output,'credit-node-transport.json'),JSON.stringify({ok:true,providerCalls:0,realProviderCalls:0},null,2));break;}
          if(versionMode){
            assert.equal(f.calls.length,1);assert.equal(f.calls[0]!.url,'https://api.openai.com/v1/responses');
            const view=JSON.parse(await readFile(join(output,'version.json'),'utf8'));
            const version=view.state.nodes.find((n:{data:{resultExecution?:unknown}})=>n.data.resultExecution).data.resultExecution;
            const filename=version.result.nodeId+'.jpeg';
            const metadata=JSON.parse(await readFile(join(f.generatedDir,filename+'.json'),'utf8'));
            assert.equal(metadata.requestId,version.request.requestId);assert.equal(metadata.model,version.request.model);
            assert.equal(metadata.quality,'high');assert.equal(metadata.format,'jpeg');assert.ok(!metadata.actualPrompt.includes('New editable'));
            const history=await(await import('../lib/historyList.ts')).listHistoryRows(f.generatedDir);assert.equal(history.length,1);
            await writeFile(join(output,'version-storage.json'),JSON.stringify({ok:true,metadata,history,providerSubmissions:1,realProviderCalls:0},null,2));break;
          }
          await writeFile(join(output,'transport.json'),JSON.stringify({calls:f.calls.map(c=>({url:c.url,method:c.method,body:c.body})),events:f.events},null,2));
          if(draftMode){assert.equal(f.calls.length,0);await writeFile(join(output,'draft-transport.json'),JSON.stringify({ok:true,providerCalls:0,realProviderCalls:0},null,2));break;}
          if(!(await access(join(output,'seed.json')).then(()=>true,()=>false)))break;
          const view=JSON.parse(await readFile(join(output,'seed.json'),'utf8'));
          const metadata=JSON.parse(await readFile(join(f.generatedDir,view.filename+'.json'),'utf8'));
          assert.equal(metadata.model,'gpt-image-2-5-sunburst-text-to-image');
          assert.equal(metadata.provider,'kie');
          assert.equal((await sharp(await readFile(join(f.generatedDir,view.filename))).metadata()).width,64);
          const session=(await import('../lib/sessionStore.ts')).getSession(view.sessionId);
          assert.equal(session?.nodes.length,1);assert.equal(session?.nodes[0]?.data.model,metadata.model);
          const history=await(await import('../lib/historyList.ts')).listHistoryRows(f.generatedDir);
          assert.equal(history.length,1);assert.equal(history[0]?.model,metadata.model);
          assert.equal(f.calls.filter(c=>c.method==='POST').length,1);
          await writeFile(join(output,'storage.json'),JSON.stringify({ok:true,metadata,providerSubmissions:1,realProviderCalls:0,databaseReopened:true},null,2));
          break;
        }
      }
    });
}finally{await harness.close();process.disconnect?.();}

async function* messages() {
  const queue:unknown[]=[];let wake:(()=>void)|undefined;
  const listener=(value:unknown)=>{queue.push(value);wake?.();};process.on('message',listener);
  try {while(true){if(!queue.length)await new Promise<void>(resolve=>{wake=resolve;});wake=undefined;yield queue.shift();}}
  finally{process.off('message',listener);}
}

async function creditNodeEvidence(output:string){
 if(!await access(join(output,'credit-node-reopen.json')).then(()=>true,()=>false))return;
 const {getDb}=await import('../lib/db.ts');
 const {createCreditStore}=await import('../lib/credits/store.ts');
 const view=JSON.parse(await readFile(join(output,'credit-node-reopen.json'),'utf8'));
 const ledger=view.state.jobs.flatMap((job:{requestId:string})=>createCreditStore(getDb()).ledger(job.requestId));
 const counts=Object.fromEntries(['reserve','commit','release'].map(kind=>[kind,ledger.filter((row:{kind:string})=>row.kind===kind).length]));
 assert.deepEqual(counts,{reserve:3,commit:1,release:1});
 const success=view.state.jobs.find((job:{state:string})=>job.state==='success');
 const bytes=await readFile(join(creditNodeGeneratedDir,'credit-'+success.requestId+'.png'));
 const {createHash}=await import('node:crypto');assert.equal(createHash('sha256').update(bytes).digest('hex'),success.result.contentHash);
 await writeFile(join(output,'credit-node-ledger.json'),JSON.stringify({ok:true,counts,ledger,storedPngBytes:bytes.length,wallet:view.state.status.wallet,realProviderCalls:0},null,2));
}
