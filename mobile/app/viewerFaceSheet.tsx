import { useRef, useState } from 'react';
import { useAppDialog } from './AppDialog';
import { CloudFaceScreen } from './CloudFaceScreen';
import { faceFolder, readCloudSession, readJournal } from './cloudFaceJournal';
import { singlePhotoGuide } from './captureGuide';
import { faceReducer } from './faceModel';
import { loadFaceEnrollment, saveFaceEnrollment } from './faceStorage';
import { faceInfoUnreadable, measureFrontPhoto } from './frontPhotoMeasure';
import { translate, useLocale, type AppLocale } from './i18n';
import { localCloudEnabled } from './localCloud';
import { pendingDeletion } from './localDeletion';
import { usePhotoInput, whileReadingPhoto } from './photoInputLifetime';
import type { Workspace } from './PreviewApp';

export type FaceSheetRoute = 'manager' | 'pending-face' | 'pending-body' | 'open';

/** 삭제 중이면 관리 화면, 진행 중인 등록 작업이 있으면 그 종류, 아니면 새로 연다. */
export function faceSheetRoute(deleting: boolean, pending: 'face' | 'body' | null): FaceSheetRoute {
  if (deleting) return 'manager';
  if (pending) return pending === 'body' ? 'pending-body' : 'pending-face';
  return 'open';
}

export type PhotoCheck = { status: 'ok' } | { status: 'stale' } | { status: 'error'; message: string };

/** 사진 검증 도중 뷰어가 닫히거나 사진이 바뀌면 stale로 끝낸다. */
export async function checkFrontPhoto(path: string, current: () => boolean, locale: AppLocale = 'ko'): Promise<PhotoCheck> {
  return whileReadingPhoto(path, async () => {
    let reason: string | null;
    try { reason = singlePhotoGuide(await measureFrontPhoto(path), locale); }
    catch (cause) {
      reason = cause instanceof Error && cause.message === faceInfoUnreadable ? translate(locale, 'viewer.faceInfoUnreadable')
        : cause instanceof Error && cause.message ? cause.message : translate(locale, 'viewer.photoCheckFailed');
    }
    if (!current()) return { status: 'stale' };
    return reason ? { status: 'error', message: reason } : { status: 'ok' };
  });
}

function useFaceSheetCloud(app: Workspace) {
  const dialog = useAppDialog();
  const { locale, t } = useLocale();
  return async (path: string, current: () => boolean): Promise<string | null> => {
    const entry = app.cloudFace;
    const goto = (kind: 'manage' | 'face' | 'body') => { entry.setKind(kind); entry.setOpen(''); app.setViewer(null); };
    if (pendingDeletion()) { goto('manage'); return null; }
    if (!app.cloud.session) {
      await app.cloud.login();
      if (!current()) return null;
    }
    const session = app.cloud.session ?? readCloudSession();
    if (!session) return t('viewer.loginIncomplete');
    const pending = readJournal(session.accountId).pending;
    if (pending) {
      const kind = pending.kind === 'body' ? 'body' : 'face';
      dialog({
        title: kind === 'body' ? t('viewer.pendingBodyTitle') : t('viewer.pendingFaceTitle'),
        message: t('viewer.pendingMsg'),
        actions: [{ label: t('cloud.noticeCheck'), kind: 'primary', onPress: () => goto(kind) }, { label: t('common.close') }],
      });
      return null;
    }
    const check = await checkFrontPhoto(path, current, locale);
    if (check.status !== 'ok') return check.status === 'error' ? check.message : null;
    if (pendingDeletion()) { goto('manage'); return null; }
    const folder = faceFolder(session.accountId);
    saveFaceEnrollment(faceReducer(loadFaceEnrollment(folder).state, { type: 'useFrontPhoto', path }), null, folder);
    app.setViewer(null);
    app.setQuickFace(true);
    return null;
  };
}

function useFaceSheetOffline(app: Workspace) {
  const { locale } = useLocale();
  return async (path: string, current: () => boolean): Promise<string | null> => {
    const check = await checkFrontPhoto(path, current, locale);
    if (check.status !== 'ok') return check.status === 'error' ? check.message : null;
    app.reference.dispatch({ type: 'useFrontPhoto', path });
    app.setViewer(null);
    if (app.trial.requireFaceAccount()) app.face.open(15);
    else app.resumeFace15.current = true;
    return null;
  };
}

/** 뷰어 사진 한 장으로 내 얼굴 시트 등록 화면(촬영 확인)을 연다. 실패 안내 문구나 null을 돌려준다. */
export function useViewerFaceSheet(app: Workspace, path: string) {
  const cloud = useFaceSheetCloud(app);
  const offline = useFaceSheetOffline(app);
  const viewerRef = useRef(app.viewer);
  viewerRef.current = app.viewer;
  return () => (localCloudEnabled ? cloud : offline)(path, () => viewerRef.current === path);
}

export function QuickCloudFace({ app }: { app: Workspace }) {
  const { cloud, cloudFace: entry } = app;
  const session = cloud.session;
  if (!session) return null;
  const close = () => { app.setQuickFace(false); entry.reload(); };
  return <CloudFaceScreen key={session.accountId} session={session} styleId="" initialPage={15}
    pickPhoto={app.props.pickPhoto} onBalance={cloud.setBalance} onClose={close}
    onSessionExpired={() => { app.setQuickFace(false); entry.clear(); cloud.expireSession(); }}
    onConfirm={sheet => { app.setQuickFace(false); entry.confirm(sheet); }} />;
}

/** 사진 크게 보기 경로와 바로 이어지는 얼굴 시트 화면 상태. */
export function useViewerState() {
  const [viewer, setViewer] = useState<string | null>(null);
  const [quickFace, setQuickFace] = useState(false);
  const resumeFace15 = useRef(false);
  usePhotoInput(viewer);
  return { viewer, setViewer, quickFace, setQuickFace, resumeFace15 };
}
