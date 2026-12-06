import { join } from 'node:path';
import type { Express } from 'express';
import type { RuntimeContext } from '../runtimeContext.js';
import { runGeneratePipeline } from '../generatePipeline.js';
import { listJobs, listTerminalJobs } from '../inflight.js';
import { listHistoryRows } from '../historyList.js';
import { KIE_MODEL } from './schema.js';
export const KIE_ONE_SHOT_PROMPT='Studio product photograph of one blue ceramic mug on a pure white background, soft neutral lighting, centered, no text or logo.';
export function configureKieOneShotCheck(app: Express, ctx: RuntimeContext) {
  if(process.env.NODE_ENV!=='development'||ctx.config.server.host!=='127.0.0.1'
    ||ctx.config.storage.configDir!==join(ctx.rootDir,'.kie-live-one-shot')||!ctx.kieFetch)throw Error('KIE_ONE_SHOT_ISOLATION_REQUIRED');
  app.get('/api/kie/one-shot/balance',async(_req,res)=>{
    try { const response=await ctx.kieFetch!('https://api.kie.ai/api/v1/chat/credit',{
      headers:{Authorization:`Bearer ${ctx.kieApiKey}`},redirect:'error'});
      const value=await response.json() as {code?:number;data?:number};
      if(!response.ok||value.code!==200||typeof value.data!=='number')throw Error('balance unavailable');
      res.json({credits:value.data});
    }catch{res.status(409).json({code:'KIE_BALANCE_UNAVAILABLE'});}
  });
  app.post('/api/generate',(req,res)=>{
    const b=req.body;
    const allowed=['requestId','idempotencyKey','provider','model','prompt','size','format','n','async','mode','sizeNudge'];
    if(b.provider!=='kie'||b.model!==KIE_MODEL||b.prompt!==KIE_ONE_SHOT_PROMPT||b.size!=='kie:1:1:1K'
      ||b.format!=='png'||b.n!==1||b.async!==true||b.mode!=='direct'||b.sizeNudge!==false
      ||Object.keys(b).some(k=>!allowed.includes(k)))return res.status(409).json({code:'KIE_ONE_SHOT_INPUT_FORBIDDEN'});
    return runGeneratePipeline(req,res,ctx);
  });
  app.get('/api/inflight',(_req,res)=>res.json({jobs:listJobs(),terminal:listTerminalJobs()}));
  app.get('/api/history',async(_req,res)=>res.json({items:await listHistoryRows(ctx.config.storage.generatedDir)}));
}
