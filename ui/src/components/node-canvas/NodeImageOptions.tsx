import type {ImageNodeData} from '../../store/storeTypes';
import {useAppStore} from '../../store/useAppStore';
import {grokRatioOf,nodeImageOptionView,updateNodeGrokSize,updateNodeImageOption} from '../../lib/nodeImageOptions';
import {useI18n} from '../../i18n';
import {InfoTip} from '../controls/InfoTip';
import {useShallow} from 'zustand/react/shallow';
import {imageQualityLabel} from '../../lib/imageQualityLabel';
import {NodeFalSizeOptions} from './NodeFalSizeOptions';
import {nodeTakesSeed,updateNodeSeed} from '../../lib/nodeSeed';
/** Format names are the same in every language; the pick list and its order come from the model's spec (support.formats). */
const FORMAT_LABELS={png:'PNG',jpeg:'JPEG',webp:'WebP'} as const;
export function NodeImageOptions({id,data,testIds=true}:{id:string;data:ImageNodeData;testIds?:boolean}){
 const {t}=useI18n(),state=useAppStore(useShallow(s=>({provider:s.provider,imageModel:s.imageModel,
  quality:s.quality,format:s.format,moderation:s.moderation,imageToolModel:s.imageToolModel,
  reasoningEffort:s.reasoningEffort,reasoningEffortChosen:s.reasoningEffortChosen,webSearchEnabled:s.webSearchEnabled,getResolvedSize:s.getResolvedSize})));
 const {support,quality,format,values}=nodeImageOptionView(data,state);
 const provider=data.provider??state.provider;
 const showQuality=support.has('quality')&&support.qualities.length>1&&provider!=='grok',showFormat=support.has('format'),showSeed=nodeTakesSeed(provider,support.spec);
 const falSize=provider==='fal'&&!data.video&&!data.videoContinuity;
 const grokRatios=provider==='grok'&&!data.video&&!data.videoContinuity?support.spec?.ratios??null:null;
 const parsedGrokRatio=grokRatioOf(data.size??state.getResolvedSize());
 const grokRatio=grokRatios?(grokRatios.includes(parsedGrokRatio??'')?parsedGrokRatio!:(grokRatios.includes('1:1')?'1:1':grokRatios[0]!)):'';
 if(!showQuality&&!showFormat&&!showSeed&&!falSize&&!grokRatios)return null;
 const disabled=data.status==='pending'||data.status==='reconciling';
 return <>{showQuality||showFormat||showSeed?<div className="node-image-options nodrag" aria-label={t('workflow.nodeOptions')}>
  {showQuality?<label>{t('quality.title')}<select data-testid={testIds ? "node-quality" : undefined} value={quality} disabled={disabled} onChange={e=>updateNodeImageOption(id,'quality',e.target.value)}>
   {support.qualities.map(value=><option key={value} value={value}>{imageQualityLabel(t,{provider,quality:value})}</option>)}
  </select></label>:null}
  {showFormat?<label>{t('node.formatLabel')}<select data-testid={testIds ? "node-format" : undefined} value={format} disabled={disabled} onChange={e=>updateNodeImageOption(id,'format',e.target.value)}>
   {support.formats.map(value=><option key={value} value={value}>{FORMAT_LABELS[value as keyof typeof FORMAT_LABELS] ?? value}</option>)}
  </select></label>:null}
  {showSeed?<label>{t('node.seedLabel')}<input type="number" min={0} step={1} inputMode="numeric" value={values.seed??''} placeholder={t('node.seedRandom')} title={t('node.seedHint')} disabled={disabled}
   data-testid={testIds ? "node-seed" : undefined} onChange={event=>updateNodeSeed(id,event.target.value===''?undefined:Number(event.target.value))}/></label>:null}
  <InfoTip label={t('workflow.nodeOptions')}>{t('workflow.nodeOptionsSaved')}</InfoTip>
 </div>:null}{falSize?<NodeFalSizeOptions id={id} data={data}/>:null}{grokRatios?<div className="node-image-options nodrag">
  <label>{t('size.grokAspectTitle')}<select data-testid={testIds ? "node-grok-ratio" : undefined} value={grokRatio} disabled={disabled} onChange={e=>updateNodeGrokSize(id,e.target.value)}>
   {grokRatios.map(value=><option key={value} value={value}>{value==='auto'?t('size.autoLabel'):value}</option>)}
  </select></label>
 </div>:null}</>;
}
