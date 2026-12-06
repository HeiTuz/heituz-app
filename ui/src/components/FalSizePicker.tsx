import { readFalSize, falSizeForModel, isFalSize } from '../../../lib/fal/size';
import { imageOptionSupport } from '../lib/imageOptionSupport';
import { useAppStore } from '../store/useAppStore';
import { RatioTierSizePicker } from './RatioTierSizePicker';

/** The size of a fal request is a ratio and a tier (`fal:<ratio>:<tier>`); every pair is offered, and the pixels are the model's. */
export function FalSizePicker() {
  const size = useAppStore(s => s.getResolvedSize());
  const setSizePreset = useAppStore(s => s.setSizePreset);
  const model = useAppStore(s => s.imageModel);
  const spec = imageOptionSupport('fal', model).spec;
  const current = readFalSize(size) ?? { ratio: '1:1', tier: '1K' };
  return <div className="ratio-tier-size-options">
    <RatioTierSizePicker ratios={spec?.ratios??[]} tiers={spec?.tiers??[]} ratio={current.ratio} tier={current.tier}
      supported={(ratio,tier) => falSizeForModel(model,`fal:${ratio}:${tier}`)!==null} onPick={(ratio, tier) => {
        const value = `fal:${ratio}:${tier}`;
        if (isFalSize(value)) setSizePreset(value);
      }} />
  </div>;
}
