import { useEffect, useRef, useState } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

import { BEAUTY_SAMPLE_URIS, beautySampleFor } from './beautySamples';
import { BEAUTIES, CUTS, MAKEUPS } from './faceModel';
import type { BeautyId, FaceAction, FaceContext, FaceState, MakeupId } from './faceModel';
import { canRequestSheet, resultIsCurrent, sameShots, shotsReady } from './faceSheet';
import type { SheetResult } from './faceSheet';
import {
  BodyText, PhotoFrame, SummaryRow, beautyDescKey, beautyLabelKey, cutLabelKey, makeupDescKey, makeupLabelKey,
} from './faceParts';
import { JobStatus, QuoteInfo } from './FaceJob';
import { toImageUri } from './firstFlow';
import { useLocale } from './i18n';
import { SpringPressable } from './motion';
import { Banner, Button, EmptyState, Screen, SectionTitle } from './shell';
import { fontSize, radius, space, touchMin, usePalette, useTightLayout } from './theme';
import { useAndroidBack } from './useAndroidBack';
import { BeforeAfterSwipe, StudioCard, TickRulerPicker } from './visuals';

/**
 * S16 내 얼굴 확인. 보고 있는 결과(state.result)와 다음 생성에 쓸 선택값(state.beauty·makeup)을 따로 보인다.
 * 등록은 보고 있는 결과만 확정한다. 다시 찍기는 촬영 확인으로 돌아갈 뿐 생성하지 않는다.
 */
const SHEET_RATIO = 16 / 9;

function RetouchSamplePreview({ beauty, makeup }: { beauty: BeautyId; makeup: MakeupId }) {
  const palette = usePalette();
  const { t } = useLocale();
  const sample = beautySampleFor(beauty, makeup);
  if (beauty === 'original' && makeup === 'keep') {
    return (
      <View style={[styles.sampleCard, { backgroundColor: palette.surfaceStrong, borderColor: palette.border }]}>
        <Image source={{ uri: sample.uri }} resizeMode="cover" style={StyleSheet.absoluteFill} accessibilityLabel={t(beautyLabelKey(beauty))} accessibilityIgnoresInvertColors />
        <View style={[styles.samplePill, { backgroundColor: palette.glassOnPhoto }]}>
          <Text numberOfLines={1} style={[styles.samplePillText, { color: palette.glassOnPhotoText }]}>{`${t(beautyLabelKey(beauty))} · ${t(makeupLabelKey(makeup))}`}</Text>
        </View>
      </View>
    );
  }
  return (
    <BeforeAfterSwipe
      beforeUri={BEAUTY_SAMPLE_URIS.none}
      afterUri={sample.uri}
      beforeLabel={t(beautyLabelKey('original'))}
      afterLabel={t(beautyLabelKey(beauty))}
    />
  );
}

function MakeupTileStrip({ value, onChange }: { value: MakeupId; onChange: (value: MakeupId) => void }) {
  const palette = usePalette();
  const { t } = useLocale();
  return (
    <View style={styles.makeupRow}>
      {MAKEUPS.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            onPress={() => onChange(option.value)}
            style={[
              styles.makeupTile,
              {
                backgroundColor: selected ? palette.accent : palette.surface,
                borderColor: selected ? palette.accent : palette.border,
              },
            ]}
          >
            <Text numberOfLines={2} style={[styles.makeupTileText, { color: selected ? palette.onAccent : palette.text }]}>
              {t(makeupLabelKey(option.value))}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * 다듬기 고르기. 다듬기 정도(눈금 룰러)와 메이크업(프리셋 타일) 두 축이고, 고른 값마다 설명을 보인다.
 * 보고 있는 결과와 다르면 그 사실을 적는다. 설명은 머리 모양이 사진 그대로라는 점도 알린다.
 */
export function RetouchChoice({ state, dispatch, next }: {
  state: Pick<FaceState, 'beauty' | 'makeup' | 'result'>; dispatch: (action: FaceAction) => unknown; next?: boolean;
}) {
  const { t } = useLocale();
  const beautyOptions = BEAUTIES.map((option) => ({ value: option.value, label: t(beautyLabelKey(option.value)) }));
  const shown = state.result;
  const name = (beauty: BeautyId, makeup: MakeupId) => `${t(beautyLabelKey(beauty))} · ${t(makeupLabelKey(makeup))}`;
  const note = shown && (shown.beauty !== state.beauty || shown.makeup !== state.makeup)
    ? `${name(shown.beauty, shown.makeup)} → ${name(state.beauty, state.makeup)} · ${t('quote.regenerate')}`
    : null;
  return (
    <View style={styles.retouchGroup}>
      <RetouchSamplePreview beauty={state.beauty} makeup={state.makeup} />
      <StudioCard strong style={styles.axisCard}>
        <SectionTitle>{t(next ? 'enroll.nextBeautyTitle' : 'enroll.beautyTitle')}</SectionTitle>
        <TickRulerPicker options={beautyOptions} value={state.beauty} onChange={(value) => dispatch({ type: 'setBeauty', value })} />
        <BodyText secondary>{t(beautyDescKey(state.beauty))}</BodyText>
        <SectionTitle>{t(next ? 'enroll.nextMakeupTitle' : 'enroll.makeupTitle')}</SectionTitle>
        <MakeupTileStrip value={state.makeup} onChange={(value) => dispatch({ type: 'setMakeup', value })} />
        <BodyText secondary>{t(makeupDescKey(state.makeup))}</BodyText>
      </StudioCard>
      {note ? <Banner tone="info" message={note} /> : null}
    </View>
  );
}

export function SheetImage(props: { path: string; height?: number; label: string }) {
  const [ratio, setRatio] = useState(SHEET_RATIO);
  return (
    <Image
      source={{ uri: toImageUri(props.path) }}
      resizeMode="contain"
      accessibilityLabel={props.label}
      accessibilityIgnoresInvertColors
      onLoad={({ nativeEvent: { source } }) => {
        if (source.width > 0 && source.height > 0) setRatio(source.width / source.height);
      }}
      style={props.height ? { height: props.height, aspectRatio: ratio } : { width: '100%', aspectRatio: ratio }}
    />
  );
}

export function ZoomableSheet(props: { path: string; label: string; baseRatio?: number }) {
  const { height } = useWindowDimensions();
  const { t } = useLocale();
  const [magnified, setMagnified] = useState(false);
  const android = Platform.OS === 'android';
  const targetHeight = Math.round(height * (props.baseRatio ?? 0.5) * (android && magnified ? 2 : 1));
  return (
    <View style={styles.zoomBlock}>
      <ScrollView horizontal maximumZoomScale={3} nestedScrollEnabled style={styles.bleed}>
        <Pressable disabled={!android} accessibilityRole="button"
          accessibilityLabel={t('enroll.zoom')}
          onPress={() => setMagnified((current) => !current)}>
          <SheetImage path={props.path} height={targetHeight} label={props.label} />
        </Pressable>
      </ScrollView>
      <BodyText secondary>{t('enroll.zoomTitle')}</BodyText>
    </View>
  );
}

/** 시트를 화면 높이의 절반으로 키우고 옆으로 밀어 각도별로 본다. 만든 촬영 컷을 아래에 함께 둔다. */
function SheetZoom(props: { result: SheetResult; active: boolean; onClose: () => void }) {
  const { t } = useLocale();
  useAndroidBack(props.active, props.onClose);
  return (
    <Screen title={t('enroll.zoom')} dismiss onBack={props.onClose}>
      <ZoomableSheet path={props.result.path} label={t('enroll.zoomTitle')} />
      <SectionTitle>{t('enroll.confirmTitle')}</SectionTitle>
      <View style={styles.cuts}>
        {CUTS.map((cut, index) => {
          const path = props.result.shots[index];
          return path ? <View key={cut.label} style={styles.cut}><PhotoFrame path={path} label={t(cutLabelKey(index))} /></View> : null;
        })}
      </View>
    </Screen>
  );
}

function WaitingOrEmpty({ ctx }: { ctx: FaceContext }) {
  const { state } = ctx;
  const { t } = useLocale();
  if (state.pending) {
    return (
      <Screen title={t('enroll.pendingTitle')} onBack={ctx.back}>
        <BodyText secondary>{`${t(beautyLabelKey(state.pending.beauty))} · ${t(makeupLabelKey(state.pending.makeup))}`}</BodyText>
        {ctx.job?.kind === 'face' ? <JobStatus job={ctx.job} title={ctx.styleTitle} cover={ctx.styleCover} /> : null}
        <Button label={t('enroll.keepWaiting')} onPress={ctx.onBrowse} />
      </Screen>
    );
  }
  if (state.sheetFailed) {
    return (
      <Screen title={t('quote.makeFace')} onBack={ctx.back} footer={
        <>
          <QuoteInfo quote={ctx.faceQuote} kind="face" />
          <Button kind="primary" label={ctx.faceQuote.enough ? t('common.retry') : t('settings.addCredits')}
            disabled={!canRequestSheet(state) && ctx.faceQuote.enough}
            onPress={() => ctx.faceQuote.enough ? ctx.dispatch({ type: 'requestSheet' }) : ctx.onBuyCredits()} />
          <Button label={t('enroll.retakeAll')} onPress={() => ctx.open(15)} />
        </>
      }>
        <Banner tone="error" message={t('cloud.genericError')} />
      </Screen>
    );
  }
  return (
    <Screen title={t('quote.makeFace')} onBack={ctx.back}>
      <EmptyState message={t('enroll.photoRuleBody')} action={<Button kind="primary" label={t('enroll.startCamera')} onPress={() => ctx.open(15)} />} />
    </Screen>
  );
}

function RetryActions({ ctx }: { ctx: FaceContext }) {
  const { state } = ctx;
  const { t } = useLocale();
  const { width } = useWindowDimensions();
  const stacked = width < 400;
  const busy = state.pending !== null;
  const retryLabel = busy ? t('quote.preparing') : ctx.faceQuote.enough ? t('quote.regenerate') : t('settings.addCredits');
  return (
    <>
      {!busy && <QuoteInfo quote={ctx.faceQuote} kind="face" />}
      <View style={stacked ? styles.choicesStacked : styles.choices}>
        <View style={!stacked && styles.choice}><Button label={t('enroll.retakeAll')} disabled={busy} onPress={() => ctx.open(15)} /></View>
        <View style={!stacked && styles.choice}>
          <Button label={retryLabel} disabled={busy || (!canRequestSheet(state) && ctx.faceQuote.enough)}
            onPress={() => ctx.faceQuote.enough ? ctx.dispatch({ type: 'requestSheet' }) : ctx.onBuyCredits()} />
        </View>
      </View>
    </>
  );
}

export function ResultScreen({ ctx }: { ctx: FaceContext }) {
  const { state } = ctx;
  const { t } = useLocale();
  const palette = usePalette();
  const tight = useTightLayout();
  const [zoomed, setZoomed] = useState(false);
  const result = state.result;
  const seen = useRef(state.confirmations);
  const finish = useRef(ctx.finish);
  finish.current = ctx.finish;
  useEffect(() => {
    if (state.confirmations === seen.current) return;
    seen.current = state.confirmations;
    finish.current();
  }, [state.confirmations]);
  if (!result) return <WaitingOrEmpty ctx={ctx} />;
  if (zoomed) return <SheetZoom result={result} active={ctx.active} onClose={() => setZoomed(false)} />;
  const cutCount = result.shots.filter(Boolean).length;
  const cutText = cutCount === 1 ? t('enroll.onePhoto') : t('enroll.shotCount', { count: cutCount });
  const pendingNote = state.pending ? t('enroll.orbTitle') : !shotsReady(state) || !sameShots(result.shots, state.shots) ? t('quote.regenerate') : null;
  return (
    <Screen title={t('enroll.reviewTitle')} onBack={ctx.back} footer={<>
      <Button kind="primary" label={t('enroll.registerSheet')} disabled={state.pending !== null} onPress={() => ctx.dispatch({ type: 'confirmSheet', sheet: result })} />
      {!tight && <RetryActions ctx={ctx} />}
    </>}>
      <SpringPressable scaleTo={0.985} accessibilityRole="button" accessibilityLabel={t('enroll.zoomTitle')} onPress={() => setZoomed(true)}
        style={[styles.sheet, { backgroundColor: palette.surfaceStrong, borderColor: palette.border }]}>
        <SheetImage path={result.path} label={t('enroll.sheetLabel')} />
        <View pointerEvents="none" style={[styles.zoomBadge, { backgroundColor: palette.glassOnPhoto }]}>
          <Text style={[styles.zoomBadgeText, { color: palette.glassOnPhotoText }]}>{t('enroll.zoom')}</Text>
        </View>
      </SpringPressable>
      <SummaryRow icon="user" label={t('enroll.sheetLabel')} value={`${t(beautyLabelKey(result.beauty))} · ${t(makeupLabelKey(result.makeup))} · ${cutText}`} />
      {state.sheetFailed ? <Banner tone="error" message={t('cloud.genericError')} /> : null}
      <RetouchChoice state={state} dispatch={ctx.dispatch} next />
      {ctx.job?.kind === 'face' && ctx.job.status === 'pending' ? <><JobStatus job={ctx.job} title={ctx.styleTitle} cover={ctx.styleCover} /><Button label={t('enroll.keepWaiting')} onPress={ctx.onBrowse} /></> : null}
      {pendingNote ? <BodyText secondary>{pendingNote}</BodyText> : null}
      {tight && <RetryActions ctx={ctx} />}
    </Screen>
  );
}

/** S15 촬영 확인의 주 행동. 결과가 이미 있으면 바뀐 것이 있을 때만 다시 생성을 권한다. */
export function ShotsFooter({ ctx }: { ctx: FaceContext }) {
  const { state } = ctx;
  const { t } = useLocale();
  const make = () => {
    if (!ctx.faceQuote.enough) { ctx.onBuyCredits(); return; }
    if (ctx.dispatch({ type: 'requestSheet' })) ctx.open(16);
  };
  if (!state.result) return <Button kind="primary" label={ctx.faceQuote.enough ? t('quote.makeFace') : t('settings.addCredits')} onPress={make} />;
  const current = resultIsCurrent(state);
  return (
    <>
      {current ? null : (
        <Button kind="primary" label={ctx.faceQuote.enough ? t('quote.regenerate') : t('settings.addCredits')}
          disabled={!canRequestSheet(state) && ctx.faceQuote.enough} onPress={make} />
      )}
      <Button kind={current ? 'primary' : 'secondary'} label={t('enroll.reviewFaceBtn')} onPress={() => ctx.open(16)} />
    </>
  );
}

const styles = StyleSheet.create({
  axisCard: { gap: space.sm },
  bleed: { marginHorizontal: -space.lg },
  choice: { flex: 1 },
  choices: { flexDirection: 'row', gap: space.sm },
  choicesStacked: { gap: space.sm },
  cut: { flex: 1 },
  cuts: { flexDirection: 'row', gap: space.sm },
  makeupRow: { flexDirection: 'row', gap: space.xs },
  makeupTile: {
    flex: 1, minHeight: touchMin, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.xs, paddingVertical: space.xs,
  },
  makeupTileText: { fontSize: fontSize.caption, lineHeight: 18, fontWeight: '600', textAlign: 'center', includeFontPadding: false },
  retouchGroup: { gap: space.md },
  sampleCard: {
    width: 216,
    height: 264,
    alignSelf: 'center',
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    padding: space.sm,
    justifyContent: 'flex-end',
  },
  samplePill: { alignSelf: 'flex-start', borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 5 },
  samplePillText: { fontSize: 12, fontWeight: '600', includeFontPadding: false },
  sheet: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  zoomBadge: { position: 'absolute', right: space.sm, bottom: space.sm, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 5 },
  zoomBadgeText: { fontSize: 12, fontWeight: '600', includeFontPadding: false },
  zoomBlock: { gap: space.sm },
});
