import { useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { readSampleList } from "./previewFiles";
import { albumUsesFixture, createLiveAlbum, type LiveView } from "./albumLive";
import { composeLivePhotos } from "./albumLiveFormat";
import { iosPhotoLibrary } from "./iosPhotoLibrary";
import { discardPhotoInput } from "./photoInputLifetime";
import { liveController, noop, noopSubscribeThumb, noopVisible, type AlbumController } from "./albumController";
import {
  albumCopy, albumPhase, beginLimitEdit, beginLimitedPick, choiceFromRead, clearThumbFailure, denyAccess, grantFull,
  holdLoading, initialAlbumModel, markThumbFailure, newestFirst, openSettings, photosFromSamples, recentAlbumCount,
  recentPhotos, replaceLimit, requestConnect, retryRead, returnFromSettings, settleRead, visiblePhotos,
  type AlbumModel, type AlbumPhoto, type SampleRead, type SettingsReturn,
} from "./albumState";

type Step = { model: AlbumModel; read: SampleRead | null };

function grantedRead(model: AlbumModel): Step {
  const granted = model.access === "full" || model.access === "limited";
  return { model, read: granted ? readSampleList() : null };
}

function useAlbumCommit() {
  const [model, setModel] = useState(initialAlbumModel);
  const [catalog, setCatalog] = useState<AlbumPhoto[]>([]);
  const [thumbFailed, setThumbFailed] = useState<readonly string[]>([]);
  const [choiceError, setChoiceError] = useState<string | null>(null);
  const pendingChoice = useRef<((current: AlbumModel) => AlbumModel) | null>(null);
  const modelRef = useRef(model);
  modelRef.current = model;
  const commit = (change: (current: AlbumModel) => Step) => {
    const step = change(modelRef.current);
    if (step.read?.ok) setCatalog(photosFromSamples(step.read.samples));
    else if (step.read) setCatalog([]);
    const next = step.read ? settleRead(step.model, step.read) : step.model;
    modelRef.current = next;
    setModel(next);
  };
  const replace = (change: (current: AlbumModel) => AlbumModel) => {
    const next = change(modelRef.current);
    modelRef.current = next;
    setModel(next);
  };
  return { model, catalog, commit, replace, setCatalog, thumbFailed, setThumbFailed, choiceError, setChoiceError, pendingChoice };
}

type AlbumStore = ReturnType<typeof useAlbumCommit>;

function openSampleChoices(store: AlbumStore, change: (current: AlbumModel) => AlbumModel) {
  store.pendingChoice.current = change;
  const read = choiceFromRead(readSampleList());
  if (read.error) {
    store.setChoiceError(read.error);
    return;
  }
  store.setChoiceError(null);
  store.setCatalog(photosFromSamples(read.samples));
  store.replace(change);
}

function albumActions(store: AlbumStore) {
  const { commit, replace } = store;
  return {
    connect: () => replace(requestConnect),
    allowAll: () => commit((current) => grantedRead(grantFull(current))),
    allowNone: () => replace(denyAccess),
    startLimitedPick: () => openSampleChoices(store, beginLimitedPick),
    applyLimit: (ids: readonly string[]) => commit((current) => grantedRead(replaceLimit(current, ids))),
    finishLoading: () => commit((current) => grantedRead({ ...current, trialHold: false })),
    showLoading: () => replace(holdLoading),
    fail: () => commit((current) => ({ model: { ...current, trialHold: false }, read: { ok: false, error: albumCopy.failed } })),
    retry: () => commit((current) => grantedRead({ ...retryRead(current), trialHold: false })),
    markThumb: (id: string) => store.setThumbFailed((current) => markThumbFailure(current, id)),
    retryThumb: (id: string) => store.setThumbFailed((current) => clearThumbFailure(current, id)),
    retryChoices: () => {
      const change = store.pendingChoice.current;
      if (change) openSampleChoices(store, change);
    },
    cancelChoices: () => {
      store.pendingChoice.current = null;
      store.setChoiceError(null);
    },
    changeVisible: () => openSampleChoices(store, beginLimitEdit),
    openSettings: () => replace(openSettings),
    returnFromSettings: (next: SettingsReturn, ids?: readonly string[]) => {
      commit((current) => grantedRead(returnFromSettings(current, next, ids ?? current.allowedIds)));
    },
  };
}

function fixtureController(store: AlbumStore, failedSet: ReadonlySet<string>): AlbumController {
  const photos = store.catalog;
  const fixturePhotos = visiblePhotos(store.model, photos);
  return {
    phase: albumPhase(store.model, photos),
    photos: fixturePhotos,
    recent: recentPhotos(store.model, photos),
    allPhotos: newestFirst(photos),
    allowedIds: store.model.allowedIds,
    error: store.model.error,
    choiceError: store.choiceError,
    thumbFailed: store.thumbFailed,
    thumbCount: fixturePhotos.length,
    isThumbFailed: (id) => failedSet.has(id),
    editingLimit: store.model.editingLimit,
    awaitingSettings: store.model.awaitingSettings,
    trialChrome: true,
    ...albumActions(store),
    openError: null,
    openErrorId: null,
    openPhoto: async (id: string) => {
      const path = fixturePhotos.find((photo) => photo.id === id)?.path ?? null;
      return path ? { ok: true, path } : null;
    },
    release: noop,
    cancelOpen: noop,
    retainVisible: noopVisible,
    subscribeThumb: noopSubscribeThumb,
    thumbUri: (id: string) => fixturePhotos.find((photo) => photo.id === id)?.path ?? "",
  };
}

const emptyIds: readonly string[] = [];

const bootingView: LiveView = {
  access: "disconnected", photos: [], thumbs: new Map(), failedThumbs: [], failedThumbSet: new Set(),
  loading: false, error: null, openError: null, openErrorId: null, queryFailed: false, booting: true,
};

export function useTrialAlbum() {
  const store = useAlbumCommit();
  const fixtureMode = useRef(albumUsesFixture(Platform.OS)).current;
  const session = useRef<ReturnType<typeof createLiveAlbum> | null>(null);
  if (!fixtureMode && !session.current) session.current = createLiveAlbum(iosPhotoLibrary(), discardPhotoInput);
  const [liveView, setLiveView] = useState<LiveView | null>(null);
  useEffect(() => {
    const current = session.current;
    if (!current) return;
    const unsubscribe = current.subscribeStructural(setLiveView);
    void current.start();
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active") void current.noteActive();
    });
    const poll = setInterval(() => { current.poll(); }, 2000);
    return () => {
      unsubscribe();
      app.remove();
      clearInterval(poll);
      current.cancelOpen();
    };
  }, [fixtureMode]);
  const view = liveView ?? bootingView;
  const livePhotos = useMemo(() => composeLivePhotos(view.photos), [view.photos]);
  const liveDerived = useMemo(() => ({
    recent: livePhotos.slice(0, recentAlbumCount),
    allowedIds: view.access === "limited" ? livePhotos.map((photo) => photo.id) : emptyIds,
  }), [livePhotos, view.access]);
  const liveAlbum = useMemo(
    () => (fixtureMode ? null : liveController(view, livePhotos, session.current as ReturnType<typeof createLiveAlbum>, liveDerived)),
    [fixtureMode, view, livePhotos, liveDerived],
  );
  const fixtureFailedSet = useMemo(() => new Set(store.thumbFailed), [store.thumbFailed]);
  if (fixtureMode) return fixtureController(store, fixtureFailedSet);
  return liveAlbum as AlbumController;
}
