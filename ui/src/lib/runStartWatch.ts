import type { AppState } from "../store/storeTypes";

/** How many requests the store counts, read before and after a submit to tell whether it really started. */
export interface RunCounts {
  activeGenerations: number;
  inFlightCount: number;
  multimodePreviewFlightId: string | null;
}

/** The store fields a start is read from. */
export type RunSource = Pick<AppState, "activeGenerations" | "inFlight" | "multimodePreviewFlightId">;

export function runCountsOf(state: RunSource): RunCounts {
  return {
    activeGenerations: state.activeGenerations,
    inFlightCount: state.inFlight.length,
    multimodePreviewFlightId: state.multimodePreviewFlightId,
  };
}

/** A submit has really started once a new request is counted: one more generation or in-flight entry, or a new multimode preview. */
export function runStartedBetween(before: RunCounts, after: RunCounts): boolean {
  return (
    after.activeGenerations > before.activeGenerations ||
    after.inFlightCount > before.inFlightCount ||
    (after.multimodePreviewFlightId !== null && after.multimodePreviewFlightId !== before.multimodePreviewFlightId)
  );
}

interface RunStore {
  getState: () => RunSource;
  subscribe: (listener: (state: RunSource) => void) => () => void;
}

/**
 * Calls `onStart` once, the first time the store counts a new request after this call. While `paused()` is true (the app's
 * confirm dialog is open, so this submit cannot have started yet) a count that rises belongs to something else: another run
 * found in the background is not taken for this one. Returns the function that stops watching.
 */
export function watchRunStart(store: RunStore, onStart: () => void, paused: () => boolean = () => false): () => void {
  let previous = runCountsOf(store.getState());
  let done = false;
  const unsubscribe = store.subscribe((state) => {
    const next = runCountsOf(state);
    const started = runStartedBetween(previous, next) && !paused();
    previous = next;
    if (!started || done) return;
    stop();
    onStart();
  });
  const stop = () => {
    done = true;
    unsubscribe();
  };
  return stop;
}
