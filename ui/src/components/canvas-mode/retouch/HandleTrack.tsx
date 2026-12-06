import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { trackPointerGesture, useRetouchGesture } from "./retouchGesture";

export interface TrackHandle {
  id: string;
  label: string;
  /** 0..1 along the track. */
  position: number;
  kind: "black" | "mid" | "white";
  valueText: string;
}

interface HandleTrackProps {
  handles: TrackHandle[];
  direction?: "up" | "down";
  disabled?: boolean;
  onMove: (id: string, position: number) => void;
  onGrab?: (id: string, altKey: boolean) => void;
  onRelease?: () => void;
}

const KEY_STEP = 1 / 255;

function keyTarget(handle: TrackHandle, event: KeyboardEvent): number | null {
  const step = (event.shiftKey ? 10 : 1) * KEY_STEP;
  const targets: Record<string, number> = {
    ArrowLeft: handle.position - step, ArrowDown: handle.position - step,
    ArrowRight: handle.position + step, ArrowUp: handle.position + step,
    Home: 0, End: 1,
  };
  return event.key in targets ? targets[event.key] : null;
}

interface ThumbProps {
  handle: TrackHandle;
  disabled?: boolean;
  positionOf: (event: PointerEvent) => number;
  onMove: HandleTrackProps["onMove"];
  onGrab?: HandleTrackProps["onGrab"];
  onRelease?: () => void;
}

function HandleThumb({ handle, disabled, positionOf, onMove, onGrab, onRelease }: ThumbProps) {
  const gesture = useRetouchGesture();
  return (
    <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={handle.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(handle.position * 100)}
      aria-valuetext={handle.valueText}
      aria-disabled={disabled}
      className={`canvas-retouch__handle canvas-retouch__handle--${handle.kind}`}
      style={{ left: `${handle.position * 100}%` }}
      onPointerDown={(event) => {
        if (disabled) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        trackPointerGesture(gesture);
        onGrab?.(handle.id, event.altKey);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) onMove(handle.id, positionOf(event));
      }}
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture(event.pointerId);
        onRelease?.();
      }}
      onPointerCancel={onRelease}
      onKeyDown={(event) => {
        const target = disabled ? null : keyTarget(handle, event);
        if (target === null) return;
        event.preventDefault();
        onMove(handle.id, target);
      }}
    />
  );
}

/** A row of draggable triangles (levels handles). Pointer and keyboard both report a 0..1 position. */
export function HandleTrack({ handles, direction = "up", disabled, onMove, onGrab, onRelease }: HandleTrackProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const positionOf = (event: PointerEvent): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  };
  return (
    <div ref={trackRef} className={`canvas-retouch__track canvas-retouch__track--${direction}`}>
      {handles.map((handle) => (
        <HandleThumb key={handle.id} handle={handle} disabled={disabled} positionOf={positionOf} onMove={onMove} onGrab={onGrab} onRelease={onRelease} />
      ))}
    </div>
  );
}
