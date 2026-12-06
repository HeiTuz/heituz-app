export type SliderGesture = {
  startX: number;
  startY: number;
  startValue: number;
  origin: "thumb" | "track";
  phase: "pending" | "dragging" | "cancelled";
};

export function startsOnSliderThumb(x: number, center: number, radius = 12): boolean {
  return Math.abs(x - center) <= radius;
}

type SliderGestureActions = {
  begin: () => void;
  set: (value: number) => void;
  commit: (value: number) => void;
  valueAt: (x: number) => number;
  slop?: number;
};

export function startSliderGesture(x: number, y: number, value: number, onThumb: boolean): SliderGesture {
  return { startX: x, startY: y, startValue: value, origin: onThumb ? "thumb" : "track", phase: "pending" };
}

/** Touch slop keeps a vertical list scroll from being mistaken for slider input. */
export function moveSliderGesture(
  gesture: SliderGesture, x: number, y: number, actions: SliderGestureActions,
): SliderGesture {
  if (gesture.phase !== "pending" && gesture.phase !== "dragging") return gesture;
  const dx = x - gesture.startX;
  const dy = y - gesture.startY;
  const slop = actions.slop ?? 8;
  if (gesture.phase === "pending") {
    if (Math.max(Math.abs(dx), Math.abs(dy)) < slop) return gesture;
    if (Math.abs(dy) >= Math.abs(dx)) return { ...gesture, phase: "cancelled" };
    if (gesture.origin !== "thumb") return { ...gesture, phase: "cancelled" };
    actions.begin();
    gesture = { ...gesture, phase: "dragging" };
  }
  actions.set(actions.valueAt(x));
  return gesture;
}

export function releaseSliderGesture(
  gesture: SliderGesture, x: number, y: number, actions: SliderGestureActions,
): SliderGesture {
  if (gesture.phase === "cancelled") return gesture;
  const moved = Math.max(Math.abs(x - gesture.startX), Math.abs(y - gesture.startY));
  if (gesture.phase === "pending" && (gesture.origin !== "track" || moved >= (actions.slop ?? 8))) return gesture;
  const value = actions.valueAt(x);
  if (gesture.phase === "pending") {
    actions.begin();
  }
  actions.set(value);
  actions.commit(value);
  return { ...gesture, phase: "cancelled" };
}

export function cancelSliderGesture(gesture: SliderGesture, actions: Pick<SliderGestureActions, "set">): SliderGesture {
  if (gesture.phase === "dragging") actions.set(gesture.startValue);
  return { ...gesture, phase: "cancelled" };
}

export function canYieldSliderGesture(gesture: SliderGesture): boolean {
  return gesture.phase !== "dragging";
}
