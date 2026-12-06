import { useEffect, useMemo, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useAccountViews } from "../../hooks/useAccountViews";
import { saveSegmentEditDraft, readSegmentEditDraft } from "../../lib/segmentEditDraft";
import { useLaneCooldown } from "../form/LaneCooldownNotice";
import {
  isSelectable, listedSegments, partialEditLane, payerKeyOf, runProblem, sentPrompt, summarizeSelection, widenTarget, type PlacedSegmentItem,
} from "../../lib/segmentSelection";
import { Button, Modal } from "../ui";
import "../../styles/segment-edit.css";
import "../../styles/ui-dialogs.css";
import { SegmentChecklist } from "./SegmentChecklist";
import { SegmentEditControls } from "./SegmentEditControls";
import { SegmentEditFooter } from "./SegmentEditFooter";
import { SegmentPicker } from "./SegmentPicker";
import { usePartialEditRun, useLocatedSegments, useSegmentPicking, useSelectionCoverage, useShapeGrids, type SegmentPicking } from "./useSegmentEdit";
import { useSegmentEditText, type SegmentEditT } from "./useSegmentEditText";

export interface SegmentEditDialogProps {
  /** The library file whose cut-outs are picked (the one the segments panel shows). */
  readonly filename: string;
  readonly onClose: () => void;
  /** The edit was saved as a new library item (or its outcome went to the holds list): the dialog is no longer needed. */
  readonly onDone: () => void;
}

const sourceUrlOf = (filename: string): string => `/generated/${filename.split("/").map(encodeURIComponent).join("/")}`;

/** The line under the picture: what the last press chose, and the chip that widens it to the next larger cut-out. */
function PickStatus({ items, picking, disabled, tr }: {
  readonly items: readonly PlacedSegmentItem[]; readonly picking: SegmentPicking; readonly disabled: boolean; readonly tr: SegmentEditT;
}) {
  const trace = picking.trace, current = trace ? items.find(item => item.index === trace.stack[trace.level]) : undefined;
  const nextIndex = widenTarget(trace), next = nextIndex === null ? undefined : items.find(item => item.index === nextIndex);
  return <p className="segment-edit__pick" role="status" aria-live="polite">
    {current ? <span>{tr("pickedNow", { name: current.name })}</span> : <span>{tr("pickHint")}</span>}
    {next ? <Button size="sm" disabled={disabled} onClick={picking.widen}>{tr("widen", { name: next.name })}</Button> : null}
  </p>;
}

function SelectionPanel({ items, picking, hoverSet, disabled, tr }: {
  readonly items: readonly PlacedSegmentItem[]; readonly picking: SegmentPicking; readonly disabled: boolean; readonly tr: SegmentEditT;
  hoverSet(index: number | null): void;
}) {
  return <section className="segment-edit__side" aria-label={tr("listTitle")}>
    <h3>{tr("listTitle")}</h3>
    <p className="segment-edit__count">{picking.selected.length ? tr("selectedCount", { count: picking.selected.length }) : tr("selectedNone")}
      {picking.selected.length ? <Button size="sm" disabled={disabled} onClick={picking.clear}>{tr("clearSelection")}</Button> : null}</p>
    <SegmentChecklist items={items} selected={picking.selected} disabled={disabled} tr={tr} onToggle={picking.toggle} onHover={hoverSet} />
    <SegmentEditControls invert={picking.invert} edge={picking.edge} disabled={disabled} tr={tr} setInvert={picking.setInvert} setEdge={picking.setEdge} />
  </section>;
}

/** Everything the dialog knows: the cut-outs of the picture and where they sit, what is picked and typed (kept as a draft), the lane and what the edit will do. */
function useSegmentEditDialog(filename: string, onDone: () => void) {
  const provider = useAppStore(state => state.provider), accounts = useAccountViews();
  const { source, locating, failed } = useLocatedSegments(filename);
  const items = useMemo(() => listedSegments(source?.items ?? []), [source]), frame = source?.frame ?? null;
  const { grids, reading } = useShapeGrids(items), picking = useSegmentPicking(filename);
  const [instruction, setInstruction] = useState(() => readSegmentEditDraft(filename)?.instruction ?? "");
  const lane = partialEditLane(provider, { chatgpt: accounts.chatgpt.status, grok: accounts.grok.status }), cooldown = useLaneCooldown(lane.lane);
  const usable = items.some(isSelectable) && frame !== null;
  const { selected, invert, edge, retain } = picking;
  // The draft can name cut-outs the picture no longer lists.
  useEffect(() => { if (usable) retain(new Set(items.filter(isSelectable).map(item => item.index))); }, [usable, items, retain]);
  useEffect(() => saveSegmentEditDraft(filename, { selected, invert, edge, instruction }), [filename, selected, invert, edge, instruction]);
  const summary = summarizeSelection(items, selected, invert, useSelectionCoverage(items, selected, frame, grids));
  const run = usePartialEditRun({ filename, items, picking, instruction, ready: usable && !lane.unavailable, lane: lane.lane, onDone });
  const canRun = usable && !lane.unavailable && cooldown === 0 && !summary.empty && runProblem({ selectedCount: selected.length, instruction }) === null;
  return { source, locating, failed, items, frame, grids, reading, picking, instruction, setInstruction, lane, cooldown, usable, summary, run, canRun };
}

/**
 * Partial edit: pick the cut-outs of a library picture (by pressing on it, or from the list), say what to change, and the app edits only that
 * part. The server builds the image and the masks from the selection and blends the answer back, so everything outside stays the original.
 */
export function SegmentEditDialog({ filename, onClose, onDone }: SegmentEditDialogProps) {
  const tr = useSegmentEditText(), d = useSegmentEditDialog(filename, onDone), [hover, setHover] = useState<number | null>(null);
  const { items, frame, picking, run } = d;
  return <Modal open labelledBy="segment-edit-title" size="xl" padding={0} className="segment-edit-modal" onClose={() => { if (!run.busy) onClose(); }}>
    <section className="segment-edit">
      <header className="segment-edit__header">
        <h2 id="segment-edit-title" className="ui-dialog__title">{tr("title")}</h2>
        <Button size="sm" disabled={run.busy} onClick={onClose}>{tr("close")}</Button>
      </header>
      <div className="segment-edit__body" aria-busy={d.locating || d.reading}>
        {d.locating ? <p role="status">{tr("locating")}</p> : null}
        {d.failed ? <p role="alert">{tr("locateFailed")}</p> : null}
        {d.source && !d.locating && !d.usable ? <p role="status">{tr("nothingPlaced")}</p> : null}
        {d.usable && frame ? <>
          <div className="segment-edit__picture">
            <SegmentPicker imageUrl={sourceUrlOf(filename)} frame={frame} items={items} grids={d.grids} selected={picking.selected} invert={picking.invert}
              hover={hover} disabled={run.busy} label={tr("pickerLabel")} onHover={setHover} onPress={picking.press} />
            <PickStatus items={items} picking={picking} disabled={run.busy} tr={tr} />
            {d.reading ? <p className="segment-edit__note">{tr("loadingShapes")}</p> : null}
          </div>
          <SelectionPanel items={items} picking={picking} hoverSet={setHover} disabled={run.busy} tr={tr} />
        </> : null}
      </div>
      <SegmentEditFooter tr={tr} summary={d.summary} payer={tr(payerKeyOf(d.lane.lane))} switched={d.lane.switched} unavailable={d.lane.unavailable} mode={d.lane.mode}
        instruction={d.instruction} sent={d.instruction.trim() ? sentPrompt(d.instruction, d.summary.names, picking.invert) : ""} canRun={d.canRun} cooldown={d.cooldown} run={run}
        setInstruction={d.setInstruction} onClose={onClose} />
    </section>
  </Modal>;
}
