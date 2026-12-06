import { useEffect, useState } from 'react';
import { Image, StyleSheet, Text } from 'react-native';
import type { FaceContext } from './faceModel';
import { BodyText, Heading } from './faceParts';
import { useLocale } from './i18n';
import { ThinkingOrb } from './motion';
import { toImageUri } from './firstFlow';
import { fontSize, radius, usePalette } from './theme';
import { StudioCard } from './visuals';

export function QuoteInfo({ quote }: { quote: FaceContext['faceQuote']; kind: 'face' | 'body' }) {
  const palette = usePalette();
  const { t, formatNum } = useLocale();
  const text = quote.remaining > 0
    ? t('quote.freeRemaining', { count: quote.remaining })
    : `${t('quote.freeExhausted')} · ${t('account.creditsValue', { count: formatNum(quote.amount) })}`;
  return (
    <StudioCard strong>
      <Text style={[styles.quoteText, { color: palette.text }]}>{text}</Text>
    </StudioCard>
  );
}

export function JobStatus({ job, title, cover }: { job: NonNullable<FaceContext['job']>; title: string | null; cover: string | null }) {
  const palette = usePalette();
  const { t } = useLocale();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (job.status !== 'pending') return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [job.id, job.status]);
  const seconds = Math.max(0, Math.floor((now - job.startedAt) / 1000));
  const heading = job.status === 'pending'
    ? t('enroll.orbTitle')
    : job.status === 'done'
      ? t('notice.newResult')
      : t('cloud.genericError');
  return <>
    {cover ? (
      <Image
        source={{ uri: toImageUri(cover) }}
        resizeMode="cover"
        style={[styles.cover, { borderColor: palette.border }]}
      />
    ) : null}
    {job.status === 'pending' ? <ThinkingOrb compact title={t('motion.preparing')} /> : null}
    <Heading>{heading}</Heading>
    {title ? <BodyText secondary>{title}</BodyText> : null}
    {job.status === 'pending' ? <BodyText secondary>{t('quote.makingElapsed', { sec: seconds })}</BodyText> : null}
  </>;
}

const styles = StyleSheet.create({
  cover: { width: '100%', height: 160, borderRadius: radius.card, borderWidth: 1 },
  quoteText: { fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.4), fontWeight: '500', textAlign: 'center', includeFontPadding: false },
});
