import { readFalSize } from '../../../../lib/fal/size';
import type { ImageNodeData } from '../../store/storeTypes';
import { useAppStore } from '../../store/useAppStore';
import { imageOptionSupport } from '../../lib/imageOptionSupport';
import { updateNodeFalSize } from '../../lib/nodeImageOptions';
import { useI18n } from '../../i18n';

export function NodeFalSizeOptions({ id, data }: { id: string; data: ImageNodeData }) {
  const { t } = useI18n();
  const panelModel = useAppStore(state => state.imageModel);
  const { spec } = imageOptionSupport('fal', data.model || panelModel);
  const fallback = useAppStore(state => state.getResolvedSize());
  const parts = readFalSize(data.size ?? data.workflowDraft?.requestOptions?.size ?? fallback);
  if (!spec?.ratios || !spec.tiers) return null;
  const ratio = parts?.ratio ?? '1:1', tier = parts?.tier ?? '1K';
  const disabled = data.status === 'pending' || data.status === 'reconciling';
  return <div className="node-image-options nodrag">
    <label>{t('size.grokAspectTitle')}<select value={ratio} disabled={disabled} onChange={event => updateNodeFalSize(id, `fal:${event.target.value}:${tier}`)}>
      {!spec.ratios.includes(ratio) ? <option value={ratio} disabled>{ratio}</option> : null}
      {spec.ratios.map(value => <option key={value} value={value}>{value}</option>)}
    </select></label>
    <label>{t('size.grokResolutionTitle')}<select value={tier} disabled={disabled} onChange={event => updateNodeFalSize(id, `fal:${ratio}:${event.target.value}`)}>
      {!spec.tiers.includes(tier) ? <option value={tier} disabled>{tier}</option> : null}
      {spec.tiers.map(value => <option key={value} value={value}>{value}</option>)}
    </select></label>
  </div>;
}
