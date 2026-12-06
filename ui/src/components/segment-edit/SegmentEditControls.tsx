import { SEGMENT_EDGES, type SegmentEdge } from "../../../../shared/segments/selection";
import type { SegmentEditKey } from "../../i18n/segmentEdit";
import type { SegmentEditT } from "./useSegmentEditText";

const EDGE_LABEL: Readonly<Record<SegmentEdge, SegmentEditKey>> = { narrow: "edgeNarrow", normal: "edgeNormal", wide: "edgeWide" };

interface ControlProps {
  readonly invert: boolean;
  readonly edge: SegmentEdge;
  readonly disabled: boolean;
  readonly tr: SegmentEditT;
  setInvert(value: boolean): void;
  setEdge(value: SegmentEdge): void;
}

/** Whether the outside of the picked cut-outs is what gets edited, and how soft the border of the edited area is. */
export function SegmentEditControls({ invert, edge, disabled, tr, setInvert, setEdge }: ControlProps) {
  return <div className="segment-edit__controls">
    <label className="segment-edit__invert">
      <input type="checkbox" checked={invert} disabled={disabled} onChange={event => setInvert(event.target.checked)} aria-describedby="segment-edit-invert-hint" />
      <span>{tr("invert")}</span>
    </label>
    <p id="segment-edit-invert-hint" className="segment-edit__note">{tr("invertHint")}</p>
    <fieldset className="segment-edit__edge" disabled={disabled} aria-describedby="segment-edit-edge-hint">
      <legend>{tr("edgeLabel")}</legend>
      {SEGMENT_EDGES.map(value => <label key={value} className="segment-edit__edge-option">
        <input type="radio" name="segment-edit-edge" value={value} checked={edge === value} onChange={() => setEdge(value)} />
        <span>{tr(EDGE_LABEL[value])}</span>
      </label>)}
    </fieldset>
    <p id="segment-edit-edge-hint" className="segment-edit__note">{tr(invert ? "edgeHintInvert" : "edgeHint")}</p>
  </div>;
}
