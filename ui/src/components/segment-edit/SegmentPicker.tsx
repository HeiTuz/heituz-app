import { useMemo, type CSSProperties, type PointerEvent, type MouseEvent } from "react";
import type { AlphaGrid } from "../../lib/segmentAlpha";
import { hitStack, SELECTION_MARKS, shapeMaskStyle, type PlacedSegmentItem, type SegmentFrame, type ShapeEntry } from "../../lib/segmentSelection";

interface PickerProps {
  readonly imageUrl: string;
  readonly frame: SegmentFrame;
  readonly items: readonly PlacedSegmentItem[];
  readonly grids: ReadonlyMap<number, AlphaGrid>;
  readonly selected: readonly number[];
  readonly invert: boolean;
  readonly hover: number | null;
  readonly disabled: boolean;
  readonly label: string;
  onHover(index: number | null): void;
  onPress(stack: readonly number[]): void;
}

/** The cut-outs under a pointer position on the stage, smallest first (their indexes). */
function stackUnder(event: { clientX: number; clientY: number; currentTarget: HTMLElement }, frame: SegmentFrame, entries: readonly ShapeEntry[]): number[] {
  const rect = event.currentTarget.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return [];
  const point = { u: (event.clientX - rect.left) / rect.width, v: (event.clientY - rect.top) / rect.height };
  return hitStack(point, frame, entries).map(item => item.index);
}

const stageStyle = (frame: SegmentFrame): CSSProperties => ({ "--segment-ratio": frame.width / frame.height } as CSSProperties);

/**
 * The picture with its cut-outs on top: pressing a spot picks the smallest cut-out that holds it. The picked ones are tinted (or, when the
 * outside is what gets edited, everything else is). Nothing here is focusable: the list beside it does the same by keyboard.
 */
export function SegmentPicker(props: PickerProps) {
  const { frame, items, grids, selected, invert, hover, disabled } = props;
  const entries = useMemo(() => items.flatMap(item => { const grid = grids.get(item.index); return grid ? [{ item, grid }] : []; }), [items, grids]);
  const chosen = useMemo(() => selected.flatMap(index => items.filter(item => item.index === index)), [items, selected]);
  const hovered = hover !== null && !selected.includes(hover) ? items.find(item => item.index === hover) : undefined;
  const move = (event: PointerEvent<HTMLElement>) => {
    if (disabled || event.pointerType !== "mouse") return;
    const next = stackUnder(event, frame, entries)[0] ?? null;
    if (next !== hover) props.onHover(next);
  };
  const press = (event: MouseEvent<HTMLElement>) => { if (!disabled) props.onPress(stackUnder(event, frame, entries)); };
  return <div className="segment-edit__stage" style={stageStyle(frame)} role="img" aria-label={props.label} data-hit={hover !== null}
    data-disabled={disabled} onPointerMove={move} onPointerLeave={() => props.onHover(null)} onClick={press}>
    <img src={props.imageUrl} alt="" draggable={false} />
    {chosen.length > 0 || invert ? <div className="segment-edit__layer"><div className="segment-edit__tint" data-outside={invert} style={{ ...shapeMaskStyle(chosen, frame, invert), background: invert ? SELECTION_MARKS.outside : SELECTION_MARKS.picked }} /></div> : null}
    {hovered ? <div className="segment-edit__layer"><div className="segment-edit__hover" style={{ ...shapeMaskStyle([hovered], frame, false), background: SELECTION_MARKS.hover }} /></div> : null}
  </div>;
}
