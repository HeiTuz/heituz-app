import { Linking } from "react-native";
import type { LiveView } from "./albumLive";
import { livePhase, type OpenOutcome } from "./albumLiveFormat";
import { albumCopy, recentAlbumCount, type AlbumPhase, type AlbumPhoto, type SettingsReturn } from "./albumState";

export type AlbumView = (path: string, assetId?: string) => void;

export type LiveAlbum = {
  request: () => Promise<unknown>;
  retry: () => Promise<unknown>;
  manageLimited: () => Promise<unknown>;
  failThumb: (id: string) => void;
  retryThumb: (id: string) => void;
  open: (id: string) => Promise<OpenOutcome>;
  release: (path: string) => void;
  cancelOpen: () => void;
  retainVisible: (scope: string, ids: readonly string[]) => void;
  subscribeThumb: (id: string, listener: () => void) => () => void;
  thumbUri: (id: string) => string;
  isThumbFailed: (id: string) => boolean;
  thumbCount: () => number;
  failedThumbs: () => readonly string[];
};

export type AlbumController = {
  phase: AlbumPhase;
  photos: AlbumPhoto[];
  recent: AlbumPhoto[];
  allPhotos: AlbumPhoto[];
  allowedIds: readonly string[];
  error: string | null;
  openError: string | null;
  openErrorId: string | null;
  choiceError: string | null;
  thumbFailed: readonly string[];
  thumbCount: number;
  isThumbFailed: (id: string) => boolean;
  editingLimit: boolean;
  awaitingSettings: boolean;
  trialChrome: boolean;
  connect: () => void;
  allowAll: () => void;
  allowNone: () => void;
  startLimitedPick: () => void;
  applyLimit: (ids: readonly string[]) => void;
  finishLoading: () => void;
  showLoading: () => void;
  fail: () => void;
  retry: () => void;
  markThumb: (id: string) => void;
  retryThumb: (id: string) => void;
  retryChoices: () => void;
  cancelChoices: () => void;
  changeVisible: () => void;
  openSettings: () => void;
  returnFromSettings: (next: SettingsReturn, ids?: readonly string[]) => void;
  openPhoto: (id: string) => Promise<OpenOutcome>;
  release: (path: string) => void;
  cancelOpen: () => void;
  retainVisible: (scope: string, ids: readonly string[]) => void;
  subscribeThumb: (id: string, listener: () => void) => () => void;
  thumbUri: (id: string) => string;
};

export function noop() {}
export function noopVisible(_scope: string, _ids: readonly string[]) {}
export function noopSubscribeThumb(_id: string, _listener: () => void) { return noop; }

export function liveController(
  view: LiveView,
  photos: AlbumPhoto[],
  session: LiveAlbum,
  derived?: { recent: AlbumPhoto[]; allowedIds: readonly string[] },
): AlbumController {
  const phase = livePhase(view);
  return {
    phase,
    photos,
    recent: derived?.recent ?? photos.slice(0, recentAlbumCount),
    allPhotos: photos,
    allowedIds: derived?.allowedIds ?? (view.access === "limited" ? photos.map((photo) => photo.id) : []),
    error: view.queryFailed ? albumCopy.failed : view.error,
    openError: view.openError,
    openErrorId: view.openErrorId,
    choiceError: null,
    get thumbFailed() { return session.failedThumbs(); },
    get thumbCount() { return session.thumbCount(); },
    isThumbFailed: (id) => session.isThumbFailed(id),
    editingLimit: false,
    awaitingSettings: false,
    trialChrome: false,
    connect: () => { void session.request(); },
    allowAll: noop,
    allowNone: noop,
    startLimitedPick: noop,
    applyLimit: noop,
    finishLoading: noop,
    showLoading: noop,
    fail: noop,
    retry: () => { void session.retry(); },
    markThumb: (id) => session.failThumb(id),
    retryThumb: (id) => session.retryThumb(id),
    retryChoices: noop,
    cancelChoices: noop,
    changeVisible: () => { void session.manageLimited(); },
    openSettings: () => { void Linking.openSettings(); },
    returnFromSettings: noop,
    openPhoto: (id) => session.open(id),
    release: session.release,
    cancelOpen: session.cancelOpen,
    retainVisible: session.retainVisible,
    subscribeThumb: (id, listener) => session.subscribeThumb(id, listener),
    thumbUri: (id) => session.thumbUri(id),
  };
}
