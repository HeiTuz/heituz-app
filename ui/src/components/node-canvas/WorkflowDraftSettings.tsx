import type { ImageNodeData } from '../../store/storeTypes';
import { useI18n } from '../../i18n';
import { imageOptionSupport } from '../../lib/imageOptionSupport';
import { summarySize } from '../../lib/generationSummary';
import { imageQualityLabel } from '../../lib/imageQualityLabel';
export function WorkflowDraftSettings({data}:{data:ImageNodeData}) {
  const {t}=useI18n();
  const draft=data.workflowDraft;if(!draft)return null;
  const values=draft.requestOptions??{};
  const support=imageOptionSupport(data.provider,data.model??'',values.imageToolModel);
  const quality=support.qualities.length===1?support.qualities[0]:values.quality;
  return <div className="workflow-draft-settings" aria-label={t('workflow.draftSettings')}>
    {support.has('size')&&(data.size??values.size)?<span>{summarySize((data.size??values.size)!)}</span>:null}
    {support.has('quality')&&quality?<span> · {imageQualityLabel(t,{provider:data.provider,quality})}</span>:null}
    {support.has('format')?<span> · {values.format}</span>:null}
    <small> · {t('workflow.draftReferences',{n:data.referenceImages?.length??0})}</small>
  </div>;
}
