import { useEffect } from 'react';
import { Image, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useLocale } from './i18n';
import { formatCloudError } from './cloudFlowFormat';
import { canStartQuick, QUICK_ANIMATE_CREDITS, quickButtonLabel, type QuickJob } from './quickAnimateLogic';
import { ArtworkReveal, AtelierCanvasEffect, ThinkingOrb } from './motion';
import { QuickVideo } from './QuickVideo';
import { Banner, Button, shellStyles } from './shell';
import { fontSize, space, usePalette } from './theme';
import { StudioCard } from './visuals';

export type QuickControl = {
  job: QuickJob | undefined; available: number; videoUri?: string;
  onOpen: () => void; onStart: () => void; onRetry: () => void;
};

type Props = { uri: string; visible: boolean; frameStyle: StyleProp<ViewStyle>; quick: QuickControl };

function QuickInfoHeader() {
  const palette = usePalette();
  const { t, formatNum } = useLocale();
  return (
    <StudioCard style={styles.infoWrap}>
      <Text style={[styles.eyebrow, { color: palette.textSecondary }]}>{t('quick.badge').toUpperCase()}</Text>
      <Text style={[styles.infoTitle, { color: palette.text }]}>
        {t('quick.title', { credits: formatNum(QUICK_ANIMATE_CREDITS) })}
      </Text>
      <Text style={[styles.spec, { color: palette.textSecondary }]}>{t('quick.spec')}</Text>
      <Text style={[styles.notice, { color: palette.textSecondary }]}>{t('quick.notice')}</Text>
    </StudioCard>
  );
}

/** 열 때 견적만 받고(차감 없음), 버튼을 눌러야 크레딧이 차감된다. */
export function QuickAnimatePanel({ uri, visible, frameStyle, quick }: Props) {
  const { locale, t, formatNum } = useLocale();
  const { onOpen } = quick;
  useEffect(() => { if (visible) onOpen(); }, [visible, onOpen]);
  if (quick.videoUri) return <QuickVideo uri={quick.videoUri} stillUri={uri} frameStyle={frameStyle} />;
  const { job } = quick;
  const retryQuote = job?.phase === 'failed' && !job.keepAttempt;
  const insufficient = job?.phase === 'ready' && quick.available < job.quote.credits;
  const disabled = retryQuote ? false : !canStartQuick(job, quick.available);
  const running = job?.phase === 'running';
  return <>
    <ArtworkReveal>
      <View style={frameStyle}>
        <Image source={{ uri }} resizeMode="contain" style={shellStyles.fill} accessibilityIgnoresInvertColors accessibilityLabel={t('result.editedTitle')} />
        <AtelierCanvasEffect mode="video" active={running} />
      </View>
    </ArtworkReveal>
    <QuickInfoHeader />
    {job?.phase === 'quoting' && <Banner tone="info" message={t('quick.quoting')} />}
    {running && (
      <ThinkingOrb
        compact
        title={t('quick.runningTitle')}
        subtitle={t('quick.runningSub')}
      />
    )}
    {job?.phase === 'failed' && <Banner tone="error" message={formatCloudError(job.error, locale)} />}
    {insufficient && <Banner tone="error" message={t('quick.insufficient', { need: formatNum(QUICK_ANIMATE_CREDITS), have: formatNum(quick.available) })} />}
    <Button label={retryQuote ? t('quick.retryQuote') : quickButtonLabel(job, locale)} kind="primary" icon="sparkles" disabled={disabled}
      onPress={retryQuote ? quick.onRetry : quick.onStart}
      accessibilityHint={t('quick.a11yHint')} />
  </>;
}

const styles = StyleSheet.create({
  infoWrap: { gap: space.xs },
  eyebrow: { fontSize: 11, lineHeight: 15, fontWeight: '600', letterSpacing: 2.0, includeFontPadding: false },
  infoTitle: {
    fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.35),
    fontWeight: '600', letterSpacing: -0.2, includeFontPadding: false,
  },
  spec: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.4), includeFontPadding: false },
  notice: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.4), includeFontPadding: false },
});
