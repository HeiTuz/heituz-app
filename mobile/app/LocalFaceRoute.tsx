import { useState } from 'react';
import { useDialogVisible } from './AppDialog';
import { CloudFaceScreen } from './CloudFaceScreen';
import { CloudBodyScreen } from './CloudBodyScreen';
import { CloudRegistrationManager } from './CloudRegistrationManager';
import type { Workspace } from './PreviewApp';
import { readJournal, type CloudFaceSheet } from './cloudFaceJournal';
import { useLocale } from './i18n';
import { isRemoteCloud } from './localCloud';
import { Button, Screen } from './shell';
import { BodyText } from './faceParts';
import { useAndroidBack } from './useAndroidBack';

export function LocalFaceRoute({ app }: { app: Workspace }) {
  const { t } = useLocale();
  const { cloud, cloudFace: entry } = app;
  const session = cloud.session;
  const dialogVisible = useDialogVisible();
  const [freshFace, setFreshFace] = useState(false);
  const close = () => { setFreshFace(false); entry.reload(); entry.setOpen(null); };
  const expireSession = () => { setFreshFace(false); entry.clear(); cloud.expireSession(); };
  useAndroidBack(Boolean(session && entry.open !== null && entry.kind === 'restore' && !dialogVisible), close);
  if (!session || entry.open === null) return null;
  const confirm = (sheet: CloudFaceSheet, id: string) => {
    setFreshFace(false);
    entry.confirm(sheet);
    const style = app.feed.cards.find(card => card.id === id);
    if (style) {
      const sameStyle = app.trial.style?.id === style.id;
      app.trial.setStyle(style);
      if (!sameStyle) app.trial.setRatio(style.ratio);
      app.dispatch({ type: 'openStyleHome' });
    }
  };
  if (entry.kind === 'restore') return <Screen title={t('enroll.restoreTitle')} onBack={close}>
    <BodyText>{t('enroll.restoreBody')}</BodyText>
    <Button kind="primary" label={t('enroll.reviewFaceBtn')} onPress={() => entry.setKind('face')} />
    <Button kind="text" label={t('enroll.backToStyle')} onPress={close} />
  </Screen>;
  if (entry.kind === 'manage') return <CloudRegistrationManager session={session} onClose={close}
    onSessionExpired={expireSession}
    onRegisterFace={() => { setFreshFace(true); entry.setKind('face'); }}
    onLogout={isRemoteCloud ? async () => { setFreshFace(false); await cloud.logout(); entry.clear(); } : undefined}
    onDeleted={account => { setFreshFace(false); entry.clear(); if (account) cloud.forget(); }} />;
  const pending = readJournal(session.accountId).pending;
  if ((pending ? pending.kind === 'body' : entry.kind === 'body') && entry.confirmed) return <CloudBodyScreen key={session.accountId} session={session}
    styleId={entry.open} face={entry.confirmed} onBalance={cloud.setBalance} onClose={close}
    onSessionExpired={expireSession}
    onConfirm={sheet => confirm(sheet, entry.open ?? '')} />;
  return <CloudFaceScreen key={`${session.accountId}:${freshFace ? 'fresh' : 'default'}`} session={session}
    styleId={entry.open} startFresh={freshFace} pickPhoto={app.props.pickPhoto}
    onBalance={cloud.setBalance} onClose={close} onSessionExpired={expireSession} onConfirm={confirm} />;
}
