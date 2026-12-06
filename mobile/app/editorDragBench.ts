import { useEffect, useRef, type RefObject } from "react";
import type { EditValues } from "./editModel";
import { finishSliderSample, observeSliderMove } from "./editorDragProbe";
import { groupsByPanel, withValue, type Panel } from "./EditorFields";

export type EditorDragBenchTarget = "color" | "warp" | "both";

export type EditorDragBenchDriver = {
  photoReady: boolean;
  waiting: boolean;
  hasFaces: boolean;
  selected: number;
  setPanel: (panel: Panel) => void;
  selectField: (panel: Panel, key: string) => void;
  begin: () => void;
  setLive: (edit: EditValues) => void;
  commit: (next: EditValues, previous?: EditValues) => void;
  cancel: () => void;
  resetNeutral: () => void;
  setThumbValue: (value: number | null) => void;
  getStartEdit: () => EditValues;
};

type DragSpec = { kind: "color" | "warp"; panel: Panel; key: string; label: string; values: number[] };
type BenchState = { cancelled: boolean; timer: ReturnType<typeof setTimeout> | null; rafId: number | null };

const BENCH_ROUNDS = 3;
const INITIAL_DELAY_MS = 450;
const RESET_DELAY_MS = 150;
const SETTLE_MS = 450;

export function editorDragBenchTarget(): EditorDragBenchTarget | null {
  if (process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT !== "1") return null;
  const mode = process.env.EXPO_PUBLIC_HEITUZ_EDITOR_DRAG_BENCH;
  return mode === "color" || mode === "warp" || mode === "both" ? mode : null;
}

function interpolateSequence(waypoints: readonly number[], stepsPerSegment: number): number[] {
  const out: number[] = [];
  for (let s = 0; s + 1 < waypoints.length; s += 1) {
    const from = waypoints[s], to = waypoints[s + 1];
    for (let i = 1; i <= stepsPerSegment; i += 1) {
      out.push(Math.round(from + (to - from) * (i / stepsPerSegment)));
    }
  }
  return out;
}

function fieldLabel(panel: Panel, key: string, fallback: string): string {
  for (const group of groupsByPanel[panel]) {
    const found = group.fields.find((field) => field.key === key);
    if (found) return found.label;
  }
  return fallback;
}

function buildSpecs(target: EditorDragBenchTarget, hasFaces: boolean): { specs: DragSpec[]; skippedWarp: boolean } {
  const specs: DragSpec[] = [];
  if (target === "color" || target === "both") {
    specs.push({
      kind: "color", panel: "color", key: "brightness",
      label: fieldLabel("color", "brightness", "밝기"),
      values: interpolateSequence([0, 25, -15, 10], 20),
    });
  }
  const wantsWarp = target === "warp" || target === "both";
  if (wantsWarp && hasFaces) {
    specs.push({
      kind: "warp", panel: "face", key: "faceWidth",
      label: fieldLabel("face", "faceWidth", "얼굴 너비"),
      values: interpolateSequence([0, 30, -20, 15], 20),
    });
  }
  return { specs, skippedWarp: wantsWarp && !hasFaces };
}

function scheduleNextFrame(state: BenchState, fn: () => void) {
  if (state.cancelled || typeof requestAnimationFrame !== "function") return;
  state.rafId = requestAnimationFrame(() => {
    state.rafId = null;
    if (!state.cancelled) fn();
  });
}

function driveSpecRound(
  driverRef: RefObject<EditorDragBenchDriver>,
  spec: DragSpec,
  state: BenchState,
  onRoundDone: () => void,
) {
  if (state.cancelled) return;
  const driver = driverRef.current;
  driver.begin();
  let step = 0;
  let lastEdit = driver.getStartEdit();
  const tick = () => {
    if (state.cancelled) return;
    const current = driverRef.current;
    if (step < spec.values.length) {
      const value = spec.values[step++];
      lastEdit = withValue(current.getStartEdit(), spec.panel, current.selected, spec.key, value, "both");
      current.setThumbValue(value);
      current.setLive(lastEdit);
      observeSliderMove(spec.label, value);
      scheduleNextFrame(state, tick);
      return;
    }
    finishSliderSample();
    current.setThumbValue(null);
    current.commit(lastEdit, current.getStartEdit());
    state.timer = setTimeout(onRoundDone, SETTLE_MS);
  };
  scheduleNextFrame(state, tick);
}

function runQueue(
  driverRef: RefObject<EditorDragBenchDriver>,
  queue: readonly DragSpec[],
  index: number,
  state: BenchState,
  onComplete: () => void,
) {
  if (state.cancelled) return;
  if (index >= queue.length) { onComplete(); return; }
  const spec = queue[index];
  const driver = driverRef.current;
  driver.setPanel(spec.panel);
  driver.selectField(spec.panel, spec.key);
  driver.resetNeutral();
  state.timer = setTimeout(() => {
    driveSpecRound(driverRef, spec, state, () => runQueue(driverRef, queue, index + 1, state, onComplete));
  }, RESET_DELAY_MS);
}

function cleanupBench(state: BenchState, driver: EditorDragBenchDriver) {
  state.cancelled = true;
  if (state.timer !== null) clearTimeout(state.timer);
  if (state.rafId !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(state.rafId);
  finishSliderSample();
  driver.setThumbValue(null);
  driver.cancel();
}

export function useEditorDragBench(driver: EditorDragBenchDriver) {
  const target = editorDragBenchTarget();
  const driverRef = useRef(driver);
  driverRef.current = driver;
  const doneRef = useRef(false);
  const ready = target !== null && driver.photoReady && (target === "color" || !driver.waiting);
  useEffect(() => {
    if (!target || !ready || doneRef.current) return;
    const { specs, skippedWarp } = buildSpecs(target, driverRef.current.hasFaces);
    if (specs.length === 0) {
      doneRef.current = true;
      console.info("HeiTuzEditorDragBenchDone", JSON.stringify({ target, rounds: BENCH_ROUNDS, specs: [], skippedWarp }));
      return;
    }
    const queue = specs.flatMap((spec) => Array.from({ length: BENCH_ROUNDS }, () => spec));
    const state: BenchState = { cancelled: false, timer: null, rafId: null };
    state.timer = setTimeout(() => {
      runQueue(driverRef, queue, 0, state, () => {
        doneRef.current = true;
        console.info("HeiTuzEditorDragBenchDone", JSON.stringify({
          target, rounds: BENCH_ROUNDS, specs: specs.map((s) => s.kind), skippedWarp,
        }));
      });
    }, INITIAL_DELAY_MS);
    return () => cleanupBench(state, driverRef.current);
  }, [target, ready]);
}
