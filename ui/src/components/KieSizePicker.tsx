import { KIE_SUNBURST_MODEL,kieModelRatios, KIE_BACKGROUNDS, type KieBackground } from '../../../lib/kie/schema';
import { KIE_RESOLUTIONS, kieCombinationSupported, kieSizeValue, parseKieSize,
  type KieAspectRatio, type KieResolution } from '../../../lib/kie/options';
import { useAppStore } from '../store/useAppStore';
import { useI18n } from '../i18n';
import { OptionGroup } from './OptionGroup';
import { RatioTierSizePicker } from './RatioTierSizePicker';
export function KieSizePicker() {
  const { t } = useI18n();
  const model=useAppStore(s=>s.imageModel);
  const sunburst=model===KIE_SUNBURST_MODEL;
  const size = useAppStore(s => s.getResolvedSize());
  const setSizePreset = useAppStore(s => s.setSizePreset);
  const current = parseKieSize(size) ?? { aspect_ratio: 'auto', resolution: '1K' };
  const select = (ratio: KieAspectRatio, resolution: KieResolution) => {
    if (kieCombinationSupported(ratio, resolution,model)) setSizePreset(kieSizeValue(ratio, resolution,
      resolution === current.resolution ? current.background : undefined,model));
  };
  return <div className="kie-size-options">
    <RatioTierSizePicker<KieAspectRatio, KieResolution> ratios={kieModelRatios(model)} tiers={KIE_RESOLUTIONS}
      ratio={current.aspect_ratio} tier={current.resolution} supported={(ratio, resolution) => kieCombinationSupported(ratio, resolution, model)}
      onPick={select} />
    <p className="option-help">{t(sunburst?'provider.kieSunburstOptionsHint':'provider.kieOptionsHint')}</p>
    {sunburst || current.resolution === '1K' ? <div className="kie-background-options">
      <OptionGroup<KieBackground | 'default'> title={t(sunburst?'provider.kieSunburstBackgroundTitle':'provider.kieBackgroundTitle')}
        items={[{ value: 'default', label: t('provider.kieBackgroundDefault') },
          ...KIE_BACKGROUNDS.map(value => ({ value, label: t(`provider.kieBackground_${value}`) }))]}
        value={current.background ?? 'default'} onChange={value => setSizePreset(kieSizeValue(current.aspect_ratio, current.resolution,
          value === 'default' ? undefined : value,model))} />
      {sunburst&&current.background==='transparent'&&current.resolution!=='1K'?<p className="option-help">{t('provider.kieSunburstTransparentHint')}</p>:null}
    </div> : <p className="kie-background-unavailable option-help">{t('provider.kieBackground1KOnly')}</p>}
  </div>;
}
