import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { readJournal, type CloudBodySheet, type CloudFaceSheet, type FaceJournal } from './cloudFaceJournal';
import { useLocale } from './i18n';
import { Button, Banner } from './shell';
import { confirmedSources, enrollmentRouteKind } from './cloudFaceSelection';
import { fontSize, usePalette } from './theme';

export type CloudPendingNotice = {
  kind: 'face' | 'body';
  status: 'pending' | 'review';
  routeKind: 'face' | 'body' | 'restore';
  styleId: string;
};

function noticeFromJournal(saved: FaceJournal): CloudPendingNotice | null {
  if (!saved.pending && !saved.reviewing) return null;
  const routeKind = enrollmentRouteKind(saved);
  return {
    kind: routeKind === 'body' ? 'body' : 'face',
    status: saved.pending ? 'pending' : 'review',
    routeKind,
    styleId: saved.styleId,
  };
}

export function useCloudFaceEntry(owner?: string, hasUserPhotoRef?: { current: boolean }) {
  const { t } = useLocale();
  const [open, setOpen] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<CloudFaceSheet | null>(null);
  const [body, setBody] = useState<CloudBodySheet | null>(null);
  const [kind, setKind] = useState<'face' | 'body' | 'manage' | 'restore'>('face');
  const [useFace, setUseFace] = useState(false);
  const [pendingNotice, setPendingNotice] = useState<CloudPendingNotice | null>(null);
  const [readError, setReadError] = useState(false);
  const photoRef = useRef(hasUserPhotoRef);
  photoRef.current = hasUserPhotoRef;
  const reload = () => {
    if (!owner) return;
    try {
      const saved = readJournal(owner);
      const sources = confirmedSources(saved);
      setConfirmed(sources.face); setBody(sources.body);
      setPendingNotice(noticeFromJournal(saved));
      setReadError(false);
    } catch { setReadError(true); }
  };
  useEffect(() => {
    if (!owner) { setOpen(null); setConfirmed(null); setBody(null); setUseFace(false); setPendingNotice(null); return; }
    setReadError(false);
    try {
      const saved = readJournal(owner);
      setConfirmed(saved.confirmed);
      if (!photoRef.current?.current) setUseFace(Boolean(saved.confirmed));
      setBody(saved.bodyConfirmed?.sourceFaceId === saved.confirmed?.id ? saved.bodyConfirmed : null);
      setPendingNotice(noticeFromJournal(saved));
    } catch { setReadError(true); }
  }, [owner]);
  return { open, setOpen, confirmed, body, kind, setKind, useFace, setUseFace, pendingNotice,
    error: readError ? t('enroll.readEnrollmentError') : '',
    reload,
    openPending: () => {
      if (!pendingNotice) return;
      setKind(pendingNotice.routeKind);
      setOpen(pendingNotice.styleId);
    },
    clear: () => { setConfirmed(null); setBody(null); setUseFace(false); setPendingNotice(null); setOpen(null); },
    confirm: (_sheet: CloudFaceSheet | CloudBodySheet) => { reload(); setUseFace(true); setOpen(null); },
  };
}
export function FaceSourceButtons({ entry, styleId, eligible, reason }: {
  entry: ReturnType<typeof useCloudFaceEntry>; styleId: string; eligible: boolean; reason?: string | null;
}) {
  const palette = usePalette();
  const { t } = useLocale();
  return <>
    {entry.error && <Banner tone="error" message={entry.error} />}
    {!eligible && !!reason && <Text style={[styles.reason, { color: palette.textSecondary }]}>{reason}</Text>}
    <Button label={entry.confirmed ? t('enroll.manageFaceBtn') : t('detail.registerFace')} disabled={!!entry.error} onPress={() => { entry.setKind('face'); entry.setOpen(styleId); }} />
    <Button label={t('enroll.manageDataBtn')} onPress={() => { entry.setKind('manage'); entry.setOpen(styleId); }} />
    {entry.confirmed && eligible && <Button label={entry.useFace ? t('enroll.switchToDevicePhoto') : t('enroll.useConfirmedFace')} onPress={() => entry.setUseFace(!entry.useFace)} />}
  </>;
}

const styles = StyleSheet.create({
  reason: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.5), includeFontPadding: false },
});
