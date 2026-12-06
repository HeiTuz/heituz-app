import { type SkRuntimeEffect } from "@shopify/react-native-skia";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View } from "react-native";
import { COLOR_PLAIN_SKSL, colorRuntimeEffect, type ColorSliderValues } from "../modules/render/color";
import { useAppDialog, useDialogVisible } from "./AppDialog";
import { observeCaptureTraffic } from "./captureTrafficProbe";
import { emptyHistory, recordEdit, redoEdit, undoEdit, withoutShapeHistory, type History } from "./editHistory";
import { editedSince, hasEdits, neutralEdit, renderedEdit, type EditValues } from "./editModel";
import { useEditorDragBench } from "./editorDragBench";
import type { Panel } from "./EditorFields";
import { EditorKeyBridge } from "./editorKeyView";
import { EditorPanel } from "./EditorPanel";
import { EditorStage } from "./EditorStage";
import { createStageController, type StageController } from "./editorStageController";
import { useReplay } from "./editorReplay";
import { raceDetection, settleDetection, type DetectErrorKey, type DetectOutcome } from "./detectOutcome";
import { saveEditLink } from "./editSave";
import { dragEdge, settleEdge } from "./settleEdge";
import type { EditLink, ReopenNotice } from "./editStore";
import type { EditorPhoto as Photo } from "./firstFlow";
import { useLocale } from "./i18n";
import { IconButton } from "./icons";
import { detectPhoto, disposePreview, openPhoto, releasePhoto, renderPhoto, renderPreview, savePhoto, type PreviewOutput } from "./photoEngine";
import { whileReadingPhoto } from "./photoInputLifetime";
import { createPreviewScheduler } from "./previewScheduler";
import { Banner } from "./shell";
import { space, touchMin, useAppLayout, usePalette } from "./theme";

type OpenPhoto = Awaited<ReturnType<typeof openPhoto>>;
type Detection = Awaited<ReturnType<typeof detectPhoto>>;
type Props = {
  photo: Photo;
  onCancel: () => void;
  onSaved: (path: string, generated: boolean, edit?: EditLink) => void;
  backRef?: { current: (() => void) | null };
};
export type UsePhoto = ReturnType<typeof usePhoto>;
export type UseEdits = ReturnType<typeof useEdits>;
/** 얼굴 검출을 기다리는 최대 시간. 실측한 값이 아니라 "끝이 있다"를 보장하는 상한이다. */
const detectDeadlineMs = 30_000;

/** 원본을 못 열면(잘린 사본 등) 대신 열 사진이 있을 때 그것으로 연다. */
async function openWithFallback(path: string, fallback?: string) {
  try {
    return { photo: await whileReadingPhoto(path, () => openPhoto(path)), read: path, fellBack: false };
  } catch (error) {
    if (!fallback) throw error;
    return { photo: await whileReadingPhoto(fallback, () => openPhoto(fallback)), read: fallback, fellBack: true };
  }
}

function usePhoto(path: string, fallback?: string) {
  const { t } = useLocale();
  const [photo, setPhoto] = useState<OpenPhoto | null>(null);
  const [fellBack, setFellBack] = useState(false);
  const [detection, setDetection] = useState<Detection | null>(null);
  const [errorKey, setErrorKey] = useState<DetectErrorKey | null>(null);
  const [waiting, setWaiting] = useState(true);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    let active = true;
    let opened: OpenPhoto | undefined;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const after = (ms: number) => new Promise<void>((resolve) => { timers.push(setTimeout(resolve, ms)); });
    const run = async (): Promise<DetectOutcome<Detection> | null> => {
      const result = await openWithFallback(path, fallback);
      opened = result.photo;
      if (!active) { releasePhoto(opened); return null; }
      setPhoto(opened);
      setFellBack(result.fellBack);
      const delay = __DEV__ ? Number(process.env.EXPO_PUBLIC_HEITUZ_EDITOR_DELAY_MS) : 0;
      const source = opened;
      // 검출이 끝나지 않아도 정한 시간이 지나면 기다림을 푼다. 아니면 색만 바꾼 편집도 저장할 수 없다.
      const [outcome] = await Promise.all([
        raceDetection(whileReadingPhoto(result.read, () => detectPhoto(source)), after(detectDeadlineMs)),
        delay > 0 ? after(Math.min(delay, 60000)) : undefined,
      ]);
      return outcome;
    };
    void run().catch((): DetectOutcome<Detection> | null => opened ? { kind: "failed" } : null).then((outcome) => {
      if (!active) return;
      const settled = settleDetection(outcome);
      setDetection(settled.detection);
      setErrorKey(settled.errorKey);
      setWaiting(settled.waiting);
    });
    return () => {
      active = false;
      timers.forEach(clearTimeout);
      if (opened) {
        const pending = opened;
        void queue.current.finally(() => releasePhoto(pending));
      }
    };
  }, [path, fallback]);
  return { photo, detection, fellBack, waiting, error: errorKey ? t(errorKey) : "", queue };
}

/** 사진 칸의 화면 픽셀 크기. 칸이 배치될 때마다 EditorStage가 채운다. */
type StagePxRef = { current: { width: number; height: number } | null };
type PreviewRequest = { edit: EditValues; selected: number; detection: Detection | null; dragging: boolean };
type Scheduler = ReturnType<typeof createPreviewScheduler<PreviewRequest, PreviewOutput>>;

function isDirectMode(edit: EditValues, colorEffect: SkRuntimeEffect | null): boolean {
  return Boolean(colorEffect) && !hasEdits({ ...edit, color: neutralEdit.color });
}

function useColorCoalescer(stageController: StageController, directActiveRef: { current: boolean }) {
  const rafRef = useRef<number | null>(null);
  const pendingRef = useRef<ColorSliderValues | null>(null);
  const cancel = useCallback(() => {
    if (rafRef.current !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    pendingRef.current = null;
  }, []);
  const schedule = useCallback((color: ColorSliderValues) => {
    pendingRef.current = color;
    if (rafRef.current !== null || typeof requestAnimationFrame !== "function") return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const next = pendingRef.current;
      pendingRef.current = null;
      if (next && directActiveRef.current) stageController.setDirectColor(next);
    });
  }, [stageController, directActiveRef]);
  useEffect(() => cancel, [cancel]);
  return { schedule, cancel };
}

function createPhotoScheduler(
  photo: OpenPhoto, queue: UsePhoto["queue"], stageController: StageController,
  directActiveRef: { current: boolean }, setHasError: React.Dispatch<React.SetStateAction<boolean>>,
  isActive: () => boolean, stagePx: StagePxRef,
): Scheduler {
  return createPreviewScheduler({
    scheduleFrame: (draw) => {
      const frame = requestAnimationFrame(draw);
      return () => cancelAnimationFrame(frame);
    },
    render: ({ edit, selected, detection, dragging }: PreviewRequest): Promise<PreviewOutput> => {
      const task = queue.current.then((): Promise<PreviewOutput> | PreviewOutput => {
        if (!isActive() || directActiveRef.current) return { kind: "image", image: photo.source };
        if (!hasEdits(edit)) return { kind: "image", image: photo.source };
        // 드래그 중에는 프레임 시간을 위해 작게, 손을 뗀 뒤 한 번은 화면에 앉는 크기로 그린다.
        const edge = dragging ? dragEdge : settleEdge({ width: photo.source.width(), height: photo.source.height() }, stagePx.current);
        return renderPreview(photo, edit, selected, detection, edge, { dragging });
      });
      queue.current = task.catch(() => undefined);
      return task;
    },
    publish: (result) => {
      if (!isActive() || directActiveRef.current) { disposePreview(photo, result); return; }
      stageController.setPreview(result);
      setHasError((prev) => prev ? false : prev);
    },
    discard: (result) => disposePreview(photo, result),
    reportError: () => {
      if (directActiveRef.current) return;
      stageController.setPreview(null);
      setHasError(true);
    },
    setDrawing: (drawing) => stageController.setDrawing(drawing),
  });
}

function useStageScheduler(
  photo: OpenPhoto | null, queue: UsePhoto["queue"], stageController: StageController,
  directActiveRef: { current: boolean }, setHasError: React.Dispatch<React.SetStateAction<boolean>>, stagePx: StagePxRef,
) {
  const schedulerRef = useRef<Scheduler | null>(null);
  useEffect(() => {
    setHasError(false);
    if (!photo) return;
    let active = true;
    const preview = createPhotoScheduler(photo, queue, stageController, directActiveRef, setHasError, () => active, stagePx);
    schedulerRef.current = preview;
    return () => {
      active = false;
      schedulerRef.current = null;
      preview.dispose();
      stageController.dispose();
    };
  }, [photo, queue, stageController, directActiveRef, setHasError, stagePx]);
  return schedulerRef;
}

function useStagePipeline(
  edit: EditValues, commitTick: number, selected: number, state: UsePhoto, colorEffect: SkRuntimeEffect | null, stagePx: StagePxRef,
) {
  const { t } = useLocale();
  const { photo, detection, queue } = state;
  const [hasError, setHasError] = useState(false);
  const directActiveRef = useRef(isDirectMode(edit, colorEffect));
  const stageController = useMemo(
    () => createStageController((output) => { if (photo) disposePreview(photo, output); }),
    [photo],
  );
  const schedulerRef = useStageScheduler(photo, queue, stageController, directActiveRef, setHasError, stagePx);
  const coalescer = useColorCoalescer(stageController, directActiveRef);

  const applyEdit = useCallback((next: EditValues, dragging: boolean, coalesceDirect: boolean) => {
    const direct = isDirectMode(next, colorEffect);
    directActiveRef.current = direct;
    stageController.setDragging(dragging);
    if (direct) {
      schedulerRef.current?.cancel();
      setHasError((prev) => prev ? false : prev);
      if (coalesceDirect) coalescer.schedule(next.color);
      else { coalescer.cancel(); stageController.setDirectColor(next.color); }
      return;
    }
    coalescer.cancel();
    if (photo) schedulerRef.current?.submit({ edit: next, selected, detection, dragging });
  }, [colorEffect, stageController, schedulerRef, coalescer, photo, selected, detection]);

  useEffect(() => {
    if (photo) applyEdit(edit, false, false);
  }, [edit, commitTick, selected, detection, photo, applyEdit]);

  return {
    stageController,
    error: photo && hasError ? t("editor.renderFallback") : "",
    onBeginDrag: () => stageController.setDragging(true),
    onLiveEdit: (next: EditValues) => applyEdit(next, true, true),
    onCancelLive: (start: EditValues) => applyEdit(start, false, false),
  };
}

type EditHooks = { onBegin: () => void; onLive: (edit: EditValues) => void; onCancel: (edit: EditValues) => void };

function useEditHistory(
  edit: EditValues, update: (next: EditValues) => void,
  syncRefs: (next: EditValues) => void, isDragging: () => boolean,
) {
  const [history, setHistory] = useState<History>(emptyHistory);
  const record = useCallback((next: EditValues, previous: EditValues) => {
    setHistory((stack) => recordEdit(stack, next, previous));
  }, []);
  const step = (move: typeof undoEdit) => {
    const moved = isDragging() ? null : move(history, edit);
    if (!moved) return;
    syncRefs(moved.target);
    update(moved.target);
    setHistory(moved.history);
  };
  const dropShape = useCallback(() => setHistory(withoutShapeHistory), []);
  return {
    record, undo: () => step(undoEdit), redo: () => step(redoEdit), dropShape,
    canUndo: history.past.length > 0, canRedo: history.future.length > 0,
  };
}

function useEdits(hooksRef: { current: EditHooks }) {
  const [edit, update] = useState<EditValues>(neutralEdit);
  const [commitTick, setCommitTick] = useState(0);
  // 다시 연 보정본은 되살린 값이 기준이다. 기준과 같으면 바꾼 게 없는 것으로 본다.
  const [baseline, setBaseline] = useState<EditValues | null>(null);
  const gesture = useRef(edit);
  const liveEdit = useRef(edit);
  const dragging = useRef(false);
  const bindSlider = useRef<((step: 1 | -1) => void) | null>(null);
  const bindBenchSlider = useRef<((value: number | null) => void) | null>(null);
  const bindBenchField = useRef<((panel: Panel, key: string) => void) | null>(null);
  const isDragging = useCallback(() => dragging.current, []);
  const syncRefs = useCallback((target: EditValues) => { liveEdit.current = target; gesture.current = target; }, []);
  const history = useEditHistory(edit, update, syncRefs, isDragging);
  const begin = useCallback(() => {
    gesture.current = liveEdit.current;
    dragging.current = true;
    hooksRef.current.onBegin();
  }, [hooksRef]);
  const setLive = useCallback((next: EditValues) => {
    liveEdit.current = next;
    hooksRef.current.onLive(next);
  }, [hooksRef]);
  const cancel = useCallback(() => {
    if (!dragging.current) return;
    dragging.current = false;
    liveEdit.current = gesture.current;
    hooksRef.current.onCancel(gesture.current);
  }, [hooksRef]);
  const commit = useCallback((next: EditValues, previous = liveEdit.current) => {
    dragging.current = false;
    syncRefs(next);
    update(next);
    setCommitTick((tick) => tick + 1);
    history.record(next, previous);
  }, [syncRefs, history]);
  /** 저장된 값을 되살린다. 되돌리기 기록에 남기지 않고, base(기본은 next 자신)를 바꾸지 않은 상태의 기준으로 삼는다. */
  const restore = useCallback((next: EditValues, base: EditValues = next) => {
    syncRefs(next);
    update(next);
    setCommitTick((tick) => tick + 1);
    setBaseline(base);
  }, [syncRefs]);
  const dirty = editedSince(edit, baseline);
  return {
    edit, dirty, baseline, commitTick, begin, setLive, cancel, commit, restore, ...history, gesture, liveEdit,
    isDragging, bindSlider, bindBenchSlider, bindBenchField,
  };
}

function useSaveEdit(
  opened: ReturnType<typeof usePhoto>, edit: EditValues, selected: number,
  input: Photo, isDragging: () => boolean, onSaved: Props["onSaved"],
) {
  const dialog = useAppDialog();
  const { t } = useLocale();
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const save = async () => {
    // 검출이 끝나기 전에 그리면 얼굴·피부·체형이 빠진 PNG에 레시피만 값을 갖게 된다.
    if (!opened.photo || opened.waiting || saving || busy.current || isDragging()) return;
    const source = opened.photo;
    busy.current = true;
    setSaving(true);
    try {
      await opened.queue.current;
      const drawn = renderedEdit(edit, opened.waiting, opened.detection?.info.faces ?? null);
      const image = await renderPhoto(source, drawn, selected, opened.detection, Infinity);
      const ai = input.generated === true || source.generated;
      try {
        const path = await savePhoto(image, ai);
        // 원본을 못 열어 결과 사진으로 대신 열었으면 그 결과 사진이 새 원본이다. 옛 원본 링크를 붙이지 않는다.
        const photo = opened.fellBack ? { ...input, path: input.fallbackPath ?? input.path, source: undefined, assetId: undefined } : input;
        const link = await saveEditLink({ photo, opened: source, detection: opened.detection, edit: drawn, selected, resultPath: path });
        onSaved(path, ai, link);
      } finally { if (image !== source.source) image.dispose(); }
    } catch {
      dialog({ title: t("editor.saveFailedTitle"), message: t("editor.saveFailedMsg") });
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  return { save, saving };
}

function ReopenBanner({ notice }: { notice: ReopenNotice }) {
  const { t } = useLocale();
  const message = t(`reopen.${notice}`);
  // accessibilityLiveRegion은 Android 전용이라 iOS VoiceOver는 안내가 바뀌어도 읽지 않는다. Android는 Banner의 live region이 읽는다.
  useEffect(() => { if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(message); }, [message]);
  return <View style={styles.notice}><Banner tone="info" message={message} /></View>;
}

function EditorHeader({ saving, canSave, changes, onCancel, onSave }: {
  saving: boolean; canSave: boolean; changes: UseEdits; onCancel: () => void; onSave: () => void;
}) {
  const palette = usePalette();
  const { t } = useLocale();
  return <View style={[styles.header, { borderBottomColor: palette.border }]}>
    <IconButton name="x" label={t("common.cancel")} kind="text" disabled={saving} onPress={onCancel} />
    <View style={styles.row}>
      <IconButton name="arrow-u-up-left" label={t("editor.undo")} kind="text" disabled={!changes.canUndo || saving}
        onPress={changes.undo} />
      <IconButton name="arrow-u-up-right" label={t("editor.redo")} kind="text" disabled={!changes.canRedo || saving}
        onPress={changes.redo} />
    </View>
    <IconButton name="floppy-disk" label={t("common.save")} kind="primary" disabled={!canSave} onPress={onSave} />
  </View>;
}

function useLeaveHandler(
  saving: boolean, waiting: boolean, changes: UseEdits, save: () => Promise<void>, onCancel: () => void,
) {
  const dialog = useAppDialog();
  const { t } = useLocale();
  return () => {
    if (saving || changes.isDragging()) return;
    if (!changes.dirty) return onCancel();
    // 검출을 기다리는 동안은 저장이 막혀 있으니 "저장하고 나가기"를 두지 않는다(눌러도 아무 일이 없다).
    dialog({ title: t("editor.leaveTitle"), actions: [
      ...(waiting ? [] : [{ label: t("editor.saveAndLeave"), kind: "primary" as const, onPress: () => void save() }]),
      { label: t("editor.discardAndLeave"), onPress: onCancel },
      { label: t("editor.keepEditing"), kind: "text" },
    ] });
  };
}

function useEditorBackRef(backRef: Props["backRef"], onBack: () => void) {
  const ref = useRef(onBack);
  ref.current = onBack;
  useEffect(() => {
    if (!backRef) return;
    backRef.current = () => ref.current();
    return () => { backRef.current = null; };
  }, [backRef]);
}

export function EditorScreen({ photo: input, onCancel, onSaved, backRef }: Props) {
  useEffect(() => observeCaptureTraffic("Editor"), []);
  const palette = usePalette();
  const dialogVisible = useDialogVisible();
  const loaded = usePhoto(input.path, input.replay ? input.fallbackPath : undefined);
  const hooksRef = useRef<EditHooks>({ onBegin: () => undefined, onLive: () => undefined, onCancel: () => undefined });
  const changes = useEdits(hooksRef);
  const { edit, commitTick } = changes;
  const [panel, setPanel] = useState<Panel>("color");
  const [selected, select] = useState(0);
  const { notice, checking } = useReplay(input, loaded, changes, select);
  // 다시 연 보정본의 패킷 비교가 끝나기 전에는 검출을 기다리는 것처럼 저장을 막는다.
  const opened = checking ? { ...loaded, waiting: true } : loaded;
  const colorEffect = useMemo(() => colorRuntimeEffect(COLOR_PLAIN_SKSL), []);
  const stagePx: StagePxRef = useRef(null);
  const onLayoutPx = useCallback((size: { width: number; height: number }) => { stagePx.current = size; }, []);
  const pipeline = useStagePipeline(edit, commitTick, selected, opened, colorEffect, stagePx);
  hooksRef.current = { onBegin: pipeline.onBeginDrag, onLive: pipeline.onLiveEdit, onCancel: pipeline.onCancelLive };
  const { save, saving } = useSaveEdit(opened, edit, selected, input, changes.isDragging, onSaved);
  useEditorDragBench({
    photoReady: Boolean(opened.photo), waiting: opened.waiting, hasFaces: (opened.detection?.info.faces ?? 0) > 0,
    selected, setPanel, selectField: (p, key) => changes.bindBenchField.current?.(p, key),
    begin: changes.begin, setLive: changes.setLive, commit: changes.commit, cancel: changes.cancel,
    resetNeutral: () => { if (hasEdits(changes.liveEdit.current)) changes.commit(neutralEdit, changes.liveEdit.current); },
    setThumbValue: (value) => changes.bindBenchSlider.current?.(value),
    getStartEdit: () => changes.gesture.current,
  });
  const returnToSource = useLeaveHandler(saving, opened.waiting, changes, save, onCancel);
  useEditorBackRef(backRef, returnToSource);
  const [bounds, setBounds] = useState<{ width: number; height: number }>();
  const layout = useAppLayout(bounds);
  return <View testID="S4" style={[styles.screen, { backgroundColor: palette.background }]}>
    <EditorKeyBridge changes={changes} enabled={Boolean(opened.photo) && !saving && !dialogVisible} />
    <EditorHeader saving={saving} canSave={changes.dirty && Boolean(opened.photo) && !opened.waiting && !saving && !pipeline.error}
      changes={changes} onCancel={returnToSource} onSave={() => void save()} />
    {notice && <ReopenBanner notice={notice} />}
    <View onLayout={(event) => setBounds(event.nativeEvent.layout)}
      style={[styles.editorBody, { flexDirection: layout.editorSideBySide ? "row" : "column" }]}>
      <EditorStage source={opened.photo?.source} controller={pipeline.stageController} colorEffect={colorEffect}
        saving={saving} photoReady={!!opened.error || !!opened.photo} editTick={commitTick}
        onLayoutPx={onLayoutPx} />
      <EditorPanel panel={panel} setPanel={setPanel} selected={selected} select={select} opened={opened}
        changes={changes} saving={saving} renderError={pipeline.error}
        sideWidth={layout.editorSideBySide ? layout.editorPanelWidth : undefined} />
    </View>
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  editorBody: { flex: 1 },
  notice: { paddingHorizontal: space.md, paddingTop: space.sm },
  header: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    minHeight: touchMin + space.md + 4, paddingHorizontal: space.md, paddingVertical: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  row: { flexDirection: "row", alignItems: "center", gap: space.xs },
});
