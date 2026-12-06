import type {ImageNodeData} from '../../store/storeTypes';
import {imageOptionSupport} from '../../lib/imageOptionSupport';
import {customerModelLabel} from '../../lib/customerDisplay';
import {summarySize} from '../../lib/generationSummary';
import {useI18n} from '../../i18n';
import {nodeText} from '../../i18n/uiNode';
import {imageQualityLabel} from '../../lib/imageQualityLabel';
export function NodeResultSettings({data}:{data:ImageNodeData}){
 const {t,locale}=useI18n(),snapshot=data.resultExecution;if(!snapshot)return null;
 const {result,request}=snapshot;
 const support=imageOptionSupport(result.provider??request.provider,result.model??request.model??'',result.imageToolModel??request.imageToolModel);
 return <small className="node-result-settings" data-testid="node-result-settings">
  {t('workflow.resultOptions')}: {customerModelLabel(result.model??request.model)}
  {result.size?` · ${summarySize(result.size)}`:null}
  {support.has('quality')&&result.quality?` · ${imageQualityLabel(t,{provider:result.provider??request.provider,quality:result.quality})}`:null}
  {snapshot.credit?` · ${nodeText(locale,'resultCredits',{n:snapshot.credit.quote.chargeCredits})}`:null}
  {result.format?` · ${result.format.toUpperCase()}`:null}
 </small>;
}
