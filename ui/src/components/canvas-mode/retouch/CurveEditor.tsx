import { useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { trackPointerGesture, useRetouchGesture } from "./retouchGesture";
import { useI18n } from "../../../i18n";
import { indexAtX, movePoint, removePoint } from "../../../lib/retouch/curveEdit";
import { insertCurvePoint } from "../../../lib/retouch/picks";
import type { HistogramData } from "../../../lib/retouch/histogram";
import { sampleCurve } from "../../../lib/retouch/monotoneSpline";
import type { CurveChannel, CurvePoint } from "../../../lib/retouch/recipe";

const SIZE = 256;
const KEY_STEP = 0.01;

interface CurveEditorProps {
  channel: CurveChannel;
  points: CurvePoint[];
  histogram: HistogramData | null;
  selected: number;
  disabled?: boolean;
  onSelect: (index: number) => void;
  onChange: (points: CurvePoint[]) => void;
}

function histogramPath(histogram: HistogramData | null, channel: CurveChannel): string {
  if (!histogram) return "";
  const bins = channel === "rgb" || channel === "luma" ? histogram.luma : histogram[channel];
  let ceiling = 0;
  for (let i = 1; i < 255; i += 1) ceiling = Math.max(ceiling, bins[i]);
  if (ceiling === 0) return "";
  let path = `M0 ${SIZE}`;
  for (let i = 0; i < 256; i += 1) path += `L${i} ${SIZE - Math.min(1, bins[i] / ceiling) * SIZE * 0.9}`;
  return `${path}L${SIZE - 1} ${SIZE}Z`;
}

function curvePath(points: CurvePoint[]): string {
  const samples = sampleCurve(points, 129);
  return Array.from(samples, (y, i) => `${i === 0 ? "M" : "L"}${(i / 128) * SIZE} ${(1 - y) * SIZE}`).join("");
}

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1],
};

interface PointHandleProps {
  index: number;
  point: CurvePoint;
  selected: boolean;
  disabled?: boolean;
  onSelect: (index: number) => void;
  onDrag: (event: PointerEvent) => void;
  onKey: (event: KeyboardEvent) => void;
}

function PointHandle({ index, point, selected, disabled, onSelect, onDrag, onKey }: PointHandleProps) {
  const { t } = useI18n();
  const gesture = useRetouchGesture();
  const cx = point.x * SIZE;
  const cy = (1 - point.y) * SIZE;
  return (
    <g>
      <circle className={`canvas-retouch__curve-point${selected ? " canvas-retouch__curve-point--selected" : ""}`} cx={cx} cy={cy} r={5} />
      <circle
        className="canvas-retouch__curve-hit"
        data-index={index}
        cx={cx}
        cy={cy}
        r={20}
        tabIndex={disabled ? -1 : 0}
        role="slider"
        aria-label={t("canvas.retouch.curvePointAria", { n: index + 1 })}
        aria-valuemin={0}
        aria-valuemax={255}
        aria-valuenow={Math.round(point.y * 255)}
        aria-valuetext={`${Math.round(point.x * 255)} / ${Math.round(point.y * 255)}`}
        onFocus={() => onSelect(index)}
        onKeyDown={(event) => !disabled && onKey(event)}
        onPointerDown={(event) => {
          if (disabled) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          trackPointerGesture(gesture);
          onSelect(index);
        }}
        onPointerMove={(event) => event.currentTarget.hasPointerCapture(event.pointerId) && onDrag(event)}
        onPointerUp={(event) => event.currentTarget.releasePointerCapture(event.pointerId)}
      />
    </g>
  );
}

interface CurveEdit {
  points: CurvePoint[];
  select: number;
}

/** Arrow keys nudge a point, Delete removes it; null for keys the editor ignores. */
function keyEdit(points: CurvePoint[], index: number, event: KeyboardEvent): CurveEdit | null {
  if (event.key === "Delete" || event.key === "Backspace") {
    return { points: removePoint(points, index), select: Math.max(0, index - 1) };
  }
  const direction = ARROWS[event.key];
  if (!direction) return null;
  const step = (event.shiftKey ? 5 : 1) * KEY_STEP;
  return {
    points: movePoint(points, index, points[index].x + direction[0] * step, points[index].y + direction[1] * step),
    select: index,
  };
}

function unitFromEvent(svg: SVGSVGElement | null, event: { clientX: number; clientY: number }): CurvePoint {
  const matrix = svg?.getScreenCTM();
  if (!matrix) return { x: 0, y: 0 };
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
  return {
    x: Math.min(1, Math.max(0, point.x / SIZE)),
    y: Math.min(1, Math.max(0, 1 - point.y / SIZE)),
  };
}

function CurveBackdrop({ channel, points, histogram }: Pick<CurveEditorProps, "channel" | "points" | "histogram">) {
  return (
    <>
      <path className="canvas-retouch__curve-histogram" d={histogramPath(histogram, channel)} />
      {[0.25, 0.5, 0.75].map((at) => (
        <path key={at} className="canvas-retouch__curve-grid" d={`M${at * SIZE} 0V${SIZE}M0 ${at * SIZE}H${SIZE}`} />
      ))}
      <path className="canvas-retouch__curve-diagonal" d={`M0 ${SIZE}L${SIZE} 0`} />
      <path className={`canvas-retouch__curve-line canvas-retouch__curve-line--${channel}`} data-functional-color={channel === "r" || channel === "g" || channel === "b" ? true : undefined} d={curvePath(points)} />
    </>
  );
}

export function CurveEditor({ channel, points, histogram, selected, disabled, onSelect, onChange }: CurveEditorProps) {
  const { t } = useI18n();
  const svgRef = useRef<SVGSVGElement>(null);
  const addedPoint = useRef<number | null>(null);

  const commit = (edit: CurveEdit) => {
    onChange(edit.points);
    onSelect(edit.select);
  };
  const onPointKey = (index: number, event: KeyboardEvent) => {
    const edit = keyEdit(points, index, event);
    if (!edit) return;
    event.preventDefault();
    commit(edit);
  };
  const onClick = (event: MouseEvent<SVGSVGElement>) => {
    if (disabled || event.detail > 1) return;
    const hit = event.target instanceof SVGElement ? event.target.dataset.index : undefined;
    if (hit !== undefined) {
      addedPoint.current = null;
      return;
    }
    const point = unitFromEvent(svgRef.current, event);
    const next = insertCurvePoint(points, point);
    if (next === points) return;
    const index = indexAtX(next, point.x);
    addedPoint.current = index;
    commit({ points: next, select: index });
  };
  const onDoubleClick = (event: MouseEvent<SVGSVGElement>) => {
    if (disabled) return;
    const hit = event.target instanceof SVGElement ? event.target.dataset.index : undefined;
    if (hit === undefined || Number(hit) === addedPoint.current) return;
    commit({ points: removePoint(points, Number(hit)), select: 0 });
  };

  return (
    <svg
      ref={svgRef}
      className="canvas-retouch__curve"
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      role="group"
      aria-label={t("canvas.retouch.curveEditorAria")}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    >
      <CurveBackdrop channel={channel} points={points} histogram={histogram} />
      {points.map((point, index) => (
        <PointHandle
          key={index}
          index={index}
          point={point}
          selected={index === selected}
          disabled={disabled}
          onSelect={onSelect}
          onKey={(event) => onPointKey(index, event)}
          onDrag={(event) => {
            const unit = unitFromEvent(svgRef.current, event);
            onChange(movePoint(points, index, unit.x, unit.y));
          }}
        />
      ))}
    </svg>
  );
}
