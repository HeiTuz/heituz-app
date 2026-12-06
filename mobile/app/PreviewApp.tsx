import { useEffect, useReducer, useRef, useState } from 'react';
import { Image, Modal, StyleSheet, Text, View } from 'react-native';

import { AppDialogProvider, useDialogVisible } from './AppDialog';
import { AppSafeArea } from './AppSafeArea';
import { resolveAndroidBackAction } from './androidBack';
import { useAndroidBack } from './useAndroidBack';
import { confirmOtaBoot, readStagedOtaUpdate, type OtaStagedUpdate } from './otaClient';
import { EditorScreen } from './EditorScreen';
import { usePhotoInput, whileReadingPhoto } from './photoInputLifetime';
import { albumScrollBenchTarget } from './albumScrollBench';
import { editorDragBenchTarget } from './editorDragBench';
import { ResultScreen } from './ResultScreen';
import { useQuickAnimateJobs } from './useQuickAnimateJobs';
import { Icon, IconButton } from './icons';
import { AccountScreens } from './AccountScreens';
import { useFaceReference } from './useFaceReference';
import { framingOfStyle } from './styleFraming';
import { openFacePage } from './faceSheet';
import { EnrollmentScreens, useEnrollmentBrowse } from './EnrollmentRoute';
import { LocalFaceRoute } from './LocalFaceRoute';
import { FaceSourceButtons, useCloudFaceEntry } from './CloudFaceEntry';
import { faceFolder, readJournal, writeJournal, type FaceProfile } from './cloudFaceJournal';
import { listFaceProfiles, selectFaceProfile } from './cloudFaceSelection';
import { faceReducer } from './faceModel';
import { loadFaceEnrollment, saveFaceEnrollment } from './faceStorage';
import { faceSlot } from './styleFraming';
import { isRemoteCloud, localCloudEnabled, submitLocalReport } from './localCloud';
import { CloudHeaderAction, LocalFooter, useLocalStyleFlow } from './LocalStyleFlow';
import { StyleDetail } from './StyleDetail';
import { StyleFeed } from './StyleFeed';
import { usePresetFeed } from './usePresetFeed';
import type { FeedCard } from './presetFeedCore';
import { viewerSexOf, type FeedTab } from './feedCategories';
import { OpeningOverlay } from './OpeningOverlay';
import { RecentAlbum, TrialAlbum, useTrialAlbum } from "./TrialAlbum";
import { PhotoChoice, type PhotoPurpose } from "./PhotoChoice";
import { usePhotoChoice } from "./usePhotoChoice";
import { LibraryPhotoViewer } from "./LibraryPhotoViewer";
import { QuickCloudFace, useViewerFaceSheet, useViewerState } from "./viewerFaceSheet";
import { readWork, writeWork } from './previewFiles';
import { useEditorOpening } from './useEditorOpening';
import { useTrialWallet } from './trialWallet';
import { useTrialNavigation } from './trialNavigation';
import {
  flowReducer, initialFlowState, libraryGridItems, toImageUri,
  type CloudReceipt, type FlowState, type WorkItem,
} from './firstFlow';
import type { EditLink } from './editStore';
import { Banner, Button, EmptyState, HeaderAccessory, PhotoGrid, Screen, SectionTitle, SegmentedControl, TabBar, shellStyles } from './shell';
import { LocaleProvider, useLocale } from './i18n';
import { SpringPressable } from './motion';
import { fontSize, radius, space, touchMin, usePalette, useTightLayout } from './theme';

/** System Nitro HeiTuzPhotoLibrary.pickPhoto()를 App.tsx가 넘긴다. 취소는 빈 문자열이나 거절로 온다. */
export type PickPhoto = () => Promise<string>;

type PhotoActions = {
  pickPhoto: PickPhoto;
  takePhoto?: PickPhoto;
  saveToAlbum: (path: string) => Promise<boolean>;
  sharePhoto: (path: string) => Promise<boolean>;
};

export function PreviewApp(props: PhotoActions) {
  return (
    <LocaleProvider>
      <AppSafeArea>
        <AppDialogProvider><PreviewFlow {...props} /></AppDialogProvider>
      </AppSafeArea>
    </LocaleProvider>
  );
}

type FacePage = 14 | 15 | 16 | 17 | 18;

function faceRoute(page: number | undefined): page is FacePage {
  return page === 14 || page === 15 || page === 16 || page === 17 || page === 18;
}

function useFacePages(trial: ReturnType<typeof useTrialNavigation>) {
  const [pages, setPages] = useState<FacePage[]>([18]);
  const fromStyle = useRef(false);
  return {
    fromStyle,
    restorePoint: () => {
      const origin = fromStyle.current;
      return () => { fromStyle.current = origin; setPages(pages); };
    },
    page: pages.at(-1) ?? 18,
    start: (page: FacePage, style = false) => { fromStyle.current = style; setPages([page]); },
    open: (next: FacePage, style = false) => {
      if (!faceRoute(trial.page)) {
        fromStyle.current = style;
        setPages([next]);
        trial.open(next);
      } else {
        setPages((previous) => openFacePage(previous, next));
      }
    },
    back: () => {
      if (pages.length > 1) setPages((previous) => previous.slice(0, -1));
      else { if (pages[0] === 14) trial.skipFace(); trial.back(); }
    },
  };
}

function useAlbumBenchLaunch(
  dispatch: Dispatch,
  showChoice: (purpose: PhotoPurpose) => void,
  album: ReturnType<typeof useTrialAlbum>,
  openEditor: (path: string) => void,
) {
  const benchInit = useRef(false);
  useEffect(() => {
    if (benchInit.current) return;
    benchInit.current = true;
    const target = albumScrollBenchTarget();
    if (target === 'grid') dispatch({ type: 'selectTab', tab: 'library' });
    else if (target === 'sheet') { dispatch({ type: 'selectTab', tab: 'edit' }); showChoice('editor'); }
  }, [dispatch, showChoice]);
  const benchConnected = useRef(false);
  useEffect(() => {
    if (album.phase === 'disconnected' && !benchConnected.current) {
      if (albumScrollBenchTarget() || (editorDragBenchTarget() && album.trialChrome)) {
        benchConnected.current = true;
        album.connect();
      }
    } else if (editorDragBenchTarget() && album.trialChrome && album.phase === 'prompt') {
      album.allowAll();
    }
  }, [album]);
  const dragOpened = useRef(false);
  useEffect(() => {
    if (!editorDragBenchTarget() || dragOpened.current || !album.trialChrome || album.photos.length === 0) return;
    dragOpened.current = true;
    openEditor(album.photos[0].path);
  }, [album, openEditor]);
}

function useWorkspaceCore(props: PhotoActions, saveWorksError: string, linkLostError: string) {
  const offerFaceCard = useRef(false);
  const onCloudSavedRef = useRef<(path: string, receipt: CloudReceipt) => void>(() => undefined);
  const hasUserPhotoRef = useRef(false);
  const [state, dispatch] = useReducer(flowReducer, initialFlowState, (start) => ({ ...start, items: readWork() }));
  const cloud = useLocalStyleFlow((path, receipt) => onCloudSavedRef.current(path, receipt));
  const quick = useQuickAnimateJobs(cloud.session, cloud.setBalance, dispatch);
  const cloudFace = useCloudFaceEntry(cloud.session?.accountId, hasUserPhotoRef);
  const wallet = useTrialWallet();
  const reference = useFaceReference(wallet);
  const trial = useTrialNavigation((path, watermarked) => dispatch({
    type: 'saveTrial', path, watermarked, offerFaceCard: offerFaceCard.current,
  }), !!reference.state.confirmed, wallet);
  offerFaceCard.current = trial.offerFaceCard();
  hasUserPhotoRef.current = Boolean(trial.input || state.stylePhotoPath);
  onCloudSavedRef.current = (path, receipt) => {
    const onStyleDetail = state.tab === 'style' && Boolean(trial.style);
    if (onStyleDetail) trial.setStyle(null);
    dispatch({ type: 'saveCloudResult', path, receipt, openNow: onStyleDetail });
  };
  const feed = usePresetFeed(state.tab === 'style' && !state.editor && !trial.page);
  const { viewer, setViewer, quickFace, setQuickFace, resumeFace15 } = useViewerState();
  usePhotoInput(state.editor?.photo.path);
  usePhotoInput(state.stylePhotoPath);
  const face = useFacePages(trial);
  const album = useTrialAlbum();
  const { openEditorPhoto, openEditor, openWork, opening, openEditorFrom } = useEditorOpening(state, dispatch, album.cancelOpen);
  const photo = usePhotoChoice(props.pickPhoto, (path, purpose, assetId) => {
    if (purpose === 'style') {
      cloudFace.setUseFace(false); trial.selectInput(path); reference.setSource('photo'); dispatch({ type: 'clearStylePhoto' });
    } else if (purpose === 'viewer') { album.cancelOpen(); setViewer(path); }
    else openEditorFrom(path, assetId);
  }, props.takePhoto);
  const { setPickError, showChoice } = photo;
  useAlbumBenchLaunch(dispatch, showChoice, album, openEditor);
  useEffect(() => {
    try { writeWork(state.items); }
    catch { setPickError(saveWorksError); }
  }, [state.items, setPickError, saveWorksError]);

  return {
    cloud, quick, cloudFace, wallet, reference, album, state, dispatch, trial, viewer, setViewer, quickFace, setQuickFace, resumeFace15, face, photo, openEditor, openEditorPhoto, openWork, opening, props, feed,
    // 편집기의 대화상자는 편집기와 함께 사라지니, 링크를 못 남겼다는 안내는 편집기 밖 배너로 알린다.
    onSaved: (path: string, generated: boolean, edit?: EditLink) => {
      setViewer(null); trial.setStyle(null); dispatch({ type: 'saveEditor', path, generated, edit });
      if (!edit) setPickError(linkLostError);
    },
  };
}

export type Workspace = ReturnType<typeof useWorkspaceCore>;

function usePreviewAndroidBack(app: Workspace, onBrowse: () => void, libraryOpen: boolean, enabled: boolean) {
  const { state, dispatch, trial, face, reference, viewer, setViewer } = app;
  const faceOpen = faceRoute(trial.page);
  useAndroidBack(enabled, () => {
    const action = resolveAndroidBackAction({
      viewer: libraryOpen ? viewer : null,
      faceOpen,
      trialPage: trial.page,
      trialStyle: state.tab === 'style' ? trial.style : null,
      stackLength: state.stacks[state.tab].length,
    });
    if (action === 'closeViewer') { setViewer(null); return true; }
    if (action === 'faceBack') {
      if (reference.job?.status === 'pending') onBrowse();
      else { if (face.page === 17) reference.dismissBodyJob(); face.back(); }
      return true;
    }
    if (action === 'trialBack') { trial.back(); return true; }
    if (action === 'closeStyle') { trial.setStyle(null); return true; }
    if (action === 'popStack') { dispatch({ type: 'pop' }); return true; }
    return false;
  });
}

function previewHeader(app: Workspace, settingsLabel: string) {
  if (app.trial.page || app.state.editor) return null;
  if (isRemoteCloud) return <CloudHeaderAction flow={app.cloud} onOpenManager={() => { app.cloudFace.setKind('manage'); app.cloudFace.setOpen(app.trial.style?.id ?? ''); }} onOpenSettings={() => app.trial.open(10)} />;
  if (localCloudEnabled) return null;
  return <View style={styles.headerActions}>
    <IconButton name="gear-six" label={settingsLabel} onPress={() => app.trial.open(10)} />
    <CreditPill count={app.trial.account.credits} onPress={() => app.trial.open(9)} />
  </View>;
}

function FloatingNotice({ message, children }: { message: string; children?: React.ReactNode }) {
  const palette = usePalette();
  return (
    <View style={[styles.resultNotice, { backgroundColor: palette.surface, borderColor: palette.controlBorder }]}>
      <Icon name="sparkles" size={16} color={palette.text} />
      <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles.rowText, { color: palette.text }]}>
        {message}
      </Text>
      {children}
    </View>
  );
}

function PreviewNotices({ app, enrollment, otaUpdate, onDismissOta }: {
  app: Workspace;
  enrollment: ReturnType<typeof useEnrollmentBrowse>;
  otaUpdate: OtaStagedUpdate | null;
  onDismissOta: () => void;
}) {
  const { t } = useLocale();
  const { state, dispatch, trial, photo } = app;
  if (state.editor || photo.choice || trial.page || app.viewer) return null;
  if (enrollment.notice) {
    const msg = enrollment.notice.status === 'failed'
      ? t('cloud.genericError')
      : enrollment.notice.kind === 'face'
        ? t(enrollment.notice.status === 'done' ? 'cloud.noticeFaceReady' : 'cloud.noticeFacePending')
        : t(enrollment.notice.status === 'done' ? 'cloud.noticeBodyReady' : 'cloud.noticeBodyPending');
    return <FloatingNotice message={msg}>
      <Button compact kind="text" label={t('cloud.noticeCheck')} onPress={() => enrollment.resume?.()} />
    </FloatingNotice>;
  }
  const cloudNotice = localCloudEnabled && app.cloud.session ? app.cloudFace.pendingNotice : null;
  if (cloudNotice) {
    const label = cloudNotice.kind === 'body'
      ? t(cloudNotice.status === 'pending' ? 'cloud.noticeBodyPending' : 'cloud.noticeBodyReady')
      : t(cloudNotice.status === 'pending' ? 'cloud.noticeFacePending' : 'cloud.noticeFaceReady');
    return <FloatingNotice message={label}>
      <Button compact kind="text" label={t('cloud.noticeCheck')} onPress={app.cloudFace.openPending} />
    </FloatingNotice>;
  }
  if (state.newResult) {
    return <FloatingNotice message={t('notice.newResult')}>
      <Button compact kind="text" label={t('common.view')} onPress={() => { app.setViewer(null); dispatch({ type: 'viewNewResult' }); }} />
      <IconButton name="x" label={t('common.close')} onPress={() => dispatch({ type: 'dismissResultNotice' })} />
    </FloatingNotice>;
  }
  if (!otaUpdate) return null;
  return <FloatingNotice message={t('notice.otaReady')}>
    <IconButton name="x" label={t('common.close')} onPress={onDismissOta} />
  </FloatingNotice>;
}

function useOtaUpdateNotice() {
  const [otaUpdate, setOtaUpdate] = useState<OtaStagedUpdate | null>(null);
  const [dismissedId, setDismissedId] = useState('');
  useEffect(() => {
    confirmOtaBoot();
    const check = () => { setOtaUpdate(readStagedOtaUpdate()); };
    check();
    const timer = setTimeout(check, 8000);
    return () => clearTimeout(timer);
  }, []);
  const visible = otaUpdate && otaUpdate.bundleId !== dismissedId ? otaUpdate : null;
  return { otaUpdate: visible, dismissOta: () => { if (otaUpdate) setDismissedId(otaUpdate.bundleId); } };
}

function PreviewFlow(props: PhotoActions) {
  const palette = usePalette();
  const { t } = useLocale();
  const core = useWorkspaceCore(props, t('cloud.saveWorksError'), t('editor.linkLostMsg'));
  const enrollment = useEnrollmentBrowse(core);
  const { otaUpdate, dismissOta } = useOtaUpdateNotice();
  const app = enrollment.resume && !faceRoute(core.trial.page)
    ? { ...core, face: { ...core.face, open: enrollment.resume } } : core;
  const { state, dispatch, trial, photo } = app;
  const page = trial.page;
  const faceOpen = faceRoute(page);
  const libraryOpen = !page && state.tab === "library" && state.stacks.library.length === 0;
  const showTabs = !page || page === 10 || (page === 18 && app.face.page === 18);
  const modalOpen = Boolean(photo.choice || state.editor);
  const cloudFaceActive = localCloudEnabled && Boolean(app.cloud.session) && app.cloudFace.open !== null
    && !state.editor && !photo.choice && !app.viewer;
  const quickFaceActive = localCloudEnabled && app.quickFace && Boolean(app.cloud.session) && !state.editor && !photo.choice;
  usePreviewAndroidBack(app, enrollment.browse, libraryOpen, !useDialogVisible() && !modalOpen && !cloudFaceActive && !quickFaceActive);
  if (quickFaceActive) return <QuickCloudFace app={app} />;
  if (cloudFaceActive) return <LocalFaceRoute app={app} />;
  return <>
    <View style={[shellStyles.fill, { backgroundColor: palette.background }]}
      accessibilityElementsHidden={modalOpen} importantForAccessibility={modalOpen ? 'no-hide-descendants' : 'auto'}>
      <View style={faceOpen ? styles.hidden : shellStyles.fill}>
        <HeaderAccessory.Provider value={previewHeader(app, t('common.settings'))}>
          {(libraryOpen || app.viewer) && <View style={libraryOpen ? shellStyles.fill : styles.hidden}>
            <LibraryRoute app={app} />
          </View>}
          {!libraryOpen && <WorkspaceContent app={app} />}
        </HeaderAccessory.Provider>
      </View>
      <View style={faceOpen ? shellStyles.fill : styles.hidden}>
        <EnrollmentScreens app={app} active={faceOpen} onBrowse={enrollment.browse} />
      </View>
      <PreviewNotices app={app} enrollment={enrollment} otaUpdate={otaUpdate} onDismissOta={dismissOta} />
      {showTabs && <TabBar active={state.tab} onSelect={(tab) => {
        if (page) trial.back();
        if (tab === state.tab) { trial.setStyle(null); app.setViewer(null); }
        dispatch({ type: 'selectTab', tab });
      }} />}
      {app.opening && <OpeningOverlay />}
    </View>
    <WorkspaceModals app={app} />
  </>;
}

function WorkspaceModals({ app }: { app: Workspace }) {
  const { photo, state, dispatch } = app;
  const editorBackRef = useRef<(() => void) | null>(null);
  return <>
    <PhotoChoice {...photo.sheet} album={app.album} items={state.items} purpose={photo.choice} />
    {state.editor && <Modal animationType="none" presentationStyle="fullScreen" statusBarTranslucent navigationBarTranslucent supportedOrientations={['portrait', 'landscape-left', 'landscape-right']} onRequestClose={() => editorBackRef.current?.()}>
      <AppSafeArea>
      <AppDialogProvider>
        <EditorScreen photo={state.editor.photo} onCancel={() => dispatch({ type: 'cancelEditor' })} onSaved={app.onSaved} backRef={editorBackRef} />
      </AppDialogProvider>
      </AppSafeArea>
    </Modal>}
  </>;
}

/** A style detail stays mounted behind account and face pages, so going back keeps its list's expanded count and scroll. */
function WorkspaceContent({ app }: { app: Workspace }) {
  const { trial, state } = app;
  const covered = (trial.page !== undefined && trial.page >= 9 && trial.page <= 13) || faceRoute(trial.page);
  const kept = state.tab === 'style' && Boolean(trial.style);
  return <>
    {kept && <View style={covered ? styles.hidden : shellStyles.fill}><StyleTab app={app} style={trial.style} /></View>}
    {(!kept || covered) && <WorkspaceRoute app={app} />}
  </>;
}

function AccountRoute({ app, page }: { app: Workspace; page: 9 | 10 | 11 | 12 | 13 }) {
  const { state, trial } = app;
  return (
    <AccountScreens
      page={page}
      onBack={() => { if (page === 11) app.cloud.clearError(); trial.back(); }}
      onOpen={(next) => {
        if (next === 12) trial.noteManualConsent();
        return faceRoute(next) ? app.face.open(next) : trial.open(next);
      }}
      credits={trial.account.credits}
      remoteCredits={app.cloud.session?.available ?? null}
      items={state.items}
      signedIn={isRemoteCloud ? Boolean(app.cloud.session) : trial.account.method !== null}
      signInError={isRemoteCloud ? app.cloud.error : undefined}
      subscription={trial.account.subscription}
      onPurchase={trial.purchase}
      onRemotePurchase={isRemoteCloud ? (productId) => app.cloud.buyStoreProduct(productId) : undefined}
      onRestorePurchases={isRemoteCloud ? () => app.cloud.restorePurchasesNow() : undefined}
      remoteSubscriptionTier={app.cloud.subscriptionTier}
      onEmailSignIn={async (input) => { await app.cloud.loginEmail(input); trial.back(); }}
      onEmailRegister={async (input) => { await app.cloud.registerEmail(input); trial.back(); }}
      onClaimDailyFree={() => app.cloud.claimDailyFreeNow()}
      onSyncSubscription={() => app.cloud.syncStoreState()}
      onOpenCloudManager={() => { trial.back(); app.cloudFace.setKind('manage'); app.cloudFace.setOpen(''); }}
      onSignIn={isRemoteCloud ? (method) => {
        void app.cloud.login(method).then((ok) => { if (ok) trial.back(); });
      } : trial.signIn}
      onConsent={() => {
        const resume = app.resumeFace15.current && Boolean(app.reference.state.shots[0]);
        app.resumeFace15.current = false;
        if (trial.consent()) app.face.start(resume ? 15 : 14, state.tab === 'style' && !!trial.style);
      }}
      onReport={async (reason) => {
        if (!localCloudEnabled || !app.cloud.session) return;
        const topItem = state.items.find((entry) => entry.id === state.stacks[state.tab].at(-1)?.itemId);
        const jobId = topItem?.receipt?.jobId;
        await submitLocalReport(app.cloud.session.token, { reason, ...(jobId ? { jobId } : {}) });
      }}
    />
  );
}

function WorkspaceRoute({ app }: { app: Workspace }) {
  const { state, dispatch, trial, props, photo } = app;
  const page = trial.page;
  if (page === 9 || page === 10 || page === 11 || page === 12 || page === 13) {
    return <AccountRoute app={app} page={page} />;
  }
  if (faceRoute(page)) return null;
  if (trial.style && state.tab === 'style') return <StyleTab app={app} style={trial.style} />;
  const top = state.stacks[state.tab].at(-1);
  if (top) return <ResultScreen state={state} quick={app.quick} available={app.cloud.session?.available ?? 0} signedIn={Boolean(app.cloud.session)} itemId={top.itemId} subscribed={Boolean(trial.account.subscription)} dispatch={dispatch}
    onReport={!isRemoteCloud || app.cloud.session ? () => trial.open(13) : undefined} onEdit={app.openWork}
    onStyle={(path) => { trial.selectInput(path); trial.setStyle(null); }}
    onAlbum={props.saveToAlbum} onShare={props.sharePhoto}
    onRegisterFace={() => {
      if (state.sessionFaceCardId) dispatch({ type: 'closeFaceCard', itemId: state.sessionFaceCardId });
      if (isRemoteCloud) {
        if (app.cloud.session) { app.cloudFace.setKind('face'); app.cloudFace.setOpen(''); }
        else void app.cloud.login();
        return;
      }
      app.face.open(14);
    }} />;
  if (state.tab === 'style') return <StyleTab app={app} style={null} />;
  const cloudError = localCloudEnabled ? app.cloud.error : '';
  const status = { state, dispatch, picking: photo.picking, pickError: photo.pickError, cloudError };
  return <EditHome {...status} album={app.album} onView={app.openEditor} onEditLatest={app.openWork} onPick={() => photo.showChoice('editor')} />;
}

function CreditPill({ count, onPress }: { count: number; onPress: () => void }) {
  const palette = usePalette();
  const { t, formatNum } = useLocale();
  return (
    <SpringPressable
      onPress={onPress}
      scaleTo={0.96}
      containerStyle={styles.pillTarget}
      accessibilityRole="button"
      accessibilityLabel={t('cloud.creditA11y', { count: formatNum(count) })}
      style={styles.pillTarget}
    >
      <View style={[styles.creditPill, { backgroundColor: palette.surfaceTint, borderColor: palette.border }]}>
        <Icon name="coin" color={palette.text} size={16} />
        <Text style={[styles.creditCount, { color: palette.text }]}>{formatNum(count)}</Text>
      </View>
    </SpringPressable>
  );
}

function useStyleProfiles(app: Workspace, styleId: string) {
  const [, setVersion] = useState(0);
  const owner = localCloudEnabled ? app.cloud.session?.accountId : undefined;
  let profiles: ReadonlyArray<FaceProfile> = [];
  let activeProfileId: string | null = null;
  if (owner) {
    try {
      const row = readJournal(owner);
      profiles = listFaceProfiles(row);
      activeProfileId = row.activeProfileId ?? row.confirmed?.id ?? null;
    } catch { /* ignore read error; CloudFaceEntry surfaces journal error */ }
  }
  const onSelectProfile = owner ? (profileId: string) => {
    const row = readJournal(owner);
    writeJournal(owner, { ...row, ...selectFaceProfile(row, profileId) });
    app.cloudFace.reload();
    setVersion(v => v + 1);
  } : undefined;
  const onAddProfile = owner ? () => {
    const folder = faceFolder(owner);
    const draft = loadFaceEnrollment(folder);
    const reset = faceReducer(faceReducer(draft.state, { type: 'clearShots' }), { type: 'setBody', value: null });
    saveFaceEnrollment(reset, null, folder);
    const row = readJournal(owner);
    writeJournal(owner, { ...row, candidate: null, reviewing: false });
    app.cloudFace.reload();
    app.cloudFace.setKind('face');
    app.cloudFace.setOpen(styleId);
  } : undefined;
  return { profiles, activeProfileId, onSelectProfile, onAddProfile };
}

/** 상세로 들어가도 스타일 목록을 언마운트하지 않고 가려 둔다: 펼친 개수와 스크롤 위치가 뒤로 와도 남는다. */
function StyleTab({ app, style }: { app: Workspace; style: FeedCard | null }) {
  const { state, dispatch, trial, photo } = app;
  // 피드 첫 탭: 새 체형 키가 아니면(옛 키, 값 없음) 정하지 않는다.
  const build = app.cloudFace.body?.build ?? app.cloudFace.confirmed?.build ?? app.reference.state.body;
  return <>
    <View style={style ? styles.hidden : shellStyles.fill}>
      <StyleHome viewerSex={viewerSexOf(build)} state={state} cloudError={localCloudEnabled ? app.cloud.error : ''} pickError={photo.pickError}
        onClear={() => { trial.selectInput(null); dispatch({ type: 'clearStylePhoto' }); }} feed={app.feed} onStyle={(card) => {
          if (state.stylePhotoPath) { app.cloudFace.setUseFace(false); trial.selectInput(state.stylePhotoPath); app.reference.setSource('photo'); }
          app.reference.changeFraming(framingOfStyle(card));
          trial.setRatio(card.ratio);
          trial.setStyle(card);
        }} />
    </View>
    {style && <StyleRoute app={app} style={style} />}
  </>;
}

function StyleRoute({ app, style }: { app: Workspace; style: FeedCard }) {
  const { state, trial, photo, reference } = app;
  const profilePicker = useStyleProfiles(app, style.id);
  const inputPath = trial.input ?? state.stylePhotoPath;
  const choose = () => photo.showChoice('style');
  const styleFraming = framingOfStyle(style);
  const slot = faceSlot(styleFraming);
  const eligible = slot.enabled;
  const body = app.cloudFace.body?.sourceFaceId === app.cloudFace.confirmed?.id ? app.cloudFace.body : null;
  const hasBody = Boolean(body || app.cloudFace.confirmed?.build);
  const usingBodySheet = Boolean(app.cloudFace.useFace && eligible && styleFraming.framing === 'full' && hasBody);
  const styleFace = body ?? app.cloudFace.confirmed;
  const sheet = app.cloudFace.useFace && eligible ? (usingBodySheet ? styleFace : app.cloudFace.confirmed) : null;
  const source = localCloudEnabled && app.cloud.session
    ? <FaceSourceButtons entry={app.cloudFace} styleId={style.id} eligible={eligible} reason={slot.reason} /> : undefined;
  return <StyleDetail {...profilePicker} localSheet={sheet?.path} localSheetIsBody={usingBodySheet} localSource={source} pickError={photo.pickError}
    localFooter={localCloudEnabled ? <LocalFooter face={sheet} flow={app.cloud} style={style} path={inputPath} ratio={trial.ratio} pick={choose} /> : undefined}
    key={style.id} style={style} inputPath={inputPath} ratio={trial.ratio} setRatio={trial.setRatio}
    onBack={() => trial.setStyle(null)} onPick={choose} onFace={() => {
      if (trial.requireFaceAccount()) app.face.open(14, true);
    }}
    framing={reference.framing} onFramingChange={reference.changeFraming} source={reference.source}
    onSourceChange={reference.setSource} faceSheet={reference.state.confirmed?.path ?? null} bodySheet={reference.bodySheet}
    bodyPending={reference.bodyPending} onBody={() => app.face.open(17, true)}
    subscribed={Boolean(trial.account.subscription)} outputError={trial.outputError} signedIn={Boolean(trial.account.method)} balance={trial.account.credits} daily={trial.offer.free}
    price={trial.paidOffer.amount} pending={trial.pending} generating={app.cloud.generating} elapsedSeconds={trial.elapsedSeconds} waitHint={trial.waitHint}
    onGo={(payment, selected) => { const path = selected ?? inputPath; if (path) trial.make(path, payment); else choose(); }} />;
}

type Dispatch = (action: Parameters<typeof flowReducer>[1]) => void;

function StyleHome(props: {
  viewerSex: FeedTab | null; state: FlowState; cloudError: string; pickError: string | null; onClear: () => void; feed: Workspace["feed"]; onStyle: (style: FeedCard) => void;
}) {
  const palette = usePalette();
  const { t } = useLocale();
  const tight = useTightLayout();
  const { stylePhotoPath } = props.state;
  return (
    <Screen title={t('tab.style')} onRefresh={props.feed.reload} refreshing={props.feed.refreshing}>
      {props.cloudError ? <Banner tone="error" message={props.cloudError} /> : null}
      {props.pickError ? <Banner tone="error" message={props.pickError} /> : null}
      {stylePhotoPath ? (
        <View style={[styles.photoBanner, tight && styles.wrap, { backgroundColor: palette.surfaceTint, borderColor: palette.border }]}>
          <Image source={{ uri: toImageUri(stylePhotoPath) }} resizeMode="cover" style={styles.photoBannerThumb} accessibilityLabel={t('detail.inputPhoto')} />
          <Text style={[styles.rowText, tight && styles.bannerTextWide, { color: palette.text }]}>{t('style.photoBanner')}</Text>
          <Button compact label={t('common.clear')} kind="text" onPress={props.onClear} />
        </View>
      ) : null}
      <StyleFeed feed={props.feed} onSelect={props.onStyle} viewerSex={props.viewerSex} />
    </Screen>
  );
}

/** S5 편집 홈. 사진 고르기 한 버튼과 최근 보정 이어하기. */
function EditHome(props: {
  state: FlowState; dispatch: Dispatch; album: Workspace["album"]; onView: (path: string, assetId?: string) => void;
  onEditLatest: (item: WorkItem) => void; picking: boolean; pickError: string | null; cloudError: string; onPick: () => void;
}) {
  const palette = usePalette();
  const { t } = useLocale();
  const latest = props.state.items[0];
  return (
    <Screen title={t('edit.title')} footer={<Button label={t('edit.choosePhoto')} kind="primary" icon="image" disabled={props.picking} onPress={props.onPick} />}>
      {props.cloudError ? <Banner tone="error" message={props.cloudError} /> : null}
      {props.pickError ? <Banner tone="error" message={props.pickError} /> : null}
      <RecentAlbum album={props.album} onView={props.onView} />
      {latest ? <>
        <SectionTitle>{t('edit.recent')}</SectionTitle>
        <SpringPressable scaleTo={0.98}
          accessibilityRole="button" accessibilityLabel={t('edit.continueEdit')} onPress={() => props.onEditLatest(latest)}
          style={[styles.latest, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Image source={{ uri: toImageUri(latest.path) }} resizeMode="cover" style={styles.latestPhoto} accessibilityIgnoresInvertColors />
          <View style={styles.latestCaption}>
            <Text style={[styles.rowText, { color: palette.text }]}>{t('edit.continueEdit')}</Text>
            <Icon name="caret-right" size={18} color={palette.text} />
          </View>
        </SpringPressable>
      </> : <EmptyState icon="image-square" message={t('edit.empty')} />}
      <Text style={[styles.caption, { color: palette.textSecondary }]}>{t('edit.freeNote')}</Text>
    </Screen>
  );
}

type LibrarySegment = 'works' | 'photos';

function LibraryRoute({ app }: { app: Workspace }) {
  const { t } = useLocale();
  const { state, dispatch, viewer, setViewer, trial, photo } = app;
  const source = useRef<{ path: string; id: string } | null>(null);
  const { phase, photos } = app.album;
  const { setPickError } = photo;
  useEffect(() => {
    if (!source.current || viewer !== source.current.path || phase === 'loading' || phase === 'failed') return;
    const id = source.current.id;
    if (photos.some((entry) => entry.id === id)) return;
    source.current = null;
    setViewer(null);
    setPickError(t('cloud.photoMissingAlbum'));
  }, [viewer, phase, photos, setViewer, setPickError, t]);
  const back = () => setViewer(null);
  const faceSheet = useViewerFaceSheet(app, viewer ?? '');
  return <View style={shellStyles.fill}>
    <View style={viewer ? styles.hidden : shellStyles.fill}>
      <LibraryHome state={state} dispatch={dispatch} album={app.album} visible={!viewer}
        cloudError={localCloudEnabled ? app.cloud.error : ''} pickError={photo.pickError}
        onPick={() => void photo.fromLibrary('viewer')} onView={(path, id) => {
          source.current = id ? { path, id } : null;
          setViewer(path);
        }} />
    </View>
    {viewer && <LibraryPhotoViewer key={viewer} path={viewer} onBack={back}
      onMissing={() => { back(); photo.setPickError(t('cloud.photoMissingDevice')); }}
      onEdit={() => app.openEditor(viewer, source.current?.path === viewer ? source.current.id : undefined)} onShare={(path) => whileReadingPhoto(path, () => app.props.sharePhoto(path))}
      onFaceSheet={faceSheet}
      onStyle={() => {
        trial.selectInput(viewer); trial.setStyle(null); back();
        dispatch({ type: 'stylePhoto', path: viewer });
      }} />}
  </View>;
}

/** S6 라이브러리. 내 작업과 사진첩 두 세그먼트. */
function LibraryHome(props: {
  state: FlowState; dispatch: Dispatch; album: Workspace["album"]; visible: boolean;
  cloudError: string; pickError: string | null; onPick: () => void; onView: (path: string, assetId?: string) => void;
}) {
  const { t, locale } = useLocale();
  const [segment, setSegment] = useState<LibrarySegment>(() => albumScrollBenchTarget() === 'grid' ? 'photos' : 'works');
  const gridItems = libraryGridItems(props.state.items, locale);
  return (
    <Screen title={t('library.title')} listBody={segment === "photos"} fixedTop={<SegmentedControl
      options={[{ value: 'works', label: t('library.works') }, { value: 'photos', label: t('library.photos') }]}
      value={segment} onChange={setSegment} />}>
      {props.cloudError ? <Banner tone="error" message={props.cloudError} /> : null}
      {props.pickError ? <Banner tone="error" message={props.pickError} /> : null}
      {segment === 'works' ? (
        gridItems.length > 0
          ? <PhotoGrid items={gridItems} onPress={(itemId) => props.dispatch({ type: 'openResult', itemId })} />
          : <EmptyState icon="folder-open" message={t('library.emptyWorks')} action={<Button label={t('library.editPhoto')} kind="primary"
              icon="sliders-horizontal" onPress={() => props.dispatch({ type: 'selectTab', tab: 'edit' })} />} />
      ) : <TrialAlbum album={props.album} visible={props.visible} onPick={props.onPick} onView={props.onView} />}
    </Screen>
  );
}

const styles = StyleSheet.create({
  wrap: { flexWrap: "wrap" },
  bannerTextWide: { flexBasis: 180 },
  resultNotice: {
    flexDirection: "row", alignItems: "center", gap: space.sm,
    marginHorizontal: space.md, marginBottom: space.sm,
    paddingHorizontal: space.md, paddingVertical: space.xs,
    borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth,
  },
  latest: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  latestPhoto: { width: '100%', aspectRatio: 1 },
  latestCaption: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.md, paddingHorizontal: space.lg },
  hidden: { display: 'none' },
  photoBanner: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth },
  photoBannerThumb: { width: 56, height: 56, borderRadius: radius.sm },
  pillTarget: { minHeight: touchMin, minWidth: touchMin, justifyContent: 'center' },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  creditPill: {
    flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: 32,
    paddingVertical: space.xs, paddingHorizontal: space.sm,
    borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth,
  },
  creditCount: {
    fontSize: fontSize.caption, lineHeight: 16, fontWeight: '600',
    fontVariant: ['tabular-nums'], letterSpacing: 0.4, includeFontPadding: false,
  },
  rowText: { flex: 1, fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.45), includeFontPadding: false },
  caption: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.4), textAlign: 'center', includeFontPadding: false },
});
