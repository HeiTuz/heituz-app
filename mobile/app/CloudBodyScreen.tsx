import { useState } from 'react';
import { useDialogVisible } from './AppDialog';
import { BodyText } from './faceParts';
import { BodyPicker } from './BodyPicker';
import { bodyName, type BodyId } from './faceModel';
import { SheetImage } from './FaceResult';
import { useLocale } from './i18n';
import { ThinkingOrb } from './motion';
import { Banner, Button, Screen, SectionTitle } from './shell';
import type { CloudBodySheet, CloudFaceSheet } from './cloudFaceJournal';
import { confirmBodySelection } from './cloudFaceSelection';
import { describeEnrollmentAction, type ActionPresentation } from './cloudFlowFormat';
import { quoteBody } from './localEnrollmentClient';
import { isRemoteCloud } from './localCloud';
import { useAutoQuote } from './useAutoQuote';
import { useCloudFaceJob, type LocalSession } from './useCloudFaceJob';
import { useAndroidBack } from './useAndroidBack';

type Props = { session: LocalSession; styleId: string; face: CloudFaceSheet;
  onBalance: (n: number) => void; onClose: () => void; onSessionExpired?: () => void; onConfirm: (s: CloudBodySheet) => void };

function BodyChoiceSection({ sheet, build, onBuild, ui, onGenerate }: {
  sheet: CloudBodySheet | null;
  build: BodyId | null;
  onBuild: (value: BodyId | null) => void;
  ui: ActionPresentation;
  onGenerate: () => void;
}) {
  const { t } = useLocale();
  const receipt = sheet
    ? sheet.charge === 0
      ? t('quote.sheetReceiptFree')
      : t('quote.sheetReceiptPaid', { used: sheet.charge, after: sheet.after })
    : '';
  return <>
    {sheet && <>
      <SheetImage path={sheet.path} label={t('enroll.bodySheetLabel')} />
      <BodyText>{t('enroll.currentResult', { body: bodyName(t, sheet.build) })}</BodyText>
      <Banner tone="info" message={receipt} />
    </>}
    <SectionTitle>{sheet ? t('enroll.nextBodyTitle') : t('enroll.applyBodyHeading')}</SectionTitle>
    <BodyText secondary>{t('enroll.bodySheetNote')}</BodyText>
    <BodyPicker value={build} onChange={onBuild} />
    {ui.bannerTone && !!ui.bannerMessage && <Banner tone={ui.bannerTone} message={ui.bannerMessage} />}
    <Button label={ui.buttonLabel} kind={sheet ? 'secondary' : 'primary'} disabled={ui.buttonDisabled} onPress={onGenerate} />
  </>;
}

export function CloudBodyScreen(props: Props) {
  const { locale, t } = useLocale();
  const job = useCloudFaceJob(props);
  useAndroidBack(!useDialogVisible(), props.onClose);
  const [build, setBuild] = useState<BodyId | null>(null);
  const pending = job.row.pending;
  const offer = useAutoQuote(`${props.face.id}:${build}`, !pending && build !== null, () => {
    void job.refresh().catch(() => undefined);
    return build ? quoteBody(props.session.token, props.face, build) : Promise.reject(new Error('CLOUD_TEMPLATE_OPTION_INVALID'));
  }, t('enroll.bodyQuoteError'), props.onSessionExpired);
  const candidate = job.row.bodyCandidate;
  const sheet = candidate?.sourceFaceId === props.face.id ? candidate : null;
  const remaining = job.support ? Math.min(job.support.remainingSheets, job.support.remainingAttempts) : null;
  const described = describeEnrollmentAction({
    kind: 'body', isRemote: isRemoteCloud, remaining,
    quote: offer.quote ? { chargeCredits: offer.quote.quote.chargeCredits, before: offer.quote.before } : null,
    quoting: offer.loading, quoteError: offer.error, busy: job.busy || offer.starting,
    actionError: job.error, hasCandidate: Boolean(sheet),
  }, locale);
  const ui = build ? described : { ...described, buttonDisabled: true };
  async function onGenerate() {
    if (!build) return;
    const fresh = await offer.ensureFresh();
    if (!fresh || fresh.quote.chargeCredits > fresh.before) return;
    offer.clear();
    void job.execute({
      kind: 'body', build, sourceFaceId: props.face.id, selection: fresh,
      beauty: props.face.beauty, makeup: props.face.makeup, cutCount: props.face.cutCount, jobId: null,
    });
  }
  return <Screen title={pending ? t('enroll.bodyMakingTitle') : t('enroll.bodyScreenTitle')} onBack={props.onClose}
    footer={!pending && sheet && <Button label={t('enroll.confirmBody')} kind="primary" disabled={job.busy} onPress={() => {
      job.save(confirmBodySelection(job.row, sheet)); props.onConfirm(sheet);
    }} />}>
    {!isRemoteCloud && <Banner tone="info" message={t('account.betaNotice')} />}
    {pending ? <>
      <ThinkingOrb title={t('enroll.bodyPendingTitle')} subtitle={t('enroll.bodyPendingSub')} />
      <BodyText secondary>{t('enroll.keepWaitingNote')}</BodyText>
      <Button label={t('enroll.checkAgain')} disabled={job.busy} onPress={() => void job.execute()} />
    </> : (
      <BodyChoiceSection sheet={sheet} build={build} onBuild={setBuild} ui={ui} onGenerate={() => void onGenerate()} />
    )}
    {!!ui.errorMessage && <Banner tone="error" message={ui.errorMessage} />}
    <Button label={pending ? t('enroll.keepWaiting') : t('common.close')} onPress={props.onClose} />
  </Screen>;
}
