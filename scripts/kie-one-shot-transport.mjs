import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
export function createOneShotTransport({profile,state,prompt,persist,network=globalThis.fetch}) {
  return async function transport(url,options={}) {
  const target=new URL(String(url)),method=options.method??'GET';
  if(target.origin!=='https://api.kie.ai')throw Error('KIE_ONE_SHOT_TRANSPORT_FORBIDDEN');
  if(method==='POST'&&target.pathname==='/api/v1/jobs/createTask') {
    const payload=JSON.parse(String(options.body));
    if(payload.model!==state.model||payload.input.prompt!==prompt||payload.input.resolution!=='1K'||payload.input.aspect_ratio!=='1:1'||Object.keys(payload).some(k=>!['model','input'].includes(k))||Object.keys(payload.input).some(k=>!['prompt','resolution','aspect_ratio'].includes(k)))throw Error('KIE_ONE_SHOT_PAYLOAD_FORBIDDEN');
    await writeFile(join(profile,'create-attempt.json'),JSON.stringify({requestId:state.requestId,at:new Date().toISOString()}),{flag:'wx',mode:0o600});
    state.createAttempts++;await persist();
  }else if(method!=='GET'||!['/api/v1/jobs/recordInfo','/api/v1/chat/credit'].includes(target.pathname))throw Error('KIE_ONE_SHOT_TRANSPORT_FORBIDDEN');
  const response=await network(url,{...options,signal:options.signal??AbortSignal.timeout(30_000)});
  if(target.pathname==='/api/v1/jobs/recordInfo') {
    state.queries++;const value=await response.clone().json();const data=value.data??{};
    state.taskId=data.taskId??state.taskId;state.providerState=data.state??null;
    for(const field of ['creditsConsumed','costTime','completeTime','createTime'])if(typeof data[field]==='number')state[field]=data[field];
    await persist();
  }return response;
}
}
