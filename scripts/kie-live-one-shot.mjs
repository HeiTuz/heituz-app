// Explicit approved operator test. The server loader alone reads the existing key.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { createOneShotTransport } from './kie-one-shot-transport.mjs';
const root=join(dirname(fileURLToPath(import.meta.url)),'..'),profile=join(root,'.kie-live-one-shot');
if(process.env.IMGGEN2_KIE_LIVE_ONE_SHOT!=='1'||process.env.IMGGEN2_CONFIG_DIR!==profile
  ||process.env.NODE_ENV!=='development'||process.env.IMGGEN2_PORT!=='34337')throw Error('Explicit one-shot profile required');
const output=join(root,'output/kie-live-one-shot');await mkdir(output,{recursive:true});
const {startServer}=await import('../server.js');
const {KIE_ONE_SHOT_PROMPT}=await import('../lib/kie/oneShotCheck.js');
const {createDbKieTaskStore}=await import('../lib/kie/dbTaskStore.js');
const state={model:'gpt-image-2-text-to-image',resolution:'1K',aspectRatio:'1:1',maxUsd:0.05,listedUsd:0.03,
  listedCredits:6,priceSource:'https://kie.ai/gpt-image-2',checkedAt:new Date().toISOString(),createAttempts:0,queries:0,taskId:null,providerState:null};
const transport=createOneShotTransport({profile,state,prompt:KIE_ONE_SHOT_PROMPT,persist:receipt});
async function receipt(){await writeFile(join(output,'receipt.json'),JSON.stringify(state,null,2));}
async function local(path,body) {
  const response=await fetch('http://127.0.0.1:34337'+path,{...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  return {status:response.status,data:await response.json()};
}
async function run(ctx) {
  if(!ctx.kieApiKey)throw Error('KIE_NOT_CONFIGURED');
  try { const old=JSON.parse(await readFile(join(profile,'create-attempt.json'),'utf8'));state.requestId=old.requestId;state.reopenedExistingAttempt=true; }
  catch(error){if(error.code!=='ENOENT')throw error;state.requestId=randomUUID();}
  const before=await local('/api/kie/one-shot/balance');if(before.status!==200)throw Error('KIE_BALANCE_UNAVAILABLE');
  state.creditsBefore=before.data.credits;
  if(!state.reopenedExistingAttempt) {
    if(state.creditsBefore<6)throw Error('KIE_INSUFFICIENT_CREDITS_NO_TOPUP');
    state.startedAt=new Date().toISOString();await receipt();
    const submitted=await local('/api/generate',{requestId:state.requestId,idempotencyKey:state.requestId,provider:'kie',model:state.model,
      prompt:KIE_ONE_SHOT_PROMPT,size:'kie:1:1:1K',format:'png',n:1,async:true,mode:'direct',sizeNudge:false});
    state.submissionHttpStatus=submitted.status;if(submitted.status!==202)throw Error('KIE_LOCAL_SUBMISSION_REJECTED');
  }
  for(let i=0;i<200;i++) {
    const status=await local('/api/inflight');state.localJob=(status.data.terminal??[]).find(job=>job.requestId===state.requestId)?.status??'pending';
    const task=await createDbKieTaskStore().read(state.requestId);state.taskId=task?.taskId??state.taskId;state.receiptStatus=task?.status??null;
    await receipt();if(state.localJob!=='pending'||task?.status==='unknown')break;
    await new Promise(resolve=>setTimeout(resolve,2000));
  }
  const history=await local('/api/history'),row=history.data.items?.find(item=>item.requestId===state.requestId);
  if(row) {const path=join(ctx.config.storage.generatedDir,row.filename),bytes=await readFile(path),meta=await sharp(bytes).metadata();
    state.file={path,filename:row.filename,width:meta.width,height:meta.height,format:meta.format,bytes:bytes.length};state.libraryRegistered=true;}
  const after=await local('/api/kie/one-shot/balance');if(after.status===200){state.creditsAfter=after.data.credits;state.observedBalanceDelta=state.creditsBefore-state.creditsAfter;}
  state.finishedAt=new Date().toISOString();await receipt();
  console.log(JSON.stringify({status:state.localJob,taskId:state.taskId,file:state.file,observedBalanceDelta:state.observedBalanceDelta,createAttempts:state.createAttempts}));
}
const server=await startServer({kieFetch:transport});
try {await run(server.ctx);}catch(error){state.error=error?.code??(String(error?.message).startsWith('KIE_')?error.message:'KIE_ONE_SHOT_FAILED');await receipt();console.log(JSON.stringify({status:'stopped',code:state.error,createAttempts:state.createAttempts,taskId:state.taskId}));}
finally {process.kill(process.pid,'SIGTERM');}
