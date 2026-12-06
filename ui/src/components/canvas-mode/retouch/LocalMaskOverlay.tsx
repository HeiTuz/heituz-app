import { useRef, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { useI18n } from "../../../i18n";
import type { LocalMask, MaskPoint } from "../../../lib/retouch/localMask";
import { localLabels } from "../../../i18n/retouchLocal";
import { trackPointerGesture, type RetouchGestureApi } from "./retouchGesture";
import { selectedLocal, updateLocal, type RetouchLocalState } from "./useLocalMaskPointer";

const KEY_STEP = 0.005;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const clampRadius = (v: number) => Math.min(2, Math.max(0.01, v));

interface HandleProps {
  label: string;
  at: MaskPoint;
  kind: "point" | "radius";
  disabled: boolean;
  onMove: (x: number, y: number) => void;
  /** Arrow-key nudge in normalised units. */
  onNudge: (dx: number, dy: number) => void;
  parent: RefObject<HTMLDivElement | null>;
  gesture: RetouchGestureApi;
}

function MaskHandle({ label, at, kind, disabled, onMove, onNudge, parent, gesture }: HandleProps) {
  const report = (event: PointerEvent<HTMLButtonElement>) => {
    const rect = parent.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    onMove((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = KEY_STEP * (event.shiftKey ? 10 : 1);
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    };
    const move = delta[event.key];
    if (!move) return;
    event.preventDefault();
    event.stopPropagation();
    onNudge(move[0], move[1]);
  };
  return (
    <button
      type="button"
      className={`canvas-retouch-local-handle canvas-retouch-local-handle--${kind}`}
      style={{ left: `${at.x * 100}%`, top: `${at.y * 100}%` }}
      aria-label={label}
      title={`${label} ${Math.round(at.x * 100)}%, ${Math.round(at.y * 100)}%`}
      disabled={disabled}
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        trackPointerGesture(gesture);
        report(event);
      }}
      onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) report(event); }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onKeyDown={onKeyDown}
    />
  );
}

/** Linear and radial handles; the canvas itself paints the selected brush mask. */
export function LocalMaskOverlay({ retouch }: { retouch: RetouchLocalState }) {
  const { locale } = useI18n();
  const labels = localLabels(locale);
  const parent = useRef<HTMLDivElement>(null);
  const local = selectedLocal(retouch);
  if (!retouch.open || retouch.tab !== "locals" || !local || local.mask.type === "brush" || local.mask.type === "semantic") return null;
  const { id, mask } = local;
  const disabled = retouch.applying;
  const edit = (change: (current: LocalMask) => LocalMask) => retouch.setRecipe(
    (recipe) => updateLocal(recipe, id, (item) => ({ ...item, mask: change(item.mask) })),
  );

  if (mask.type === "linear") {
    const setEnd = (key: "from" | "to", x: number, y: number) => edit((m) => (m.type === "linear" ? { ...m, [key]: { x: clamp01(x), y: clamp01(y) } } : m));
    const nudgeEnd = (key: "from" | "to", dx: number, dy: number) => edit((m) => (m.type === "linear"
      ? { ...m, [key]: { x: clamp01(m[key].x + dx), y: clamp01(m[key].y + dy) } } : m));
    return (
      <div ref={parent} className="canvas-retouch-local-handles">
        <svg className="canvas-retouch-local-shape" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
          <line x1={mask.from.x} y1={mask.from.y} x2={mask.to.x} y2={mask.to.y} vectorEffect="non-scaling-stroke" />
        </svg>
        <MaskHandle parent={parent} gesture={retouch.gesture} kind="point" label={labels.handleFrom} at={mask.from} disabled={disabled}
          onMove={(x, y) => setEnd("from", x, y)} onNudge={(dx, dy) => nudgeEnd("from", dx, dy)} />
        <MaskHandle parent={parent} gesture={retouch.gesture} kind="point" label={labels.handleTo} at={mask.to} disabled={disabled}
          onMove={(x, y) => setEnd("to", x, y)} onNudge={(dx, dy) => nudgeEnd("to", dx, dy)} />
      </div>
    );
  }

  const { center, radiusX, radiusY } = mask;
  return (
    <div ref={parent} className="canvas-retouch-local-handles">
      <svg className="canvas-retouch-local-shape" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
        <ellipse cx={center.x} cy={center.y} rx={radiusX} ry={radiusY} vectorEffect="non-scaling-stroke" />
      </svg>
      <MaskHandle parent={parent} gesture={retouch.gesture} kind="point" label={labels.handleCenter} at={center} disabled={disabled}
        onMove={(x, y) => edit((m) => (m.type === "radial" ? { ...m, center: { x: clamp01(x), y: clamp01(y) } } : m))}
        onNudge={(dx, dy) => edit((m) => (m.type === "radial" ? { ...m, center: { x: clamp01(m.center.x + dx), y: clamp01(m.center.y + dy) } } : m))} />
      <MaskHandle parent={parent} gesture={retouch.gesture} kind="radius" label={labels.handleRadiusX} at={{ x: clamp01(center.x + radiusX), y: center.y }} disabled={disabled}
        onMove={(x) => edit((m) => (m.type === "radial" ? { ...m, radiusX: clampRadius(Math.abs(x - m.center.x)) } : m))}
        onNudge={(dx) => edit((m) => (m.type === "radial" ? { ...m, radiusX: clampRadius(m.radiusX + dx) } : m))} />
      <MaskHandle parent={parent} gesture={retouch.gesture} kind="radius" label={labels.handleRadiusY} at={{ x: center.x, y: clamp01(center.y + radiusY) }} disabled={disabled}
        onMove={(_x, y) => edit((m) => (m.type === "radial" ? { ...m, radiusY: clampRadius(Math.abs(y - m.center.y)) } : m))}
        onNudge={(_dx, dy) => edit((m) => (m.type === "radial" ? { ...m, radiusY: clampRadius(m.radiusY + dy) } : m))} />
    </div>
  );
}
