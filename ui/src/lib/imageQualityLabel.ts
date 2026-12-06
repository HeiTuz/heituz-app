export function imageQualityLabel(t: (key: string) => string, selection: { provider?: string | null; quality: string }): string {
  if (selection.provider === 'grok' && selection.quality === 'high') return t('quality.autoLabel');
  switch (selection.quality) {
    case 'low': return t('quality.lowLabel');
    case 'medium': return t('quality.mediumLabel');
    case 'high': return t('quality.highLabel');
    case 'auto': return t('quality.autoLabel');
    case 'xhigh': return t('quality.xhighLabel');
    case 'max': return t('quality.maxLabel');
    default: return selection.quality;
  }
}
