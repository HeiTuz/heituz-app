import { groupByName, isSelectable, type PlacedSegmentItem } from "../../lib/segmentSelection";
import type { SegmentEditT } from "./useSegmentEditText";

interface ChecklistProps {
  readonly items: readonly PlacedSegmentItem[];
  readonly selected: readonly number[];
  readonly disabled: boolean;
  readonly tr: SegmentEditT;
  onToggle(index: number): void;
  onHover(index: number | null): void;
}

function SegmentRow({ item, label, checked, disabled, tr, onToggle, onHover }: {
  readonly item: PlacedSegmentItem; readonly label: string; readonly checked: boolean; readonly disabled: boolean; readonly tr: SegmentEditT;
  onToggle(index: number): void; onHover(index: number | null): void;
}) {
  const selectable = isSelectable(item), hintId = `segment-edit-hint-${item.index}`;
  return <label className="segment-edit__row" data-unplaced={!selectable}
    onMouseEnter={() => onHover(item.index)} onMouseLeave={() => onHover(null)}>
    <input type="checkbox" checked={checked} disabled={disabled || !selectable} aria-describedby={selectable ? undefined : hintId}
      onChange={() => onToggle(item.index)} onFocus={() => onHover(item.index)} onBlur={() => onHover(null)} />
    <span className="segment-edit__thumb"><img src={item.url} alt="" loading="lazy" /></span>
    <span className="segment-edit__row-name">{label}</span>
    {selectable ? null : <span id={hintId} className="segment-edit__row-note">{tr("unplaced")}</span>}
  </label>;
}

/** Every cut-out as a checkbox, grouped by name: the keyboard and screen reader way to pick what pressing on the picture picks. */
export function SegmentChecklist({ items, selected, disabled, tr, onToggle, onHover }: ChecklistProps) {
  return <ul className="segment-edit__list">{groupByName(items).map(group => <li key={group.name}>
    {group.segments.length > 1 ? <p className="segment-edit__group">{tr("groupCount", { name: group.name, count: group.segments.length })}</p> : null}
    {group.segments.map((item, position) => <SegmentRow key={item.index} item={item} checked={selected.includes(item.index)} disabled={disabled}
      label={group.segments.length > 1 ? tr("numbered", { name: group.name, index: position + 1 }) : group.name} tr={tr} onToggle={onToggle} onHover={onHover} />)}
  </li>)}</ul>;
}
