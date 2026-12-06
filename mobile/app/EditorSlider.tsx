import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { finishSliderSample, observeSliderMove } from "./editorDragProbe";
import { Pressable, Text, View } from "react-native";
import { IconButton } from "./icons";
import { useLocale, type AppLocale } from "./i18n";
import { fontSize, radius, space, touchMin, usePalette } from "./theme";
import { canYieldSliderGesture, cancelSliderGesture, moveSliderGesture, releaseSliderGesture,
  startSliderGesture, startsOnSliderThumb, type SliderGesture } from "./sliderGesture";

const TRACK_PAD = 14;
const THUMB_GRAB_RADIUS = 28;
/** 버튼과 VoiceOver 증감이 같이 쓰는 한 번의 이동 폭. */
const STEP = 5;

const STEP_LABELS: Record<AppLocale, { dec: string; inc: string }> = {
  en: { dec: "Decrease", inc: "Increase" },
  ko: { dec: "줄이기", inc: "늘리기" },
  ja: { dec: "下げる", inc: "上げる" },
  es: { dec: "Reducir", inc: "Aumentar" },
  ar: { dec: "تقليل", inc: "زيادة" },
};

function formatStepLabel(locale: AppLocale, label: string, verb: string): string {
  return locale === "ko" || locale === "ja" ? `${label} ${verb}` : `${verb} ${label}`;
}

type Props = {
  label: string;
  value: number;
  minimum?: number;
  maximum?: number;
  /** 숫자를 눌러 초기화할 때 돌아갈 값(기본 0). */
  neutral?: number;
  disabled?: boolean;
  isDragging?: () => boolean;
  bindBench?: { current: ((value: number | null) => void) | null };
  trailing?: ReactNode;
  set: (value: number) => void;
  begin: () => void;
  commit: (value: number) => void;
  cancel: () => void;
};

function SliderValueControls({ label, value, minimum, maximum, neutral = 0, disabled, isDragging, trailing, begin, commit }:
  Omit<Props, "set" | "cancel" | "bindBench">) {
  const palette = usePalette();
  const { locale, t } = useLocale();
  const stepLabels = STEP_LABELS[locale];
  const blocked = () => Boolean(disabled || isDragging?.());
  const adjust = (step: number) => {
    if (!blocked()) adjustSlider(value, step, minimum ?? -100, maximum ?? 100, begin, commit);
  };
  return <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
    <Text style={{ flex: 1, minWidth: 0, color: palette.text, fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.35), includeFontPadding: false }}>{label}</Text>
    {trailing}
    <IconButton name="minus" label={formatStepLabel(locale, label, stepLabels.dec)} kind="text" disabled={disabled || value <= (minimum ?? -100)}
      onPress={() => adjust(-STEP)} />
    <Pressable disabled={disabled} onPress={() => { if (!blocked()) { begin(); commit(neutral); } }} accessibilityRole="button"
      accessibilityLabel={`${t("editor.resetField", { label })} (${value})`}
      style={{ minHeight: touchMin, minWidth: 40, justifyContent: "center", alignItems: "center" }}>
      <Text style={{ color: palette.text, fontVariant: ["tabular-nums"], fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.35), includeFontPadding: false }}>{value}</Text>
    </Pressable>
    <IconButton name="plus" label={formatStepLabel(locale, label, stepLabels.inc)} kind="text" disabled={disabled || value >= (maximum ?? 100)}
      onPress={() => adjust(STEP)} />
  </View>;
}

export function adjustSlider(value: number, step: number, minimum: number, maximum: number, begin: () => void, commit: Props["commit"]) {
  begin();
  commit(Math.min(maximum, Math.max(minimum, value + step)));
}

function sliderGeometry(value: number, minimum: number, maximum: number, width: number) {
  const span = maximum - minimum;
  const pct = (value - minimum) / span * 100;
  const zeroPct = (0 - minimum) / span * 100;
  const valueAt = (x: number) => Math.round(minimum + span * Math.min(1, Math.max(0, x / width)));
  const isThumb = (x: number) => startsOnSliderThumb(x, (value - minimum) / span * width, THUMB_GRAB_RADIUS);
  return { pct, zeroPct, valueAt, isThumb };
}

const EDITOR_RULER_TICKS = Array.from({ length: 29 }, (_, i) => i);

function SliderMarks({ minimum, pct, zeroPct, palette }: {
  minimum: number; pct: number; zeroPct: number; palette: ReturnType<typeof usePalette>;
}) {
  const startPct = minimum < 0 ? Math.min(zeroPct, pct) : 0;
  const spanPct = minimum < 0 ? Math.abs(pct - zeroPct) : pct;
  return <>
    <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
      {EDITOR_RULER_TICKS.map((tick) => (
        <View key={tick} style={{
          width: 1.5,
          height: tick % 7 === 0 ? 14 : 8,
          borderRadius: 1,
          backgroundColor: tick % 7 === 0 ? palette.textSecondary : palette.border,
        }} />
      ))}
    </View>
    <View pointerEvents="none" style={{ position: "absolute", left: `${startPct}%`, width: `${spanPct}%`, height: 2.5, borderRadius: radius.pill, backgroundColor: palette.accent }} />
    {minimum < 0 && <View pointerEvents="none"
      style={{ position: "absolute", left: `${zeroPct}%`, marginLeft: -1, width: 2, height: 18, borderRadius: 1, backgroundColor: palette.text }} />}
    <View pointerEvents="none" style={{
      position: "absolute", left: `${pct}%`, marginLeft: -11, width: 22, height: 22, borderRadius: 11,
      backgroundColor: palette.surface, borderWidth: 2, borderColor: palette.accent,
    }} />
  </>;
}

function useSliderDragState(
  cancel: () => void,
  bindBench?: Props["bindBench"],
) {
  const [dragValue, setDragValue] = useState<number | null>(null);
  const gesture = useRef<SliderGesture | null>(null);
  const lastDragValue = useRef<number | null>(null);
  const cancelOnGrant = useRef(cancel);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => {
    if (!bindBench) return;
    bindBench.current = (next) => { if (mounted.current) setDragValue(next); };
    return () => { bindBench.current = null; };
  }, [bindBench]);
  const terminate = useCallback(() => {
    finishSliderSample();
    const current = gesture.current;
    gesture.current = null;
    lastDragValue.current = null;
    if (mounted.current) setDragValue(null);
    if (current) cancelSliderGesture(current, { set: cancelOnGrant.current });
  }, []);
  useLayoutEffect(() => terminate, [terminate]);
  return { dragValue, setDragValue, gesture, lastDragValue, cancelOnGrant, terminate };
}

function sliderActions(
  state: ReturnType<typeof useSliderDragState>,
  valueAt: (x: number) => number,
  begin: () => void,
  set: (value: number) => void,
  commit: (value: number) => void,
) {
  return {
    begin,
    set: (next: number) => {
      if (state.lastDragValue.current === next) return;
      state.lastDragValue.current = next;
      state.setDragValue(next);
      set(next);
    },
    commit: (next: number) => {
      state.lastDragValue.current = null;
      state.setDragValue(null);
      commit(next);
    },
    valueAt,
  };
}

export function EditorSlider({
  label, value, minimum = -100, maximum = 100, neutral, disabled, isDragging, bindBench, trailing, set, begin, commit, cancel,
}: Props) {
  const palette = usePalette();
  const [width, setWidth] = useState(1);
  const state = useSliderDragState(cancel, bindBench);
  const displayed = state.dragValue ?? value;
  const blocked = () => Boolean(disabled || isDragging?.());
  const { pct, zeroPct, valueAt, isThumb } = sliderGeometry(displayed, minimum, maximum, width);
  const actions = sliderActions(state, valueAt, begin, set, commit);
  const trackX = (x: number) => x - TRACK_PAD;
  return <View style={{ opacity: disabled ? 0.5 : 1 }}>
    <SliderValueControls {...{ label, value: displayed, minimum, maximum, neutral, disabled, isDragging, trailing, begin, commit }} />
    <View accessible accessibilityRole="adjustable" accessibilityLabel={label}
      accessibilityValue={{ min: minimum, max: maximum, now: displayed, text: String(displayed) }} accessibilityState={{ disabled }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => {
        if (!blocked()) adjustSlider(displayed, event.nativeEvent.actionName === "increment" ? STEP : -STEP, minimum, maximum, begin, commit);
      }}
      onStartShouldSetResponder={() => !blocked()}
      onResponderTerminationRequest={() => state.gesture.current ? canYieldSliderGesture(state.gesture.current) : true}
      onResponderGrant={(event) => {
        state.cancelOnGrant.current = cancel;
        state.lastDragValue.current = null;
        const x = trackX(event.nativeEvent.locationX);
        state.gesture.current = startSliderGesture(x, event.nativeEvent.locationY, value, isThumb(x));
      }}
      onResponderMove={(event) => {
        if (!state.gesture.current) return;
        const x = trackX(event.nativeEvent.locationX);
        state.gesture.current = moveSliderGesture(state.gesture.current, x, event.nativeEvent.locationY, actions);
        if (state.gesture.current.phase === "dragging") observeSliderMove(label, valueAt(x));
      }}
      onResponderRelease={(event) => {
        finishSliderSample();
        const current = state.gesture.current;
        state.gesture.current = null;
        if (current) releaseSliderGesture(current, trackX(event.nativeEvent.locationX), event.nativeEvent.locationY, actions);
      }}
      onResponderTerminate={state.terminate}
      style={{ justifyContent: "center", minHeight: touchMin, paddingHorizontal: TRACK_PAD }}>
      <View pointerEvents="none" onLayout={(event) => setWidth(Math.max(1, event.nativeEvent.layout.width))}
        style={{ height: 24, justifyContent: "center" }}>
        <SliderMarks minimum={minimum} pct={pct} zeroPct={zeroPct} palette={palette} />
      </View>
    </View>
  </View>;
}
