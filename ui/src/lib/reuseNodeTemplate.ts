import {useAppStore} from '../store/useAppStore';
import {commitGraphSnapshot,normalizeTemplateGraph} from './nodeStudioGraph';
import {saveNodeRefs,loadNodeRefs,clearNodeRefs} from './nodeRefStorage';
import type {NodeTemplateGraphDto} from './api-node-templates';
/** Restore local template inputs to the existing session, without submitting any job. */
export async function reuseNodeTemplate(graph:NodeTemplateGraphDto):Promise<boolean> {
 const s=useAppStore.getState(),sessionId=s.activeSessionId;
 if(!sessionId||s.sessionLoading||s.activeGenerations)throw Error('TEMPLATE_SESSION_BUSY');
 const next=normalizeTemplateGraph(graph);
 await s.flushGraphSave('manual');
 if(useAppStore.getState().activeSessionId!==sessionId||useAppStore.getState().activeGenerations)throw Error('TEMPLATE_SESSION_BUSY');
 const saved:string[]=[];
 try {
  for(const node of next.nodes)if(node.data.referenceImages?.length){
   saveNodeRefs(sessionId,node.id,node.data.referenceImages);saved.push(node.id);
   if(JSON.stringify(loadNodeRefs(sessionId,node.id))!==JSON.stringify(node.data.referenceImages))throw Error('TEMPLATE_REFERENCE_SAVE_FAILED');
  }
  if(!commitGraphSnapshot({...next,reason:'template'})){
   for(const id of saved)clearNodeRefs(sessionId,id);return false;
  }
 }catch(error){for(const id of saved)clearNodeRefs(sessionId,id);throw error;}
 await useAppStore.getState().flushGraphSave('manual');
 return true;
}
