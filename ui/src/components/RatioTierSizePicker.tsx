import { useI18n } from '../i18n';
import { OptionGroup } from './OptionGroup';
import { Select } from './controls';

/**
 * The size controls of a lane that takes a ratio and a tier (`kie:16:9:2K`, `fal:3:2:1K`): one list of ratios and one of tiers.
 * The lane decides which pairs exist and how a pair is written as a size value; this only draws the two lists and reports the pick.
 * A lane with more to choose (KIE's background) draws that beside it.
 */
export interface RatioTierSizePickerProps<R extends string, T extends string> {
  readonly ratios: readonly R[];
  readonly tiers: readonly T[];
  readonly ratio: R;
  readonly tier: T;
  /** Whether the lane offers this pair; a ratio or tier that would make an unsupported pair is shown but cannot be picked. */
  readonly supported: (ratio: R, tier: T) => boolean;
  readonly onPick: (ratio: R, tier: T) => void;
}

export function RatioTierSizePicker<R extends string, T extends string>({ ratios, tiers, ratio, tier, supported, onPick }: RatioTierSizePickerProps<R, T>) {
  const { t } = useI18n();
  return <>
    <div className="option-group">
      <div className="section-title">{t('size.grokAspectTitle')}</div>
      <Select<R> ariaLabel={t('size.grokAspectTitle')} portal
        items={ratios.map(value => ({ value, label: value === 'auto' ? t('size.autoLabel') : value, disabled: !supported(value, tier) }))}
        value={ratio} onChange={value => onPick(value, tier)} />
    </div>
    <OptionGroup<T> title={t('size.grokResolutionTitle')}
      items={tiers.map(value => ({ value, label: value, disabled: !supported(ratio, value) }))}
      value={tier} onChange={value => onPick(ratio, value)} />
  </>;
}
