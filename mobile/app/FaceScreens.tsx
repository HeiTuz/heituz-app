import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';

import { HeituzCameraPreview } from './androidCamera';
import { CUTS, bodyName, nextCutIndex } from './faceModel';
import { BodyPicker } from './BodyPicker';
import type { BodyId, FaceContext, FacePage, FaceState, Notice } from './faceModel';
import { supportSaveError } from './enrollmentAllowance';
import { accessFromChoice, guideForReasons, localizedManualHint, reopenCapture, warningText } from './captureGuide';
import { pickFrontShot, useCaptureSession } from './captureSession';
import { ResultScreen, RetouchChoice, SheetImage, ShotsFooter } from './FaceResult';
import { QuoteInfo, JobStatus } from './FaceJob';
import { ActionRow, BodyText, Heading, PhotoFrame, SummaryRow, cutGuideKey, beautyLabelKey, cutLabelKey, faceStyles, makeupLabelKey } from './faceParts';
import { CameraAccessChoice, ConsentRow, EnrollInfo } from './FaceEnrollIntroParts';
import { useAppDialog } from './AppDialog';
import { useLocale, type AppLocale } from './i18n';
import { translate } from './i18nCore';
import { Icon, IconButton } from './icons';
import { Banner, Button, EmptyState, Screen, SectionTitle } from './shell';
import { fontSize, radius, space, usePalette } from './theme';
import { usePhotoInput } from './photoInputLifetime';
import { StudioCard } from './visuals';

/**
 * S14~S18 내 얼굴 (최종 설계 4.12절, 얼굴 등록 설계 3.2·4·8.4·10.1절).
 * 시뮬레이터에는 카메라가 없어 촬영 컷은 pickPhoto()로 고른 로컬 시험 사진이다.
 * 로컬 서버 모드에서는 촬영 확인의 견적과 생성 행동을 호출자가 제공한다.
 * 상태·자료는 faceModel.ts, 줄·사진 부품은 faceParts.tsx에 있다.
 */
export type { FacePage };

const SCREENS: Record<FacePage, (props: { ctx: FaceContext }) => ReactElement> = {
  14: EnrollIntro,
  15: CaptureScreen,
  16: ResultScreen,
  17: BodyScreen,
  18: MyFaceScreen,
};

type FaceScreenProps = {
  cloudFooter?: ReactElement;
  page: FacePage;
  active: boolean;
  state: FaceState;
  storageError: string | null;
  supportError: string | null;
  onRetrySupport: () => void;
  dispatch: FaceContext['dispatch'];
  faceQuote: FaceContext['faceQuote'];
  bodyQuote: FaceContext['bodyQuote'];
  job: FaceContext['job'];
  onBrowse: () => void;
  onBuyCredits: () => void;
  styleTitle: string | null;
  styleCover: string | null;
  onBack: () => void;
  onOpen: (page: FacePage) => void;
  pickPhoto: () => Promise<string>;
  onFinish: () => void;
  onBodyDone: (body: BodyId | null) => void;
};

function useSinglePhotoAction(
  live: { current: FaceScreenProps },
  setNotice: (notice: Notice | null) => void,
) {
  const { t, locale } = useLocale();
  const [picking, setPicking] = useState(false);
  const busyRef = useRef(false);
  const canPick = () => live.current.active && (live.current.page === 14 || live.current.page === 15);
  const pickSinglePhoto = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setPicking(true);
    try {
      const ok = await pickFrontShot({ ...live.current, setNotice }, canPick, locale);
      if (ok && canPick() && live.current.page !== 15) live.current.onOpen(15);
    } catch {
      if (canPick()) setNotice({ tone: "error", message: t('enroll.photoCheckError') });
    } finally {
      busyRef.current = false;
      setPicking(false);
    }
  };
  return { picking, pickSinglePhoto };
}

export function FaceScreens(props: FaceScreenProps) {
  const { t } = useLocale();
  usePhotoInput(props.state.shots[0]);
  usePhotoInput(props.state.shots[1]);
  usePhotoInput(props.state.shots[2]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const capture = useCaptureSession({ ...props, setNotice });
  const live = useRef(props);
  live.current = props;
  const { picking, pickSinglePhoto } = useSinglePhotoAction(live, setNotice);
  const context: FaceContext = {
    active: props.active,
    state: props.state, dispatch: props.dispatch, notice, setNotice, picking,
    faceQuote: props.faceQuote, bodyQuote: props.bodyQuote, job: props.job,
    onBrowse: props.onBrowse, onBuyCredits: props.onBuyCredits, styleTitle: props.styleTitle, styleCover: props.styleCover,
    pickSinglePhoto,
    takeCut: async () => {
      if (capture.access === "granted") { capture.manual(); return; }
      await pickSinglePhoto();
    },
    open: (page) => {
      setNotice(null);
      props.onOpen(page);
    },
    back: props.onBack,
    finish: props.onFinish,
    bodyDone: props.onBodyDone,
  };
  const Current = SCREENS[props.page];
  return <CloudCaptureFooter.Provider value={props.cloudFooter}><CapturePanel.Provider value={capture}>
    {props.active && (props.storageError || props.supportError) ? (
      <View style={styles.topAlert}>
        {props.storageError ? <Banner tone="error" message={props.storageError} /> : null}
        {props.supportError ? <>
          <Banner tone="error" message={props.supportError === supportSaveError ? t('enroll.supportSaveFailed') : props.supportError} />
          <Button label={t('common.retry')} onPress={props.onRetrySupport} />
        </> : null}
      </View>
    ) : null}
    <Current ctx={context} />
  </CapturePanel.Provider></CloudCaptureFooter.Provider>;
}

const CloudCaptureFooter = createContext<ReactElement | undefined>(undefined);
const CapturePanel = createContext<ReturnType<typeof useCaptureSession> | null>(null);

function EnrollIntroFooter({ ctx, onStart }: { ctx: FaceContext; onStart: () => void }) {
  const { state } = ctx;
  const { t } = useLocale();
  const hasShots = state.shots.some((shot) => shot !== null);
  const startLabel = nextCutIndex(state) === -1
    ? t('enroll.continuePhoto')
    : hasShots ? t('enroll.continueCapture') : t('enroll.startCamera');
  const hint = t('enroll.consentHint');
  return <>
    <Button
      kind="primary"
      label={startLabel}
      disabled={!state.agreed || ctx.picking}
      accessibilityHint={hint}
      onPress={onStart}
    />
    <Button
      label={t('enroll.chooseOnePhoto')}
      disabled={!state.agreed || ctx.picking}
      accessibilityHint={hint}
      onPress={() => void ctx.pickSinglePhoto()}
    />
    <Button kind="text" label={t('enroll.maybeLater')} disabled={ctx.picking} onPress={ctx.back} />
  </>;
}

function EnrollIntro({ ctx }: { ctx: FaceContext }) {
  const { t } = useLocale();
  const cloud = Boolean(useContext(CloudCaptureFooter));
  const { state, dispatch } = ctx;
  const capture = useContext(CapturePanel);
  const [asking, setAsking] = useState(false);
  const dialog = useAppDialog();
  const hasShots = state.shots.some((shot) => shot !== null);
  const shotsComplete = nextCutIndex(state) === -1;
  const singleCutOnly = hasShots && !state.shots[1] && !state.shots[2];
  const startCapture = () => {
    if (shotsComplete || (capture && reopenCapture(capture.access) === 'open')) { ctx.open(15); return; }
    if (capture?.nativeCamera) { void capture.requestAccess().then(() => ctx.open(15)); return; }
    setAsking(true);
  };
  if (asking && capture?.access === "unknown" && !capture.nativeCamera) {
    return <CameraAccessChoice active={ctx.active} onBack={() => setAsking(false)} onSkip={ctx.back}
      onChoice={(choice) => { capture.setAccess(accessFromChoice(choice)); ctx.open(15); }} />;
  }
  return (
    <Screen title={t('detail.registerFace')} onBack={ctx.back} footer={<EnrollIntroFooter ctx={ctx} onStart={startCapture} />}>
      {hasShots ? (
        <StudioCard style={styles.card}>
          <SectionTitle>{singleCutOnly ? t('enroll.savedPhotoTitle') : t('enroll.savedShotsTitle')}</SectionTitle>
          <BodyText secondary>{shotsComplete ? t('enroll.savedCompleteBody') : t('enroll.savedPartialBody')}</BodyText>
          <IconButton name="trash" label={singleCutOnly ? t('enroll.clearPhotoBtn') : t('enroll.clearShotsBtn')} kind="text" onPress={() => dialog({
            title: singleCutOnly ? t('enroll.clearPhotoTitle') : t('enroll.clearShotsTitle'),
            message: t('enroll.clearShotsMsg'),
            actions: [{ label: t('common.delete'), onPress: () => dispatch({ type: 'clearShots' }) }, { label: t('common.cancel'), kind: 'primary' }],
          })} />
        </StudioCard>
      ) : null}
      <EnrollInfo cloud={cloud} />
      <ConsentRow agreed={state.agreed} onToggle={() => dispatch({ type: 'agree', value: !state.agreed })} />
      {ctx.notice ? <Banner tone={ctx.notice.tone} message={ctx.notice.message} /> : null}
    </Screen>
  );
}

/** S15 촬영과 촬영 확인. 다음 컷이 남아 있으면 촬영, 없으면 확인을 보인다. */
function CaptureScreen({ ctx }: { ctx: FaceContext }) {
  const index = nextCutIndex(ctx.state);
  return index === -1 ? <ConfirmShots ctx={ctx} /> : <ShootCut ctx={ctx} index={index} />;
}

/** 세 컷 진행 표시. 지난 컷은 채우고 현재 컷은 굵은 테두리로 구분한다. */
function CutProgress({ state, index }: { state: FaceState; index: number }) {
  const palette = usePalette();
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.progress}>
      {CUTS.map((cut, position) => {
        const finished = state.shots[position] !== null || state.skipped[position];
        return (
          <View
            key={cut.label}
            style={[
              styles.progressStep,
              {
                borderColor: position === index ? palette.accent : palette.border,
                backgroundColor: finished ? palette.accent : 'transparent',
              },
            ]}
          />
        );
      })}
    </View>
  );
}

function shootGuideText(finishExisting: boolean, fallback: boolean, unknownAccess: boolean, fallbackGuide: string, locale: AppLocale) {
  if (finishExisting) return translate(locale, 'guide.fallbackExisting');
  if (fallback) return translate(locale, 'guide.fallbackPhoto');
  if (unknownAccess) return translate(locale, 'guide.unknownAccess');
  return fallbackGuide;
}

function ShootCutFooter({ ctx, index, access, shotCount, finishExisting, primaryLabel, primaryDisabled, onPrimary }: {
  ctx: FaceContext; index: number; access: string | undefined; shotCount: number; finishExisting: boolean;
  primaryLabel: string; primaryDisabled: boolean; onPrimary: () => void;
}) {
  const { t } = useLocale();
  const existingLabel = shotCount === 1 ? t('enroll.confirmWithOne') : t('enroll.confirmWithCount', { count: shotCount });
  return <>
    <Button kind="primary" label={primaryLabel} disabled={primaryDisabled} onPress={onPrimary} />
    {access === "denied" ? <Button label={t('album.settings')} onPress={() => void Linking.openSettings()} /> : null}
    {!finishExisting && index > 0 && index < CUTS.length - 1 && shotCount > 0 ? (
      <Button kind="text" label={existingLabel} disabled={ctx.picking}
        onPress={() => ctx.dispatch({ type: 'skipRemaining' })} />
    ) : null}
    {!finishExisting && index > 0 ? (
      <IconButton name="caret-right" label={t('enroll.skipAngle')} kind="text"
        onPress={() => ctx.dispatch({ type: 'skipCut', index })} />
    ) : null}
  </>;
}

function shootPrimaryLabel(
  finishExisting: boolean,
  fallback: boolean,
  unknownAccess: boolean,
  nativeCamera: boolean,
  shotCount: number,
  locale: AppLocale,
) {
  if (finishExisting) {
    return shotCount === 1
      ? translate(locale, 'enroll.confirmWithOne')
      : translate(locale, 'enroll.confirmWithCount', { count: shotCount });
  }
  if (fallback) return translate(locale, 'enroll.chooseOnePhoto');
  if (unknownAccess) return translate(locale, 'enroll.enableCamera');
  return translate(locale, nativeCamera ? 'enroll.take' : 'enroll.shutter');
}

function ShootCut({ ctx, index }: { ctx: FaceContext; index: number }) {
  const palette = usePalette();
  const { locale, t } = useLocale();
  const capture = useContext(CapturePanel);
  const [asking, setAsking] = useState(false);
  const fallback = capture?.access === "denied" || capture?.access === "none";
  const unknownAccess = capture?.access === "unknown";
  const shotCount = ctx.state.shots.filter(Boolean).length;
  const finishExisting = fallback && index > 0 && Boolean(ctx.state.shots[0]);
  if (asking && unknownAccess && !capture?.nativeCamera) {
    return <CameraAccessChoice active={ctx.active} onBack={() => setAsking(false)} onSkip={ctx.back}
      onChoice={(choice) => { capture.setAccess(accessFromChoice(choice)); setAsking(false); }} />;
  }
  const primaryLabel = shootPrimaryLabel(finishExisting, fallback, unknownAccess, Boolean(capture?.nativeCamera), shotCount, locale);
  const primaryDisabled = finishExisting ? ctx.picking
    : Boolean(ctx.picking || capture?.capturing || (!fallback && !unknownAccess && !capture?.hasFrame));
  const onPrimary = () => {
    if (finishExisting) ctx.dispatch({ type: 'skipRemaining' });
    else if (unknownAccess) { if (capture?.nativeCamera) void capture.requestAccess(); else setAsking(true); }
    else void ctx.takeCut(index);
  };
  const guide = capture?.access === "granted" ? guideForReasons(capture.reasons, locale) : null;
  const livePreview = Boolean(capture?.nativeCamera && capture.access === "granted");
  return (
    <Screen title={t('enroll.cameraTitle')} onBack={ctx.back} footer={<ShootCutFooter ctx={ctx} index={index} access={capture?.access}
      shotCount={shotCount} finishExisting={finishExisting}
      primaryLabel={primaryLabel} primaryDisabled={primaryDisabled} onPrimary={onPrimary} />}>
      <CutProgress state={ctx.state} index={index} />
      <SectionTitle>{`${t(cutLabelKey(index))} · ${index + 1}/${CUTS.length}`}</SectionTitle>
      <View style={[styles.guide, { borderColor: palette.accent, backgroundColor: palette.surface }]}>
        {livePreview
          ? <HeituzCameraPreview active={ctx.active} cut={index} style={StyleSheet.absoluteFill} />
          : <Icon name="user" color={palette.textSecondary} size={96} />}
      </View>
      <Text accessibilityLiveRegion="polite" style={[styles.guideText, { color: palette.text }]}>
        {shootGuideText(finishExisting, fallback, unknownAccess, guide ?? t(cutGuideKey(index)), locale)}
      </Text>
      <Text style={[styles.privacyNote, { color: palette.textSecondary }]}>{t('enroll.privacyCaption')}</Text>
      {(!fallback || finishExisting) && <Button label={t('enroll.chooseOnePhoto')} disabled={ctx.picking || capture?.capturing} onPress={() => void ctx.pickSinglePhoto()} />}
      {capture?.access === "denied" ? <BodyText>{t('enroll.cameraDenied')}</BodyText> : null}
      {capture?.access === "none" ? <BodyText>{t('enroll.noCamera')}</BodyText> : null}
      {capture?.manualHint ? <BodyText secondary>{localizedManualHint(locale)}</BodyText> : null}
      {capture?.access === "granted" && !capture.nativeCamera && <TrialFrames capture={capture} />}
      {ctx.notice ? <Banner tone={ctx.notice.tone} message={ctx.notice.message} /> : null}
    </Screen>
  );
}

function TrialFrames({ capture }: { capture: ReturnType<typeof useCaptureSession> }) {
  const { t } = useLocale();
  return <View style={styles.options}>
    <Button label={t('dialog.ok')} onPress={() => capture.inject([])} />
    <Button label={t('guide.blur')} onPress={() => capture.inject(["blurred", "too-dark"])} />
    <Button label={t('guide.many')} onPress={() => capture.inject(["face_count"])} />
  </View>;
}

function CutThumb({ ctx, index }: { ctx: FaceContext; index: number }) {
  const path = ctx.state.shots[index];
  const palette = usePalette();
  const { t, locale } = useLocale();
  const cutLabel = t(cutLabelKey(index));
  const note = ctx.state.warnings[index];
  const access = useContext(CapturePanel)?.access;
  const fallback = access === "none" || access === "denied";
  return (
    <View style={styles.thumb}>
      {path ? (
        <PhotoFrame path={path} label={cutLabel} />
      ) : (
        <View style={[faceStyles.frame, styles.skippedFrame, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Icon name="x-circle" color={palette.textSecondary} size={32} />
          <Text style={[faceStyles.caption, { color: palette.textSecondary }]}>{t('enroll.skipped')}</Text>
        </View>
      )}
      <Text style={[faceStyles.caption, { color: palette.text, textAlign: 'center' }]}>{cutLabel}</Text>
      {note ? <Text style={[faceStyles.caption, { color: palette.textSecondary, textAlign: 'center' }]}>{warningText(note, locale)}</Text> : null}
      <IconButton
        name={path ? 'arrow-clockwise' : 'plus'}
        label={path ? t('enroll.retake') : t('enroll.take')}
        kind="text"
        disabled={ctx.picking || (fallback && index > 0)}
        onPress={() => { ctx.setNotice(null); ctx.dispatch({ type: "retake", index }); }}
      />
    </View>
  );
}

function ConfirmShots({ ctx }: { ctx: FaceContext }) {
  const { t } = useLocale();
  const [needsConsent] = useState(() => !ctx.state.agreed);
  const cloudFooter = useContext(CloudCaptureFooter);
  const cutCount = ctx.state.shots.filter(Boolean).length;
  const hasSkipped = ctx.state.skipped.some(Boolean);
  return (
    <Screen
      title={t('enroll.confirmTitle')}
      onBack={ctx.back}
      footer={cloudFooter ?? <><QuoteInfo quote={ctx.faceQuote} kind="face" /><ShotsFooter ctx={ctx} /></>}
    >
      <View style={styles.row}>
        {CUTS.map((cut, index) => (
          <CutThumb key={cut.label} ctx={ctx} index={index} />
        ))}
      </View>
      <Button label={t('enroll.chooseAnother')} disabled={ctx.picking} onPress={() => void ctx.pickSinglePhoto()} />
      {hasSkipped ? (
        <Banner tone="info" message={cutCount === 1 ? t('enroll.singlePhotoNote') : t('enroll.skippedNote')} />
      ) : null}
      <SectionTitle eyebrow={t('enroll.bodyEyebrow')}>{t('enroll.bodyTitle')}</SectionTitle>
      <BodyPicker value={ctx.state.body} onChange={(value) => ctx.dispatch({ type: 'setBody', value })} />
      <BodyText secondary>{t('enroll.unifiedSheetNote')}</BodyText>
      <RetouchChoice state={ctx.state} dispatch={ctx.dispatch} />
      {needsConsent ? <ConsentRow agreed={ctx.state.agreed} onToggle={() => ctx.dispatch({ type: 'agree', value: !ctx.state.agreed })} /> : null}
      {ctx.notice ? <Banner tone={ctx.notice.tone} message={ctx.notice.message} /> : null}
    </Screen>
  );
}

/** S17 체형 선택과 시험 작업 상태. */
function BodyScreen({ ctx }: { ctx: FaceContext }) {
  const { t } = useLocale();
  const [picked, setPicked] = useState<BodyId | null>(ctx.state.body);
  useEffect(() => { setPicked(ctx.state.body); }, [ctx.state.body]);
  const job = ctx.job?.kind === 'body' ? ctx.job : null;
  if (job?.status === 'pending' || job?.status === 'done') return (
    <Screen title={t('enroll.bodyScreenTitle')} onBack={ctx.back} footer={job.status === 'done'
      ? <Button kind="primary" label={t('dialog.ok')} onPress={() => ctx.bodyDone(null)} />
      : <Button label={t('enroll.keepWaiting')} onPress={ctx.onBrowse} />}>
      <JobStatus job={job} title={ctx.styleTitle} cover={ctx.styleCover} />
    </Screen>
  );
  return (
    <Screen
      title={t('enroll.bodyTitle')}
      onBack={ctx.back}
      footer={
        <>
          <QuoteInfo quote={ctx.bodyQuote} kind="body" />
          <Button kind="primary" label={ctx.bodyQuote.enough ? t('quote.makeBody') : t('settings.addCredits')}
            disabled={picked === null && ctx.bodyQuote.enough} onPress={() => {
              if (!ctx.bodyQuote.enough) ctx.onBuyCredits();
              else if (picked) ctx.bodyDone(picked);
            }} />
          <Button label={t('enroll.maybeLater')} onPress={() => ctx.bodyDone(null)} />
        </>
      }
    >
      <Heading>{t('enroll.bodyTitle')}</Heading>
      <BodyText secondary>{t('enroll.bodySheetNote')}</BodyText>
      {job?.status === 'failed' ? <Banner tone="error" message={t('cloud.genericError')} /> : null}
      <BodyPicker value={picked} onChange={setPicked} />
    </Screen>
  );
}

function MyFaceScreen({ ctx }: { ctx: FaceContext }) {
  const { state } = ctx;
  const { t } = useLocale();
  const palette = usePalette();
  const dialog = useAppDialog();
  const sheet = state.confirmed;
  if (!sheet) {
    return (
      <Screen title={t('detail.myFace')} onBack={ctx.back}>
        <EmptyState
          message={t('enroll.introLead')}
          action={<Button label={t('detail.registerFace')} onPress={() => ctx.open(14)} />}
        />
      </Screen>
    );
  }
  const body = state.body ? bodyName(t, state.body) : t('profile.no');
  return (
    <Screen title={t('detail.myFace')} onBack={ctx.back}>
      <View style={[styles.sheetFrame, { backgroundColor: palette.surfaceStrong, borderColor: palette.border }]}>
        <SheetImage path={sheet.path} label={t('enroll.sheetLabel')} />
      </View>
      <SummaryRow icon="sliders-horizontal" label={t('enroll.beautyTitle')} value={t(beautyLabelKey(sheet.beauty))} />
      <SummaryRow icon="sliders-horizontal" label={t('enroll.makeupTitle')} value={t(makeupLabelKey(sheet.makeup))} />
      <SummaryRow icon="user" label={t('editor.body')} value={body} />
      <BodyText secondary>{t('enroll.storageBody')}</BodyText>
      <View style={styles.options}>
        <ActionRow icon="arrow-clockwise" label={t('detail.registerFace')} onPress={() => ctx.open(14)} />
        <ActionRow icon="user" label={t('enroll.bodyTitle')} onPress={() => ctx.open(17)} />
        <ActionRow icon="sliders-horizontal" label={t('quote.regenerate')} onPress={() => ctx.open(state.result ? 16 : state.shots.some(Boolean) ? 15 : 14)} />
        {state.shots.some(Boolean) ? <ActionRow icon="trash" label={t('settings.clearShots')} onPress={() => dialog({
          title: t('enroll.clearShotsTitle'),
          message: t('enroll.clearShotsMsg'),
          actions: [{ label: t('common.delete'), onPress: () => ctx.dispatch({ type: 'clearShots' }) }, { label: t('common.cancel'), kind: 'primary' }],
        })} /> : null}
      </View>
      <IconButton name="trash" label={t('common.delete')} kind="text" onPress={() => dialog({
        title: t('enroll.deleteFaceTitle'),
        message: t('enroll.deleteConfirmMsg'),
        actions: [{ label: t('common.delete'), onPress: () => ctx.dispatch({ type: 'deleteAll' }) }, { label: t('common.cancel'), kind: 'primary' }],
      })} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.sm },
  sheetFrame: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  guide: { alignSelf: 'center', width: 220, height: 220, borderRadius: 110, borderWidth: 1.5, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', padding: space.lg },
  guideText: { fontSize: fontSize.heading, lineHeight: Math.round(fontSize.heading * 1.4), fontWeight: '600', textAlign: 'center', includeFontPadding: false },
  options: { gap: space.md },
  privacyNote: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.45), textAlign: 'center', includeFontPadding: false },
  progress: { flexDirection: 'row', gap: space.sm, justifyContent: 'center' },
  progressStep: { width: 36, height: 4, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  skippedFrame: { alignItems: 'center', justifyContent: 'center', gap: space.xs, borderWidth: StyleSheet.hairlineWidth },
  thumb: { flexGrow: 1, flexBasis: 96, flexShrink: 1, gap: space.xs },
  topAlert: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.sm },
});
