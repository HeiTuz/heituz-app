import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { fineDragValue, keyboardDelta, snapToStep } from "../../../lib/retouch/sliderMath";
import { trackPointerGesture, useRetouchGesture } from "./retouchGesture";

interface FineRangeProps {
  id: string;
  className?: string;
  min: number;
  max: number;
  /** Resolution of a plain drag. */
  step: number;
  /** One arrow key press; defaults to step. Alt steps by step, Shift by ten key steps. */
  keyStep?: number;
  /** Where a double click returns to. */
  neutral: number;
  value: number;
  disabled?: boolean;
  title: string;
  describedBy?: string;
  onChange: (value: number) => void;
}

interface Drag { x: number; start: number; width: number }

/** Range input with a slowed-down drag (hold Shift), arrow key steps, Escape to undo a fine drag and double click to reset. */
export function FineRange({ id, className, min, max, step, keyStep = step, neutral, value, disabled, title, describedBy, onChange }: FineRangeProps) {
  const drag = useRef<Drag | null>(null);
  const gesture = useRetouchGesture();
  const down = (event: PointerEvent<HTMLInputElement>) => {
    // Every change between pressing and lifting is one undo step, plain drag or Shift fine drag alike.
    if (!disabled && event.button === 0) trackPointerGesture(gesture);
    if (!event.shiftKey || disabled || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, start: value, width: event.currentTarget.getBoundingClientRect().width };
  };
  const release = (event: PointerEvent<HTMLInputElement>) => {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLInputElement>) => {
    if (!drag.current) return;
    if (event.buttons === 0) {
      release(event);
      return;
    }
    const d = drag.current;
    onChange(fineDragValue(d.start, event.clientX - d.x, d.width, min, max, step));
  };
  const lost = () => {
    drag.current = null;
  };
  const key = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape" && drag.current) {
      event.stopPropagation();
      onChange(drag.current.start);
      drag.current = null;
      return;
    }
    const delta = keyboardDelta(event.key, { shift: event.shiftKey, alt: event.altKey }, step, keyStep);
    if (delta === null) return;
    event.preventDefault();
    onChange(snapToStep(value + delta, min, max, step));
  };
  return (
    <input id={id} type="range" className={className} min={min} max={max} step={step} value={value} disabled={disabled}
      title={title} aria-describedby={describedBy}
      onChange={(event) => onChange(Number(event.currentTarget.value))} onDoubleClick={() => onChange(neutral)}
      onPointerDown={down} onPointerMove={move} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={lost} onKeyDown={key} />
  );
}
