import {recoverNodeCreditFixture} from '../lib/nodeCreditFixture';
import {completedNodeData,ownsNodeRequest} from '../lib/nodeExecutionSnapshot';
import type {AppState} from './storeTypes';
/** Read-only recovery of the existing credit job, including a lost submission response. */
export async function recoverCreditGraphNodes(get:()=>AppState,set:(patch:Partial<AppState>)=>void){
 const session=get().activeSessionId;
 for(const node of get().graphNodes){
  if(!node.data.pendingExecution?.credit)continue;
  const execution=structuredClone(node.data.pendingExecution),id=execution.request.requestId;
  if(!id||!ownsNodeRequest(node.data,id))continue;
  try{
   const result=await recoverNodeCreditFixture(execution);
   if(get().activeSessionId!==session)continue;
   set({graphNodes:get().graphNodes.map(n=>n.id===node.id&&ownsNodeRequest(n.data,id)?{...n,data:result
    ?completedNodeData(n.data,result,execution):{...n.data,pendingExecution:execution}}:n)});
   get().scheduleGraphSave();await get().flushGraphSave('manual');
  }catch{ /* Keep unknown ownership and its reservation; a GET error is never a refund or resubmission. */ }
 }
}
