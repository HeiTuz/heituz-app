import type {NodeGenerateRequest,NodeGenerateResponse} from './nodeApi';
import type {GraphNode,GraphEdge,ImageNodeData} from '../store/storeTypes';
import type {MpwPreferences} from './mpwPreferences';
import {promptChain,promptNodeKind} from './workflowPrompt';
import {kieTrackingFields} from './kieTracking';
export type NodeRunSnapshot={
 credit?:import('./nodeCreditFixture').NodeCreditBinding;
 request:Omit<NodeGenerateRequest,'references'>;
 referenceDigests:string[];
 mpw:Array<{enabled:boolean;engine:MpwPreferences['engine'];model:string}>;
};
export type NodeResultInfo={nodeId:string;url:string;requestId?:string|null;provider?:string|null;model?:string|null;
 size?:string|null;width?:number|null;height?:number|null;quality?:string|null;format?:string|null;actualPrompt?:string|null;imageToolModel?:NodeGenerateResponse['imageToolModel'];
 elapsed?:number|null;reasoningEffort?:NodeGenerateResponse['reasoningEffort'];webSearchCalls?:number;kie?:NodeGenerateResponse['kie']};
export type NodeResultSnapshot=NodeRunSnapshot & {result:NodeResultInfo};
export function runMpwSelection(nodes:GraphNode[],edges:GraphEdge[],id:string,prefs:MpwPreferences):NodeRunSnapshot['mpw'] {
 return promptChain(nodes,edges,id).filter(n=>promptNodeKind(n)==='mpw').map(n=>{
  const engine=n.data.mpwEngine??prefs.engine;
  return {enabled:!!n.data.authModelNode||n.data.mpwEnabled!==false,engine,model:n.data.mpwModel?.trim()||prefs.models[engine]};
 });
}
export async function snapshotNodeRequest(request:NodeGenerateRequest,mpw:NodeRunSnapshot['mpw']):Promise<NodeRunSnapshot>{
 const {references,...input}=request;
 const referenceDigests=await Promise.all((references??[]).map(async ref=>{
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ref));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
 }));
 return {request:structuredClone(input),referenceDigests,mpw:structuredClone(mpw)};
}
export function ownsNodeRequest(data:ImageNodeData,id:string):boolean {
 return (data.pendingRequestId??data.recoveryRequestId)===id;
}
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>0;
/** Only the two measured numbers join the node data; nothing is added when the result carries none. */
function realSizeOf(result:NodeResultInfo):{width?:number;height?:number} {
 return positive(result.width)&&positive(result.height)?{width:result.width,height:result.height}:{};
}
/** Outputs bind to their execution; editable inputs are never assigned from a completion. */
export function completedNodeData(data:ImageNodeData,result:NodeResultInfo,snapshot:NodeRunSnapshot):ImageNodeData {
 const input=snapshot.request;
 return {...data,serverNodeId:result.nodeId,imageUrl:result.url,status:'ready',...kieTrackingFields(result.kie),
  // The transport response also contains base64 image bytes. Persist only
  // result metadata; spreading the response exceeds the graph storage limit.
  resultExecution:{...snapshot,result:{nodeId:result.nodeId,url:result.url,requestId:result.requestId,
   imageToolModel:result.imageToolModel,elapsed:result.elapsed,reasoningEffort:result.reasoningEffort,
   webSearchCalls:result.webSearchCalls,kie:result.kie,provider:result.provider??input.provider,model:result.model??input.model,
   size:result.size??input.size,...(realSizeOf(result)),quality:result.quality??input.quality,format:result.format??input.format,
   actualPrompt:result.actualPrompt??input.prompt}},pendingExecution:undefined,
  pendingRequestId:null,recoveryRequestId:null,ledgerHold:null,pendingPhase:null,pendingStartedAt:null,partialImageUrl:null,
  elapsed:result.elapsed??data.elapsed,webSearchCalls:result.webSearchCalls??data.webSearchCalls,error:undefined,errorInfo:null};
}
