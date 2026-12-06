import { useState } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { useI18n } from '../../i18n';
import { Select } from '../controls';
import { customerModelLabel, isManagedProvider } from '../../lib/customerDisplay';
import { DEFAULT_IMAGE_MODEL, GROK_ACCOUNT_MODEL, getImageModelOptionsForProvider, VIDEO_MODEL_OPTIONS } from '../../lib/imageModels';
import { changeNodeModel, modelChangeNotice } from '../../lib/nodeModelChange';
import { confirmModelInputOverflow, cutOverflowInputs } from '../../lib/nodeInputCount';
import type { MigrationChange } from '../../../../shared/capability/migrate';
import { isCoreProviderId } from '../../generated/providers';
import { falNodeLabel } from '../../lib/falModelNodes';

const ACCOUNT_MODELS = [
  { value: DEFAULT_IMAGE_MODEL, provider: 'oauth', fullLabelKey: 'provider.gptCompatTitle' },
  { value: GROK_ACCOUNT_MODEL, provider: 'grok', fullLabelKey: 'settings.imageModel.grokImagine20' },
] as const;

/** The single line under the select: the node it belongs to and the values the pick moved. */
type Notice = { id: string; model: string; text: string };

export function ManagedNodeModel({id,model,provider,video=false,disabled=false}:{id:string;model?:string|null;provider?:string;video?:boolean;disabled?:boolean}) {
  const {t}=useI18n();
  const [notice,setNotice]=useState<Notice|null>(null);
  const inherited=useAppStore(state=>state.provider), selectedProvider=provider===undefined?inherited:isCoreProviderId(provider)?provider:null;
  const inheritedModel=useAppStore(state=>state.imageModel);
  const accountImage=!video&&(selectedProvider==='oauth'||selectedProvider==='grok');
  const catalog=accountImage?ACCOUNT_MODELS:selectedProvider===null?[]:video ? (['grok','grok-api'].includes(selectedProvider)?VIDEO_MODEL_OPTIONS:[]) : getImageModelOptionsForProvider(selectedProvider);
  const items=[{value:'',label:t('workflow.inherit')},...catalog.map(option=>({value:option.value as string,label:isManagedProvider(selectedProvider)?customerModelLabel(option.value):t(option.fullLabelKey)}))];
  if(model&&!items.some(option=>option.value===model))items.push({value:model,label:t('workflow.modelPrevious')});
  // The notice describes one change: another node, another model (also through undo) drops it. It reads in the user's language as it is shown.
  const shown=notice!==null&&notice.id===id&&notice.model===(model??'')?notice.text:null;
  const apply=async(value:string)=>{
    const nextProvider=accountImage?ACCOUNT_MODELS.find(option=>option.value===value)?.provider:undefined;
    // A model that takes fewer image inputs than the node draws asks before it cuts those slots (U7). The select is
    // controlled, so a refusal leaves the value where it was and nothing else changes.
    if(!await confirmModelInputOverflow(id,{model:value||null,...(nextProvider?{provider:nextProvider}:{})}))return;
    const changes:MigrationChange[]=changeNodeModel(id,value,nextProvider);
    // The model is set: the edges that no longer fit its slots go with it, in one update.
    cutOverflowInputs(id);
    const text=changes.length>0?modelChangeNotice(t,changes):'';
    setNotice(text?{id,model:value,text}:null);
  };
  const onChange=(value:string)=>{void apply(value);};
  if (selectedProvider === 'fal' && !video) return <div className="image-node__model" data-testid="fal-fixed-model">
    <span>{falNodeLabel(t, model || inheritedModel)}</span><small>{t('nodeStudio.falDescription')}</small>
  </div>;
  return <label className="image-node__model">{t('workflow.modelLabel')}
    <Select className="nodrag" ariaLabel={t('workflow.modelLabel')} value={model??''} disabled={disabled}
      items={items.map(option=>({...option,disabled:option.value!==''&&!catalog.some(item=>item.value===option.value)}))}
      onChange={onChange}/>
    {shown?<p role="status" className="node-model-change">{shown}</p>:null}
  </label>;
}
