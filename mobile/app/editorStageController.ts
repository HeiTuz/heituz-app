import type { ColorSliderValues } from "../modules/render/color";
import type { PreviewOutput } from "./photoEngine";

export type StageSnapshot = {
  directColor: ColorSliderValues | null;
  preview: PreviewOutput | null;
};

type Store = {
  snapshot: StageSnapshot;
  committedPreview: PreviewOutput | null;
  drawing: boolean;
  dragging: boolean;
  stageListeners: Set<() => void>;
  spinnerListeners: Set<() => void>;
  disposeOutput: (output: PreviewOutput) => void;
};

export function scheduleSkiaDispose(dispose: () => void) {
  const run = () => dispose();
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => requestAnimationFrame(run));
    return;
  }
  if (typeof setTimeout === "function") {
    setTimeout(run, 0);
    return;
  }
  run();
}

const retiredOutputs = new WeakSet<object>();

function retireOutput(store: Store, prev: PreviewOutput | null) {
  if (!prev) return;
  scheduleSkiaDispose(() => {
    if (prev === store.snapshot.preview || prev === store.committedPreview) return;
    if (retiredOutputs.has(prev)) return;
    retiredOutputs.add(prev);
    store.disposeOutput(prev);
  });
}

function sameColor(a: ColorSliderValues | null, b: ColorSliderValues | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.brightness === b.brightness && a.contrast === b.contrast &&
    a.saturation === b.saturation && a.temperature === b.temperature;
}

function emit(listeners: Set<() => void>) {
  for (const listener of listeners) listener();
}

function setDirectColor(store: Store, color: ColorSliderValues | null) {
  if (store.snapshot.preview === null && sameColor(store.snapshot.directColor, color)) return;
  const prev = store.snapshot.preview;
  store.snapshot = { directColor: color ? { ...color } : null, preview: null };
  retireOutput(store, prev);
  emit(store.stageListeners);
}

function setPreview(store: Store, preview: PreviewOutput | null) {
  const prev = store.snapshot.preview;
  if (prev === preview && store.snapshot.directColor === null) return;
  store.snapshot = { directColor: null, preview };
  if (prev !== preview) retireOutput(store, prev);
  emit(store.stageListeners);
}

function markCommitted(store: Store, preview: PreviewOutput | null) {
  const retired = store.committedPreview !== preview ? store.committedPreview : null;
  store.committedPreview = preview;
  retireOutput(store, retired);
}

function setSpinnerFlag(store: Store, key: "drawing" | "dragging", next: boolean) {
  const prevActive = store.drawing && !store.dragging;
  store[key] = next;
  if (prevActive !== (store.drawing && !store.dragging)) emit(store.spinnerListeners);
}

function disposeStore(store: Store) {
  const uncommitted = store.snapshot.preview;
  const committed = store.committedPreview;
  store.snapshot = { directColor: null, preview: null };
  store.committedPreview = null;
  store.drawing = false;
  store.dragging = false;
  if (uncommitted && uncommitted !== committed) retireOutput(store, uncommitted);
  retireOutput(store, committed);
}

export function createStageController(disposeOutput: (output: PreviewOutput) => void) {
  const store: Store = {
    snapshot: { directColor: null, preview: null },
    committedPreview: null,
    drawing: false,
    dragging: false,
    stageListeners: new Set(),
    spinnerListeners: new Set(),
    disposeOutput,
  };
  return {
    getSnapshot: (): StageSnapshot => store.snapshot,
    isSpinnerActive: () => store.drawing && !store.dragging,
    setDirectColor: (color: ColorSliderValues | null) => setDirectColor(store, color),
    setPreview: (preview: PreviewOutput | null) => setPreview(store, preview),
    markCommitted: (preview: PreviewOutput | null) => markCommitted(store, preview),
    setDrawing: (next: boolean) => setSpinnerFlag(store, "drawing", next),
    setDragging: (next: boolean) => setSpinnerFlag(store, "dragging", next),
    subscribeStage: (listener: () => void) => {
      store.stageListeners.add(listener);
      return () => { store.stageListeners.delete(listener); };
    },
    subscribeSpinner: (listener: () => void) => {
      store.spinnerListeners.add(listener);
      return () => { store.spinnerListeners.delete(listener); };
    },
    dispose: () => disposeStore(store),
  };
}

export type StageController = ReturnType<typeof createStageController>;
