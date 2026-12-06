import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useDialogVisible } from './AppDialog';
import { BodyPicker } from './BodyPicker';
import { FaceScreens } from './FaceScreens';
import { RetouchChoice, SheetImage, ZoomableSheet } from './FaceResult';
import { bodyName, faceReducer, nextCutIndex, type FaceAction, type FacePage, type FaceState } from './faceModel';
import { loadFaceEnrollment, saveFaceEnrollment } from './faceStorage';
import { BodyText, beautyLabelKey, makeupLabelKey } from './faceParts';
import { useLocale } from './i18n';
import { SpringPressable, ThinkingOrb } from './motion';
import { Banner, Button, Screen, SectionTitle } from './shell';
import { radius, space, usePalette } from './theme';
import { StudioCard } from './visuals';
import { faceFolder, type CloudFaceSheet } from './cloudFaceJournal';
import { describeEnrollmentAction, formatCloudError } from './cloudFlowFormat';
import { useAutoQuote } from './useAutoQuote';
import { useCloudFaceJob, type LocalSession } from './useCloudFaceJob';
import { quoteFace } from './localEnrollmentClient';
import { isRemoteCloud } from './localCloud';
import { usePhotoInput } from './photoInputLifetime';
import { confirmFaceSelection } from './cloudFaceSelection';
import { useAndroidBack } from './useAndroidBack';

type Props = {
  session: LocalSession; styleId: string; startFresh?: boolean; initialPage?: FacePage; pickPhoto: () => Promise<string>;
  onClose: () => void; onSessionExpired?: () => void;
  onConfirm: (sheet: CloudFaceSheet, styleId: string) => void; onBalance: (value: number) => void;
};
function useCaptureDraft(owner: string) {
  const folder = faceFolder(owner);
  const [draft, setDraft] = useState(() => loadFaceEnrollment(folder).state);
  const current = useRef(draft);
  function update(action: FaceAction) {
    const next = saveFaceEnrollment(faceReducer(current.current, action), null, folder).state;
    current.current = next; setDraft(next); return true;
  }
  return { draft, update };
}
type Job = ReturnType<typeof useCloudFaceJob>;
type Draft = ReturnType<typeof useCaptureDraft>;
const unavailable = { amount: 0, remaining: 0, enough: false };

function useFaceQuote(job: Job, draft: FaceState, token: string, enabled: boolean, onSessionExpired?: () => void) {
  const { t } = useLocale();
  const shots = draft.shots.filter((s): s is string => !!s);
  const build = draft.body ?? undefined;
  const key = JSON.stringify([shots, draft.beauty, draft.makeup, 'strict', build ?? null]);
  return useAutoQuote(
    key,
    enabled && !job.row.pending && shots.length > 0,
    () => {
      void job.refresh().catch(() => undefined);
      return quoteFace(token, shots, draft, 'strict', build);
    },
    t('enroll.faceQuoteError'),
    onSessionExpired,
  );
}

function GenerationActions({ job, offer, capture, start }: {
  job: Job; offer: ReturnType<typeof useFaceQuote>; capture: Draft; start: () => void;
}) {
  const { locale, t } = useLocale();
  const { support, row } = job;
  const remaining = support ? Math.min(support.remainingSheets, support.remainingAttempts) : null;
  const missingBody = capture.draft.body === null;
  const q = offer.quote;
  const ui = describeEnrollmentAction({
    kind: 'face',
    isRemote: isRemoteCloud,
    remaining,
    quote: q ? { chargeCredits: q.quote.chargeCredits, before: q.before } : null,
    quoting: offer.loading,
    quoteError: offer.error,
    busy: job.busy || offer.starting,
    actionError: job.error,
    hasCandidate: Boolean(row.candidate),
  }, locale);
  async function onGenerate() {
    const shots = capture.draft.shots.filter(Boolean);
    if (shots.length === 0 || !capture.draft.body) return;
    const fresh = await offer.ensureFresh();
    if (!fresh || fresh.quote.chargeCredits > fresh.before) return;
    start();
    offer.clear();
    void job.execute({
      selection: fresh,
      beauty: capture.draft.beauty,
      makeup: capture.draft.makeup,
      fidelity: 'strict',
      build: capture.draft.body,
      cutCount: shots.length,
      jobId: null,
    });
  }
  return <>
    {missingBody && <Banner tone="info" message={t('enroll.bodyRequiredNote')} />}
    {ui.bannerTone && !!ui.bannerMessage && <Banner tone={ui.bannerTone} message={ui.bannerMessage} />}
    {!!ui.errorMessage && <Banner tone="error" message={ui.errorMessage} />}
    <Button kind="primary" label={ui.buttonLabel} disabled={ui.buttonDisabled || !capture.draft.agreed || missingBody} onPress={() => void onGenerate()} />
  </>;
}

function PendingFaceScreen({ job, onClose }: { job: Job; onClose: () => void }) {
  const { locale, t } = useLocale();
  return <Screen title={t('enroll.pendingTitle')} onBack={onClose}>
    <ThinkingOrb title={t('enroll.orbTitle')} subtitle={t('enroll.orbSubtitle')} />
    <BodyText secondary>{t('enroll.keepWaitingNote')}</BodyText>
    {!!job.error && <>
      <Banner tone="error" message={formatCloudError(job.error, locale)} />
      <Button label={t('enroll.checkAgain')} disabled={job.busy} onPress={() => void job.execute()} />
    </>}
    <Button label={t('enroll.keepWaiting')} onPress={onClose} />
  </Screen>;
}

function FaceReviewScreen({ job, capture, sheet, hasShots, footer, onBack, onZoom, onRetake, onConfirm }: {
  job: Job; capture: Draft; sheet: CloudFaceSheet; hasShots: boolean; footer: React.ReactNode;
  onBack: () => void; onZoom: () => void; onRetake: () => void; onConfirm: () => void;
}) {
  const palette = usePalette();
  const { t } = useLocale();
  const sheetLabel = t('enroll.sheetLabel');
  const bodyLabel = sheet.build ? bodyName(t, sheet.build) : undefined;
  const cutLabel = sheet.cutCount === 1 ? t('enroll.onePhoto') : t('enroll.shotCount', { count: sheet.cutCount });
  const summary = [sheetLabel, t(beautyLabelKey(sheet.beauty)), t(makeupLabelKey(sheet.makeup)), bodyLabel, cutLabel].filter(Boolean).join(' · ');
  const receipt = sheet.charge === 0
    ? t('quote.sheetReceiptFree')
    : t('quote.sheetReceiptPaid', { used: sheet.charge, after: sheet.after });
  return <Screen title={t('enroll.reviewTitle')} onBack={onBack}
    footer={<Button label={t('enroll.registerSheet')} kind="primary" disabled={job.busy} onPress={onConfirm} />}>
    <SpringPressable scaleTo={0.985} accessibilityRole="button" accessibilityLabel={t('enroll.zoomTitle')} onPress={onZoom}
      style={[styles.sheetFrame, { borderColor: palette.border, backgroundColor: palette.surfaceStrong }]}>
      <SheetImage path={sheet.path} label={sheetLabel} />
      <View pointerEvents="none" style={[styles.zoomBadge, { backgroundColor: palette.glassOnPhoto }]}>
        <Text style={[styles.zoomBadgeText, { color: palette.glassOnPhotoText }]}>{t('enroll.zoom')}</Text>
      </View>
    </SpringPressable>
    <StudioCard><BodyText>{summary}</BodyText></StudioCard>
    <Banner tone="info" message={receipt} />
    {hasShots ? <>
      <SectionTitle>{t('enroll.nextBodyTitle')}</SectionTitle>
      <BodyPicker value={capture.draft.body} onChange={value => capture.update({ type: 'setBody', value })} />
      <RetouchChoice state={capture.draft} dispatch={capture.update} next />
      {footer}
      <Button label={t('enroll.retakeAll')} onPress={onRetake} />
    </> : (
      <Button kind="primary" label={t('enroll.retakeAll')} onPress={onRetake} />
    )}
  </Screen>;
}

function useFaceBack(
  zoom: boolean,
  pending: boolean,
  page: FacePage,
  returnToReview: boolean,
  hasCandidate: boolean,
  initialPage: FacePage | undefined,
  setZoom: (v: boolean) => void,
  setReturnToReview: (v: boolean) => void,
  setPage: (v: FacePage) => void,
  onClose: () => void,
) {
  return () => {
    if (zoom) { setZoom(false); return; }
    if (pending) { onClose(); return; }
    if (page === 15) {
      if (returnToReview && hasCandidate) { setReturnToReview(false); setPage(16); }
      else if (initialPage === 15) onClose();
      else setPage(14);
      return;
    }
    onClose();
  };
}

export function CloudFaceScreen(props: Props) {
  const { t } = useLocale();
  const job = useCloudFaceJob(props);
  const capture = useCaptureDraft(props.session.accountId);
  usePhotoInput(capture.draft.shots[0]);
  usePhotoInput(capture.draft.shots[1]);
  usePhotoInput(capture.draft.shots[2]);
  const [page, setPage] = useState<FacePage>(() => job.row.pending ? 16 : props.initialPage ?? (!props.startFresh && job.row.candidate ? 16 : 14));
  const [returnToReview, setReturnToReview] = useState(false);
  const [zoom, setZoom] = useState(false);
  const hasShots = capture.draft.shots.some(Boolean);
  const allShotsReady = hasShots && nextCutIndex(capture.draft) === -1;
  const quoteReady = (page === 15 && allShotsReady) || (page === 16 && hasShots && (job.row.candidate ? hasShots : allShotsReady));
  const offer = useFaceQuote(job, capture.draft, props.session.token, quoteReady, props.onSessionExpired);
  const handleBack = useFaceBack(zoom, Boolean(job.row.pending), page, returnToReview, Boolean(job.row.candidate), props.initialPage, setZoom, setReturnToReview, setPage, props.onClose);
  useAndroidBack(!useDialogVisible(), handleBack);
  const targetStyleId = props.styleId || job.row.styleId;
  const openPage = (next: FacePage) => { if (next === 15) setReturnToReview(false); setPage(next); };
  const footer = <GenerationActions job={job} offer={offer} capture={capture} start={() => { setReturnToReview(false); setPage(16); }} />;
  if (job.row.pending) return <PendingFaceScreen job={job} onClose={props.onClose} />;
  if (page !== 16 || !job.row.candidate) return <FaceScreens active page={page === 16 ? 15 : page} state={capture.draft}
    storageError={null} supportError={null} onRetrySupport={() => void job.execute()} faceQuote={unavailable} bodyQuote={unavailable}
    job={null} onBrowse={props.onClose} onBuyCredits={props.onClose} styleTitle={null} styleCover={null}
    dispatch={capture.update} onFinish={props.onClose} onBodyDone={props.onClose} pickPhoto={props.pickPhoto}
    onOpen={openPage} onBack={handleBack} cloudFooter={footer} />;
  const sheet = job.row.candidate;
  if (zoom) return <Screen title={t('enroll.zoomTitle')} dismiss onBack={() => setZoom(false)}>
    <ZoomableSheet path={sheet.path} label={t('enroll.sheetLabel')} />
  </Screen>;
  return <FaceReviewScreen job={job} capture={capture} sheet={sheet} hasShots={hasShots} footer={footer}
    onBack={handleBack} onZoom={() => setZoom(true)} onRetake={() => { offer.clear(); setReturnToReview(true); setPage(15); }}
    onConfirm={() => { job.save(confirmFaceSelection(job.row, sheet)); props.onConfirm(sheet, targetStyleId); }} />;
}

const styles = StyleSheet.create({
  sheetFrame: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.card, overflow: 'hidden' },
  zoomBadge: { position: 'absolute', right: space.sm, bottom: space.sm, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 5 },
  zoomBadgeText: { fontSize: 12, fontWeight: '600', includeFontPadding: false },
});
