import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {createCreditFixtureRuntime} from '../lib/credits/fixtureRuntime.ts';
import {buildDevelopmentPolicy} from '../lib/credits/developmentPolicy.ts';
import {withJobTrackingUi} from './_jobTrackingUiFixture.ts';
function setup(f,outcome='success'){
 const db=new Database(':memory:');db.exec('CREATE TABLE _meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
 const runtime=createCreditFixtureRuntime(db,{policy:buildDevelopmentPolicy(),balance:100});const account=runtime.account(runtime.newSession());
 let quoteChange=q=>q,lost=false;
 f.route('GET','/api/health',()=>Response.json({creditNodeFixture:true}));f.route('POST','/api/credit-fixture/session',()=>Response.json({fixtureOnly:true}));
 f.route('GET','/api/credit-fixture/status',()=>Response.json({fixtureOnly:true,policyVersion:runtime.policyVersion,models:runtime.models,wallet:runtime.store.wallet(account)}));
 f.route('POST','/api/credit-fixture/quote',r=>Response.json(quoteChange(runtime.service.quote(account,r.body.input))));
 f.route('POST','/api/credit-fixture/jobs',async r=>{const b=r.body,job=runtime.service.reserve(account,b.quoteId,b.idempotencyKey,b.input);runtime.setOutcome(job.requestId,b.outcome);const executed=await runtime.service.execute(account,job.requestId);if(lost)throw Error('Lost response');return Response.json(executed);});
 f.route('GET','/api/credit-fixture/jobs',()=>Response.json({jobs:runtime.store.jobs(account).map(j=>runtime.service.status(account,j.requestId))}));
 async function read(id){await runtime.service.reconcile(account,id);const job=runtime.service.status(account,id);return job.state==='success'?runtime.service.saveResult(account,id,{resultId:id,storageKey:'/api/credit-fixture/jobs/'+id+'/image',contentHash:'synthetic-hash'}):job;}
 const store=f.runtime.useAppStore;
 const data={clientId:'image',serverNodeId:null,parentServerNodeId:null,imageUrl:null,status:'empty',pendingRequestId:null,prompt:'Final mock prompt',provider:'kie',model:'gpt-image-2-5-sunburst-text-to-image',size:'kie-sunburst:1:1:1K',creditFixture:{outcome}};
 store.setState({graphNodes:[{id:'image',type:'imageNode',position:{x:0,y:0},data}],graphEdges:[],activeSessionId:'session',activeSessionGraphVersion:1,sessionLoading:false,provider:'kie',imageModel:data.model,quality:'medium',format:'png',getResolvedSize(){return data.size;},imageToolModel:null,reasoningEffort:'low',webSearchEnabled:false,promptMode:'direct',selectedElementIds:[],storyboardActive:false,referenceLimit:5,multimode:false,videoModelSelected:false,activeGenerations:0,inFlight:[],recordGraphHistory(){},scheduleGraphSave(){},async flushGraphSave(){},startInFlightPolling(){},showToast(){}});
 // Job IDs are random, so bind the read route as soon as the service reserves a job.
 const reserve=runtime.service.reserve;runtime.service.reserve=(...args)=>{const j=reserve(...args);f.route('GET','/api/credit-fixture/jobs/'+j.requestId,async()=>Response.json(await read(j.requestId)));return j;};
 return {db,runtime,account,store,quoteChange(fn){quoteChange=fn;},lose(){lost=true;},posts:()=>f.requests.filter(r=>r.method==='POST'&&r.url.endsWith('/credit-fixture/jobs')),ledger:()=>runtime.store.jobs(account).flatMap(j=>runtime.store.ledger(j.requestId))};
}
async function fixture(run,outcome){await withJobTrackingUi(async f=>{const s=setup(f,outcome);try{await run(s,f);}finally{s.db.close();}});}
test('node double click uses one versioned quote, one reservation and one commit',()=>fixture(async(s,f)=>{
 const {store,runtime,account}=s;await Promise.all([store.getState().runGenerateNodeInPlace('image'),store.getState().runGenerateNodeInPlace('image')]);
 const data=store.getState().graphNodes[0].data,credit=data.resultExecution.credit;
 assert.equal(credit.quote.policyVersion,runtime.policyVersion);assert.equal(credit.job.policyVersion,runtime.policyVersion);assert.equal(credit.job.state,'success');assert.equal(credit.input.prompt,'Final mock prompt');assert.equal(s.posts().length,1);
 assert.deepEqual(s.ledger().map(l=>l.kind),['reserve','commit']);assert.equal(runtime.store.wallet(account).spent,credit.quote.chargeCredits);assert.equal(runtime.store.wallet(account).held,0);assert.ok(!f.requests.some(r=>r.url.endsWith('/api/runs')));
}));
test('confirmed node failure releases once and repeated click only reads original job',()=>fixture(async s=>{
 await s.store.getState().runGenerateNodeInPlace('image');await s.store.getState().runGenerateNodeInPlace('image');assert.equal(s.posts().length,1);assert.deepEqual(s.ledger().map(l=>l.kind),['reserve','release']);assert.deepEqual(s.runtime.store.wallet(s.account),{available:100,held:0,spent:0});
},'failed'));
test('unknown node JSON reopen and repeated click preserve reservation without resubmitting',()=>fixture(async(s,f)=>{
 await s.store.getState().runGenerateNodeInPlace('image');const nodes=JSON.parse(JSON.stringify(s.store.getState().graphNodes));nodes[0].data.pendingRequestId=null;nodes[0].data.prompt='New draft';s.store.setState({graphNodes:nodes});
 await f.runtime.recoverGraphNodesFromHistory(s.store.getState,s.store.setState);await s.store.getState().runGenerateNodeInPlace('image');assert.equal(s.posts().length,1);assert.deepEqual(s.ledger().map(l=>l.kind),['reserve']);assert.equal(s.store.getState().graphNodes[0].data.prompt,'New draft');assert.equal(s.runtime.store.wallet(s.account).spent,0);
},'unknown'));
test('lost submit response finds quote-owned job by GET and binds result without another reservation',()=>fixture(async(s,f)=>{
 s.lose();await s.store.getState().runGenerateNodeInPlace('image');assert.equal(s.store.getState().graphNodes[0].data.pendingExecution.credit.job,null);
 const nodes=JSON.parse(JSON.stringify(s.store.getState().graphNodes));nodes[0].data.prompt='New reopened draft';s.store.setState({graphNodes:nodes});
 await f.runtime.recoverGraphNodesFromHistory(s.store.getState,s.store.setState);await f.runtime.recoverGraphNodesFromHistory(s.store.getState,s.store.setState);
 const data=s.store.getState().graphNodes[0].data;assert.equal(data.prompt,'New reopened draft');assert.equal(data.resultExecution.credit.job.state,'success');assert.equal(s.posts().length,1);assert.deepEqual(s.ledger().map(l=>l.kind),['reserve','commit']);
}));
test('stale quote policy version blocks reservation',()=>fixture(async s=>{
 s.quoteChange(q=>({...q,policyVersion:'stale-version'}));await s.store.getState().runGenerateNodeInPlace('image');assert.equal(s.posts().length,0);assert.equal(s.ledger().length,0);
}));
test('failure to persist quote binding blocks credit job POST',()=>fixture(async s=>{
 let saves=0;s.store.setState({async flushGraphSave(){if(++saves===2)throw Error('Quote save failed');}});await s.store.getState().runGenerateNodeInPlace('image');assert.equal(s.posts().length,0);assert.equal(s.ledger().length,0);
}));
test('expired quote blocks reservation',()=>fixture(async s=>{
 s.quoteChange(q=>({...q,expiresAt:Date.now()-1}));await s.store.getState().runGenerateNodeInPlace('image');assert.equal(s.posts().length,0);assert.equal(s.ledger().length,0);
}));
test('enabled MPW input is rejected before mock credit can reach a real enhancer',()=>fixture(async(s,f)=>{
 const image=s.store.getState().graphNodes[0];s.store.setState({graphNodes:[{id:'text',type:'textNode',position:{x:0,y:0},data:{nodeType:'text-input',prompt:'Raw'}},{id:'mpw',type:'mpwNode',position:{x:0,y:0},data:{nodeType:'mpw',prompt:'Raw',mpwEnabled:true}},image],graphEdges:[{id:'t',source:'text',target:'mpw',sourceHandle:'prompt-out',targetHandle:'prompt-in'},{id:'e',source:'mpw',target:'image',sourceHandle:'prompt-out',targetHandle:'prompt-in'}]});await s.store.getState().runGenerateNodeInPlace('image');assert.equal(f.requests.length,0);assert.equal(s.ledger().length,0);
}));
test('explicit new mock version keeps mock binding and preserves previous result',()=>fixture(async(s,f)=>{
 await s.store.getState().runGenerateNodeInPlace('image');const original=structuredClone(s.store.getState().graphNodes[0].data.resultExecution);
 const id=s.store.getState().addSiblingNode('image');const node=s.store.getState().graphNodes.find(n=>n.id===id);assert.deepEqual(node.data.creditFixture,{outcome:'success'});assert.equal(node.data.resultExecution,undefined);
 await s.store.getState().runGenerateNodeInPlace(id);assert.deepEqual(s.store.getState().graphNodes[0].data.resultExecution,original);assert.equal(s.posts().length,2);assert.ok(!f.requests.some(r=>r.url.endsWith('/api/runs')));
}));

for(const provider of ['oauth','grok'])test(`official ${provider} route ignores stale credit fixture selection`,()=>fixture(async(s,f)=>{
 const image=s.store.getState().graphNodes[0];
 s.store.setState({graphNodes:[{...image,data:{...image.data,provider,model:provider==='oauth'?'gpt-6-luna':'grok-imagine-image',size:'1024x1024'}}]});
 f.route('POST','/api/runs',()=>Response.json({error:{code:'MOCK_STOP'}},{status:400}));
 await s.store.getState().runGenerateNodeInPlace('image');
 assert.equal(s.posts().length,0);assert.equal(s.ledger().length,0);
 assert.ok(f.requests.some(r=>r.method==='POST'&&r.url.endsWith('/api/runs')));
 assert.ok(!f.requests.some(r=>r.url.includes('/api/credit-fixture/')));
}));
