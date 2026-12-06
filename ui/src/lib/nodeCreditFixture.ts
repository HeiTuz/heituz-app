import {kieSizeOptions} from '../../../lib/kie/options';
import type {CreditInput,CreditQuote} from '../../../lib/credits/types';
import {creditFixtureApi,type CreditFixtureApi,type FixtureJob} from './creditFixtureApi';
import type {NodeGenerateRequest,NodeGenerateResponse} from './nodeApi';
import type {NodeRunSnapshot} from './nodeExecutionSnapshot';
export type NodeCreditFixtureConfig={outcome:'success'|'failed'|'unknown'};
export type NodeCreditBinding={fixtureOnly:true;input:CreditInput;quote:CreditQuote;idempotencyKey:string;job:FixtureJob|null;submissionAttempted:boolean};
type Checkpoint=()=>Promise<void>;
async function fixtureSession(api:CreditFixtureApi){
 const health=await(await fetch('/api/health')).json();
 if(health.creditFixture!==true&&health.creditNodeFixture!==true)throw Error('CREDIT_MOCK_ONLY');
 await api.session();const status=await api.status();
 if(status.fixtureOnly!==true)throw Error('CREDIT_MOCK_ONLY');
 return status;
}
function result(execution:NodeRunSnapshot,job:FixtureJob):NodeGenerateResponse{
 if(job.state!=='success'||!job.result)throw Error('CREDIT_RESULT_NOT_READY');
 const request=execution.request;
 return {requestId:request.requestId,nodeId:'credit-'+job.requestId,parentNodeId:null,url:job.result.storageKey,
  image:job.result.storageKey,filename:'credit-'+job.requestId+'.png',provider:request.provider??'api',
  model:request.model,actualPrompt:request.prompt,format:'png',elapsed:0,webSearchCalls:0};
}
function checkJob(execution:NodeRunSnapshot,job:FixtureJob){
 const binding=execution.credit!;
 if(job.quoteId!==binding.quote.quoteId||job.policyVersion!==binding.quote.policyVersion)throw Error('CREDIT_EXECUTION_MISMATCH');
 if(binding.job&&binding.job.requestId!==job.requestId)throw Error('CREDIT_EXECUTION_MISMATCH');
 binding.job=structuredClone(job);
}
/** Fixture only. Shares the existing reservation/settlement API; never calls a real node provider. */
export async function executeNodeCreditFixture(request:NodeGenerateRequest,execution:NodeRunSnapshot,config:NodeCreditFixtureConfig,
 checkpoint:Checkpoint,api:CreditFixtureApi=creditFixtureApi):Promise<NodeGenerateResponse>{
 if(request.provider!=='kie')throw Error('CREDIT_FIXTURE_INPUT_UNSUPPORTED');
 const status=await fixtureSession(api);
 if(request.references?.length||request.parentNodeId||request.externalSrc||request.extraParentNodeIds?.length||request.elementIds?.length
  ||request.quality||request.format)throw Error('CREDIT_FIXTURE_INPUT_UNSUPPORTED');
 const options=kieSizeOptions(request.size??'',request.model);
 if(request.provider!=='kie'||!options)throw Error('CREDIT_FIXTURE_INPUT_UNSUPPORTED');
 const input:CreditInput={modelId:(request.model??'').replace(/-text-to-image$/,''),prompt:request.prompt,
  options:{aspectRatio:options.aspect_ratio,resolution:options.resolution,...(options.background?{background:options.background}:{})}};
 if(!status.models.some(m=>m.id===input.modelId))throw Error('CREDIT_PRICING_UNAVAILABLE');
 const quote=await api.quote(input);
 if(quote.policyVersion!==status.policyVersion||quote.expiresAt<=Date.now())throw Error('CREDIT_QUOTE_INVALID');
 execution.credit={fixtureOnly:true,input,quote,idempotencyKey:request.requestId!,job:null,submissionAttempted:true};
 await checkpoint(); // durable quote/version/key BEFORE reservation; failure means no POST jobs
 if(quote.expiresAt<=Date.now())throw Error('CREDIT_QUOTE_EXPIRED');
 const job=await api.submit(input,quote.quoteId,execution.credit.idempotencyKey,config.outcome);
 checkJob(execution,job);await checkpoint();
 // Bounded mock reads. Unknown or a dropped response is recovered by GET, never a new submit.
 for(let i=0;i<2&&execution.credit.job?.state==='accepted';i++){
  checkJob(execution,await api.job(job.requestId));await checkpoint();
 }
 const latest=execution.credit.job!;
 if(latest.state==='success'&&latest.result)return result(execution,latest);
 throw Error(latest.state==='failed'?'CREDIT_CONFIRMED_FAILURE':'CREDIT_SUBMISSION_UNKNOWN');
}
export async function recoverNodeCreditFixture(execution:NodeRunSnapshot,api:CreditFixtureApi=creditFixtureApi){
 if(!execution.credit)return null;
 await fixtureSession(api);const binding=execution.credit;
 const job=binding.job??(await api.jobs()).jobs.find(j=>j.quoteId===binding.quote.quoteId);
 if(!job)return null;
 checkJob(execution,await api.job(job.requestId));
 const latest=binding.job!;
 return latest.state==='success'&&latest.result?result(execution,latest):null;
}
