import type { GenerateItem } from "../types";
import { mergeKieNodeTracking } from '../lib/kieTracking';
import { getHistory } from "../lib/api";
import { handleError } from "../lib/errorHandler";
import { getLanAuthEpoch, isLanSessionLocked, LAN_AUTH_REQUIRED_EVENT } from "../lib/lanSession";
import { INFLIGHT_TTL_MS, fetchInflightScopes, saveInFlight, HISTORY_LIMIT,
  mapHistoryItem, historyKey, retainHistoryItems } from "./storeHelpers";
import { captureInflightSnapshot, eligibleInflightIds, isInflightSnapshotCurrent,
  mergeInflightSnapshot, type InflightSnapshot, type InflightMerge } from "./inflightReconciliation";
import { saveSelectedFilename } from "./storePersistence";
import { ASSET_GEN_FLIGHT_PREFIX, markCreateResult, selectCreateVisibleImage } from "./createVisibleImage";
import { refreshClassicHoldsImpl } from "./storeClassicHold";
import type { PersistedInFlight } from "./storeDomainTypes";
import type { AppState, StoreSet, StoreGet } from "./storeTypes";

type PollWindow = { __imggen2InflightTimer?: number; __imggen2StopTicks?: number };
type HistoryEligibility = { snapshot: InflightSnapshot; eligibleIds: Set<string>; serverActiveIds: Set<string> };
let pollingRevision = 0;

/** Pause observations only; accepted jobs and persisted drafts retain their owners. */
export function stopInFlightPollingImpl(): void {
  pollingRevision += 1;
  if (typeof window === "undefined") return;
  const w = window as unknown as PollWindow;
  if (w.__imggen2InflightTimer !== undefined) clearInterval(w.__imggen2InflightTimer);
  w.__imggen2InflightTimer = undefined;
  w.__imggen2StopTicks = 0;
  window.removeEventListener(LAN_AUTH_REQUIRED_EVENT, stopInFlightPollingImpl);
}

function commitMerge(merge: InflightMerge, set: StoreSet, get: StoreGet): void {
  const current = get();
  saveInFlight(merge.inFlight);
  const graphNodes = mergeKieNodeTracking(current.graphNodes, merge.inFlight, current.activeSessionId);
  if (graphNodes !== current.graphNodes) set({ graphNodes });
  if (merge.inFlight.length !== current.inFlight.length || current.activeGenerations !== merge.inFlight.length
    || merge.inFlight.some((job, index) => job !== current.inFlight[index])) {
    set({ inFlight: merge.inFlight, activeGenerations: merge.inFlight.length });
  }
  for (const error of merge.terminalErrors) handleError(error, get());
}

/**
 * Puts the results the store does not hold yet in front of its history; a result already there keeps its place.
 * `trackedIds` are the requests this window was running: the result of one of them is the user's own work, so it becomes
 * the create screen's result when nothing the user chose is on show. Anything else only fills an empty `currentImage`.
 */
export function mergeFreshHistory(arr: GenerateItem[], set: StoreSet, trackedIds: ReadonlySet<string> = new Set()): void {
  if (!arr.length) return;
  set((state) => {
    const seen = new Set(state.history.map(historyKey));
    const fresh = arr.filter((item) => {
      const key = historyKey(item);
      if (seen.has(key)) return false;
      seen.add(key); return true;
    });
    if (!fresh.length) return {};
    const own = selectCreateVisibleImage(state) ? undefined
      : fresh.find((item) => item.filename && item.requestId && trackedIds.has(item.requestId));
    const currentImage = own ?? state.currentImage ?? fresh[0];
    if (currentImage !== state.currentImage && currentImage?.filename) saveSelectedFilename(currentImage.filename);
    return {
      history: retainHistoryItems([...fresh, ...state.history], Math.max(HISTORY_LIMIT, state.history.length + fresh.length)),
      currentImage,
      ...(own ? markCreateResult(own) : {}),
      loadedHistoryRetainLimit: Math.max(state.loadedHistoryRetainLimit, state.history.length + fresh.length),
    };
  });
}

function pruneAfterHistory(eligibility: HistoryEligibility, set: StoreSet, get: StoreGet): void {
  const fresh = captureInflightSnapshot(get());
  const unchanged = eligibleInflightIds(eligibility.snapshot, fresh);
  const now = Date.now();
  const remaining = [...fresh.local.values()].filter((job) => !eligibility.eligibleIds.has(job.id)
    || !unchanged.has(job.id) || eligibility.serverActiveIds.has(job.id) || now - job.startedAt < INFLIGHT_TTL_MS);
  if (remaining.length === fresh.local.size) return;
  saveInFlight(remaining);
  set({ inFlight: remaining, activeGenerations: remaining.length });
}

/** The requests whose result belongs on the create screen: not a node run, not asset generation. */
function createFlightIds(inFlight: PersistedInFlight[]): Set<string> {
  return new Set(inFlight.filter((job) => job.kind !== "node" && !job.id.startsWith(ASSET_GEN_FLIGHT_PREFIX)).map((job) => job.id));
}

async function pollHistory(initial: InflightSnapshot, eligibility: HistoryEligibility | null,
  set: StoreSet, get: StoreGet, isCurrent: () => boolean): Promise<void> {
  try {
    const lastKnown = get().history.reduce((max, item) => Math.max(max, item.createdAt ?? 0), 0);
    const { items } = await getHistory({ limit: HISTORY_LIMIT, since: lastKnown });
    if (!isCurrent() || !isInflightSnapshotCurrent(initial, get())) return;
    mergeFreshHistory(items.map(mapHistoryItem), set, createFlightIds(get().inFlight));
    if (eligibility) pruneAfterHistory(eligibility, set, get);
  } catch (error) {
    if (import.meta.env.DEV) console.warn("[inflight] polling failed (getHistory)", error);
  }
}

function idleTick(state: AppState, w: PollWindow): boolean {
  const idle = state.inFlight.length === 0 && state.activeGenerations === 0;
  w.__imggen2StopTicks = idle ? (w.__imggen2StopTicks ?? 0) + 1 : 0;
  return idle;
}

async function pollTick(set: StoreSet, get: StoreGet, w: PollWindow): Promise<void> {
  if (isLanSessionLocked()) { stopInFlightPollingImpl(); return; }
  const epoch = getLanAuthEpoch(), revision = pollingRevision;
  const isCurrent = () => !isLanSessionLocked() && epoch === getLanAuthEpoch() && revision === pollingRevision;
  const initial = captureInflightSnapshot(get());
  let eligibility: HistoryEligibility | null = null;
  if (!idleTick(get(), w)) {
    try {
      const response = await fetchInflightScopes(initial.scopes);
      if (!isCurrent()) return;
      const merge = mergeInflightSnapshot(initial, get(), response, { mode: "poll", now: Date.now() });
      if (!merge) return;
      commitMerge(merge, set, get);
      eligibility = { snapshot: captureInflightSnapshot(get()), eligibleIds: merge.eligibleIds,
        serverActiveIds: merge.serverActiveIds };
    } catch (error) {
      if (import.meta.env.DEV) console.warn("[inflight] polling failed (fetchInflightScopes)", error);
    }
  }
  if (isCurrent() && isInflightSnapshotCurrent(initial, get())) await pollHistory(initial, eligibility, set, get, isCurrent);
  // Complete the second idle history observation before invalidating its epoch.
  // Auth loss/unmount still invalidates held reads immediately via stopPolling.
  if (isCurrent() && (w.__imggen2StopTicks ?? 0) >= 2
    && get().inFlight.length === 0 && get().activeGenerations === 0) stopInFlightPollingImpl();
}

export function startInFlightPollingImpl(set: StoreSet, get: StoreGet): void {
  if (typeof window === "undefined" || isLanSessionLocked()) return;
  const w = window as unknown as PollWindow;
  if (w.__imggen2InflightTimer) return;
  window.addEventListener(LAN_AUTH_REQUIRED_EVENT, stopInFlightPollingImpl);
  // eslint-disable-next-line @typescript-eslint/no-misused-promises -- the returned promise lets a timer driver await one whole tick; network failures are caught inside pollTick
  w.__imggen2InflightTimer = window.setInterval(() => pollTick(set, get, w), 1500);
}

export async function reconcileInflightImpl(set: StoreSet, get: StoreGet): Promise<void> {
  if (isLanSessionLocked()) return;
  const epoch = getLanAuthEpoch(), revision = pollingRevision;
  try {
    const snapshot = captureInflightSnapshot(get());
    const response = await fetchInflightScopes(snapshot.scopes);
    if (isLanSessionLocked() || epoch !== getLanAuthEpoch() || revision !== pollingRevision) return;
    const merge = mergeInflightSnapshot(snapshot, get(), response, { mode: "reconcile", now: Date.now() });
    if (!merge) return;
    commitMerge(merge, set, get);
    if (merge.inFlight.length) get().startInFlightPolling();
    // The ledger remembers what the in-flight registry forgets: requests whose outcome is in doubt are read back after a
    // reconcile that was applied (a stopped, locked or superseded one asks for nothing).
    void refreshClassicHoldsImpl(set, get);
  } catch (error) {
    if (import.meta.env.DEV) console.warn("[inflight] reconcile failed", error);
  }
}
