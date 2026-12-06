import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useAppStore } from "../../store/useAppStore";
import { DEFAULT_SEGMENT_EDGE, segmentsNeedLocating, type SegmentEdge } from "../../../../shared/segments/selection";
import { accountErrorKindOf } from "../../lib/accountErrors";
import { selectionCoverage } from "../../lib/segmentCoverage";
import { clearSegmentEditDraft, readSegmentEditDraft } from "../../lib/segmentEditDraft";
import { locateSegments, postSelectionEdit } from "../../lib/api-segment-edit";
import { cancelAndExplain, isCanceledInDoubt } from "../../lib/canceledInDoubt";
import { handleError } from "../../lib/errorHandler";
import { captureLaneRequest, type LaneRequestIdentity } from "../../lib/laneCooldownUi";
import { loadAlphaGrids, type AlphaGrid } from "../../lib/segmentAlpha";
import {
  isSelectable, pressSelect, selectionErrorKey, selectionEditRequest, selectionSourceOf, sentPrompt, summarizeSelection, toggleIndex,
  widenSelect, type PartialEditLane, type PickTrace, type PlacedSegmentItem, type SegmentFrame, type SegmentSelectionSource,
} from "../../lib/segmentSelection";
import { segmentsSession, type SegmentView } from "../../lib/segments";
import { segmentEditText, type SegmentEditKey } from "../../i18n/segmentEdit";
import { responseToGenerateItem } from "../canvas-mode/canvasModeHelpers";

/** The segments of a picture with their positions: from the session, and from the local lookup when the answer is one made before positions were recorded. */
export function useLocatedSegments(filename: string): { source: SegmentSelectionSource | null; locating: boolean; failed: boolean } {
  const view = useSyncExternalStore(segmentsSession.subscribe, () => segmentsSession.snapshot(filename));
  const [located, setLocated] = useState<SegmentView | null>(null);
  const [failed, setFailed] = useState(false);
  const base = selectionSourceOf(view), needs = base !== null && segmentsNeedLocating(base);
  useEffect(() => {
    if (!needs) return;
    const controller = new AbortController();
    locateSegments(filename, controller.signal).then(setLocated, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [needs, filename]);
  const source = needs ? selectionSourceOf(located ?? undefined) : base;
  return { source, locating: needs && !located && !failed, failed };
}

/** The shapes of the selectable cut-outs, as they are read (a press on the picture works for the ones read so far). */
export function useShapeGrids(items: readonly PlacedSegmentItem[]): { grids: ReadonlyMap<number, AlphaGrid>; reading: boolean } {
  const [grids, setGrids] = useState<ReadonlyMap<number, AlphaGrid>>(new Map());
  const [readKey, setReadKey] = useState("");
  const key = useMemo(() => items.filter(isSelectable).map(item => `${item.index}:${item.url}`).join("|"), [items]);
  useEffect(() => {
    // Shapes read for another answer would hit-test the new cut-outs by the old outlines until the new ones arrive.
    setGrids(new Map());
    const wanted = new Map(items.filter(isSelectable).map(item => [item.index, item.url] as const));
    if (!wanted.size) return;
    const controller = new AbortController();
    void loadAlphaGrids(wanted, controller.signal, (index, grid) => setGrids(previous => new Map(previous).set(index, grid)))
      .finally(() => { if (!controller.signal.aborted) setReadKey(key); });
    return () => controller.abort();
    // `key` stands for the list of urls: a new answer with the same cut-outs does not read them again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { grids, reading: key !== "" && readKey !== key };
}

export interface SegmentPicking {
  readonly selected: readonly number[];
  readonly trace: PickTrace | null;
  readonly invert: boolean;
  readonly edge: SegmentEdge;
  press(stack: readonly number[]): void;
  widen(): void;
  toggle(index: number): void;
  clear(): void;
  /** Drops picks that are not among `valid` (a draft kept for this picture can name a cut-out that is not listed any more). */
  retain(valid: ReadonlySet<number>): void;
  setInvert(value: boolean): void;
  setEdge(value: SegmentEdge): void;
}

/** What is picked: the selected indexes (in the order they were picked), the last press for the "widen" chip, the outside switch and the edge. It starts from the draft kept for the picture. */
export function useSegmentPicking(filename: string): SegmentPicking {
  const [draft] = useState(() => readSegmentEditDraft(filename));
  const [state, setState] = useState<{ selected: readonly number[]; trace: PickTrace | null }>({ selected: draft?.selected ?? [], trace: null });
  const [invert, setInvert] = useState(draft?.invert ?? false), [edge, setEdge] = useState<SegmentEdge>(draft?.edge ?? DEFAULT_SEGMENT_EDGE);
  const retain = useCallback((valid: ReadonlySet<number>) => setState(current => current.selected.every(index => valid.has(index)) ? current
    : { selected: current.selected.filter(index => valid.has(index)), trace: null }), []);
  return {
    ...state, invert, edge, setInvert, setEdge,
    press: stack => setState(current => pressSelect(current.selected, stack, current.trace)),
    widen: () => setState(current => widenSelect(current.selected, current.trace)),
    toggle: index => setState(current => ({ selected: toggleIndex(current.selected, index), trace: null })),
    clear: () => setState({ selected: [], trace: null }),
    retain,
  };
}

/** How much of the picture the picked cut-outs cover together, once their shapes are read (null until then). */
export function useSelectionCoverage(items: readonly PlacedSegmentItem[], selected: readonly number[], frame: SegmentFrame | null, grids: ReadonlyMap<number, AlphaGrid>): number | null {
  return useMemo(() => {
    if (!frame) return null;
    return selectionCoverage(selected.flatMap(index => items.filter(item => item.index === index)), frame, grids);
  }, [items, selected, frame, grids]);
}

export interface PartialEditRun {
  readonly busy: boolean;
  readonly stopping: boolean;
  readonly errorKey: SegmentEditKey | null;
  run(): Promise<void>;
  stop(): Promise<void>;
}

interface RunInput {
  readonly filename: string;
  readonly items: readonly PlacedSegmentItem[];
  readonly picking: Pick<SegmentPicking, "selected" | "invert" | "edge">;
  readonly instruction: string;
  readonly ready: boolean;
  /** The lane the dialog told the person the edit runs on. */
  readonly lane: PartialEditLane;
  readonly onDone: () => void;
}

/** One partial edit, from the request to the new library item and the word that it was saved. Throws what the request threw. */
async function sendPartialEdit(input: RunInput & { readonly requestId: string }): Promise<void> {
  const { filename, items, picking, instruction } = input, store = useAppStore.getState();
  const names = summarizeSelection(items, picking.selected, picking.invert).names;
  const response = await postSelectionEdit(selectionEditRequest({
    requestId: input.requestId, source: filename, indexes: picking.selected, names, invert: picking.invert, edge: picking.edge, instruction, lane: input.lane,
    workspace: { provider: store.provider, model: store.imageModel, quality: store.quality, moderation: store.moderation,
      imageToolModel: store.imageToolModel, ...(store.reasoningEffortChosen ? { reasoningEffort: store.reasoningEffort } : {}) },
  }));
  await store.addGeneratedHistoryItem(responseToGenerateItem(response, sentPrompt(instruction, names, picking.invert)));
  clearSegmentEditDraft(filename);
  // The new picture is a new library item; on a screen that keeps showing the old one (the photo editor) this is the only sign that it was made.
  store.showToast(segmentEditText(store.locale, response.selection?.alignment?.doubtful ? "doubtful" : "saved"), false);
}

/** Sends the partial edit, follows it and turns what comes back into the new library item (or one sentence of what went wrong). */
export function usePartialEditRun(input: RunInput): PartialEditRun {
  const [busy, setBusy] = useState(false), [stopping, setStopping] = useState(false), [errorKey, setErrorKey] = useState<SegmentEditKey | null>(null);
  const sending = useRef(false), requestId = useRef(""), canceled = useRef(false);
  const { picking, instruction, ready, lane, onDone } = input;
  const failed = (error: unknown, identity: LaneRequestIdentity | null) => {
    const key = selectionErrorKey((error as { code?: unknown } | null)?.code);
    if (key) { setErrorKey(key); return; }
    if (!identity) { setErrorKey("errGeneric"); return; }
    handleError(error, useAppStore.getState(), identity);
    // The error card the app shows for a lost login sits outside this dialog's focus trap: say it here too.
    const problem = accountErrorKindOf(error as { code?: string; rawCode?: string });
    if (problem === "login_required" || problem === "expired") setErrorKey("errAccount");
  };
  const run = async () => {
    if (sending.current || !ready || picking.selected.length === 0 || !instruction.trim()) return;
    // Everything from here is inside the try: a throw before the request (an id that cannot be made) must still end in `finally`, or the dialog stays busy and cannot be closed.
    sending.current = true; canceled.current = false; setBusy(true); setErrorKey(null);
    let identity: LaneRequestIdentity | null = null;
    try {
      requestId.current = `edit_${crypto.randomUUID()}`;
      identity = captureLaneRequest(lane);
      await sendPartialEdit({ ...input, requestId: requestId.current });
      onDone();
    } catch (error) {
      if (useAppStore.getState().noteClassicFailure(error, requestId.current)) onDone();
      else if (!canceled.current) failed(error, identity);
    } finally { sending.current = false; setBusy(false); setStopping(false); }
  };
  const stop = async () => {
    if (!sending.current || canceled.current) return;
    canceled.current = true; setStopping(true);
    const explained = await cancelAndExplain(requestId.current, Object.assign(new Error("canceled"), { name: "AbortError" }));
    if (isCanceledInDoubt(explained)) useAppStore.getState().noteClassicFailure(explained, requestId.current);
  };
  return { busy, stopping, errorKey, run, stop };
}
