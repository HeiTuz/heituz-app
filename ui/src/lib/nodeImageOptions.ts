import {captureImageOptions,imageOptionSupport,type ImageSettings} from './imageOptionSupport';
import {useAppStore} from '../store/useAppStore';
import type {AppState,ImageNodeData} from '../store/storeTypes';
import type {Quality,Format} from '../types';
import { falSizeForModel } from '../../../lib/fal/size';
import { GROK_NODE_TIER } from './imageModels';
export type NodeImageSettings = ImageSettings & Pick<AppState,'provider'|'imageModel'>;
export function grokRatioOf(size: unknown): string | null {
 if (typeof size !== 'string' || !size.startsWith('grok:')) return null;
 const parts = size.split(':');
 return parts.length >= 3 ? parts.slice(1, -1).join(':') : null;
}
export function updateNodeGrokSize(id: string, ratio: string): boolean {
 const state = useAppStore.getState(), node = state.graphNodes.find(entry => entry.id === id);
 if (!node || node.data.status === 'pending' || node.data.status === 'reconciling') return false;
 if ((node.data.provider || state.provider) !== 'grok') return false;
 const spec = imageOptionSupport('grok', node.data.model || state.imageModel).spec;
 if (!spec?.ratios?.includes(ratio)) return false;
 const size = `grok:${ratio}:${GROK_NODE_TIER}`;
 state.recordGraphHistory('node-size');
 useAppStore.setState({ graphNodes: state.graphNodes.map(entry => entry.id === id ? { ...entry, data: {
  ...entry.data, size, ...(entry.data.workflowDraft ? { workflowDraft: { ...entry.data.workflowDraft,
   requestOptions: { ...entry.data.workflowDraft.requestOptions, size } } } : {}),
 } } : entry) });
 useAppStore.getState().scheduleGraphSave();
 return true;
}
export function updateNodeFalSize(id: string, size: string): boolean {
 const state = useAppStore.getState(), node = state.graphNodes.find(entry => entry.id === id);
 if (!node || node.data.status === 'pending' || node.data.status === 'reconciling') return false;
 if ((node.data.provider || state.provider) !== 'fal' || !falSizeForModel(node.data.model || state.imageModel, size)) return false;
 state.recordGraphHistory('node-size');
 useAppStore.setState({ graphNodes: state.graphNodes.map(entry => entry.id === id ? { ...entry, data: {
  ...entry.data, size, ...(entry.data.workflowDraft ? { workflowDraft: { ...entry.data.workflowDraft,
   requestOptions: { ...entry.data.workflowDraft.requestOptions, size } } } : {}),
 } } : entry) });
 useAppStore.getState().scheduleGraphSave();
 return true;
}
export function nodeImageOptionView(data:ImageNodeData,s:NodeImageSettings){
 const provider=data.provider||s.provider,model=data.model||s.imageModel;
 const values=data.workflowDraft?.requestOptions??captureImageOptions(s);
 const support=imageOptionSupport(provider,data.video||data.videoContinuity?'':model,values.imageToolModel);
 return {support,values,quality:support.qualities.length===1?support.qualities[0]:support.qualities.includes(values.quality??'')?values.quality:'medium',
  format:support.formats.includes(values.format??'')?values.format:'png'};
}
/** Explicit node edit only. Restoring/rendering old workflows never mutates their inputs. */
export function updateNodeImageOption(id:string,key:'quality'|'format',value:string):boolean {
 const s=useAppStore.getState(),node=s.graphNodes.find(n=>n.id===id);
 if(!node||node.data.status==='pending'||node.data.status==='reconciling')return false;
 const {support,values}=nodeImageOptionView(node.data,s);
 if(!support.has(key)||(key==='quality'?!support.qualities.includes(value):!support.formats.includes(value)))return false;
 const requestOptions={...values,size:node.data.size??values.size};
 if(key==='quality')requestOptions.quality=value as Quality;else requestOptions.format=value as Format;
 const draft=node.data.workflowDraft??{version:1 as const,presetIds:[],insertedPrompts:[],promptMode:s.promptMode,requestOptions};
 s.recordGraphHistory('node-image-options');
 useAppStore.setState({graphNodes:s.graphNodes.map(n=>n.id===id?{...n,data:{...n.data,workflowDraft:{...draft,requestOptions}}}:n)});
 useAppStore.getState().scheduleGraphSave();return true;
}
