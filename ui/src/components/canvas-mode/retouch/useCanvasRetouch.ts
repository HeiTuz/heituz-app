import { useCallback, useEffect, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { useI18n } from "../../../i18n";
import { retouchLeaveDecision, runWithRetouchGuard } from "../../../lib/retouch/applyGuard";
import { neutralToWb, srgbToLinear, type Vec3 } from "../../../lib/retouch/colorMath";
import { bodyBoundaries } from "../../../lib/retouch/bodyWarp";
import type { BrushMode } from "../../../lib/retouch/brushWarp";
import { addPickedPoint, levelsFromPick } from "../../../lib/retouch/picks";
import {
  DEFAULT_RECIPE,
  isRecipeNeutral,
  resetRecipe as resetRecipeKeepingFace,
  withColor,
  type CurveChannel,
  type LevelsChannel,
  type RetouchRecipe,
} from "../../../lib/retouch/recipe";
import { CLIP_OFF } from "../../../lib/retouch/renderer";
import { skinActive } from "../../../lib/retouch/skinRecipe";
import type { DetectionResult } from "../../../lib/retouch/detectTypes";
import { bakeForDetector } from "../../../lib/retouch/bakedDetector";
import { buildSemanticSnapshot, type SemanticSource } from "../../../lib/retouch/semanticMask";
import { semanticApplyBlock } from "../../../lib/retouch/localRecipe";
import { localLabels } from "../../../i18n/retouchLocal";
import type { GenerateItem } from "../../../types";
import type { DiscardKind } from "../useDiscardConfirm";
import { useRetouchApply } from "./useRetouchApply";
import { useRetouchDetection } from "./useRetouchDetection";
import { useRetouchGpu } from "./useRetouchGpu";
import { useRetouchCompare } from "./useRetouchCompare";
import { useRetouchSkinTool } from "./useRetouchSkinTool";
import { useRetouchHistory } from "./useRetouchHistory";
import { useRetouchHistoryShortcuts } from "./useRetouchHistoryShortcuts";
import { withPoseBoundaries, withSemanticSnapshot } from "./retouchAutoFill";
import type { HslBand } from "../../../lib/retouch/gradeRecipe";
import type { FilterSelection } from "../../../lib/retouch/filterRecipe";

const POSE_KINDS = ["pose"] as const;
const FACE_KINDS = ["face", "pose", "segmentation"] as const;

export type PickMode = null | "wb" | "black" | "white" | "curve";
export type RetouchTab = "color" | "levels" | "curves" | "grade" | "filter" | "locals" | "portrait";

export interface UseCanvasRetouchArgs {
  /** True while the host screen (canvas mode, photo edit) is showing the image: the panel closes itself when it turns false. */
  active: boolean;
  /** Starts the panel already requested; the photo edit screen opens it from the first render. `active` must be true on that first render, or the mount-time close effect clears the request. */
  initialRequested?: boolean;
  /** True while a background cleanup preview is pending: retouch would bake it in by accident. */
  blocked: boolean;
  canvasZoom: number;
  currentImage: GenerateItem | null;
  canvasDisplayImage: GenerateItem | null;
  imageElementRef: RefObject<HTMLImageElement | null>;
  canvasSourceImageRef: RefObject<GenerateItem | null>;
  lastMergedDataUrlRef: RefObject<string | null>;
  setCanvasSaveState: (state: "idle" | "saving" | "saved" | "error") => void;
  setCanvasVersionItem: (item: GenerateItem | null) => void;
  applyMergedCanvasImage: (item: GenerateItem) => void;
  showToast: (message: string, error?: boolean) => void;
  t: (key: string) => string;
  /** The screen's own question "unapplied edits will be lost, go on?" (`useDiscardConfirm`): resolves with the user's answer. */
  askDiscard: (kind: DiscardKind) => Promise<boolean>;
}

export function imageKeyOf(image: GenerateItem | null): string {
  return `${image?.filename ?? image?.url ?? image?.image}:${image?.canvasMergedAt ?? ""}`;
}

interface PickArgs {
  levelsChannel: LevelsChannel;
  curveChannel: CurveChannel;
  sampleRaw: (nx: number, ny: number) => Vec3 | null;
  samplePreLut: (nx: number, ny: number) => Vec3 | null;
  setRecipe: Dispatch<SetStateAction<RetouchRecipe>>;
}

/** One-shot eyedroppers: white balance reads the untouched source, the others the pre-table image. */
function useRetouchPick({ levelsChannel, curveChannel, sampleRaw, samplePreLut, setRecipe }: PickArgs) {
  const [pickMode, setPickMode] = useState<PickMode>(null);
  const handlePick = useCallback((nx: number, ny: number) => {
    if (!pickMode) return;
    const pixel = pickMode === "wb" ? sampleRaw(nx, ny) : samplePreLut(nx, ny);
    setPickMode(null);
    if (!pixel) return;
    if (pickMode === "wb") {
      const wb = neutralToWb(pixel.map(srgbToLinear) as Vec3);
      setRecipe((current) => withColor(current, wb));
    } else if (pickMode === "curve") {
      setRecipe((current) => addPickedPoint(current, curveChannel, pixel));
    } else {
      setRecipe((current) => levelsFromPick(current, levelsChannel, pickMode, pixel));
    }
  }, [curveChannel, levelsChannel, pickMode, sampleRaw, samplePreLut, setRecipe]);
  return { pickMode, setPickMode, handlePick };
}

interface SessionEffectsArgs {
  open: boolean;
  active: boolean;
  blocked: boolean;
  tab: RetouchTab;
  imageKey: string;
  imageElementRef: RefObject<HTMLImageElement | null>;
  resetAll: () => void;
  close: () => void;
  setClipToggle: (mode: number) => void;
}

/** When the panel resets or closes itself: a new image, an inactive host screen, a cleanup preview, leaving the levels tab. */
function useRetouchSessionEffects({ open, active, blocked, tab, imageKey, imageElementRef, resetAll, close, setClipToggle }: SessionEffectsArgs) {
  useEffect(resetAll, [imageKey, resetAll]);
  useEffect(() => {
    if (!active) close();
  }, [active, close]);
  // A cleanup preview closes the panel for good: it must not pop back open when the cleanup ends.
  useEffect(() => {
    if (blocked) close();
  }, [blocked, close]);
  // The clipping view belongs to the levels tab.
  useEffect(() => {
    if (tab !== "levels") setClipToggle(CLIP_OFF);
  }, [tab, setClipToggle]);
  useEffect(() => {
    // On a phone the sheet covers the lower half of the page, so bring the image to the top first.
    if (open && window.matchMedia("(max-width: 800px)").matches) imageElementRef.current?.scrollIntoView({ block: "start" });
  }, [open, imageElementRef]);
}

export function useCanvasRetouch(args: UseCanvasRetouchArgs) {
  const { active, initialRequested = false, blocked, canvasZoom, canvasDisplayImage, imageElementRef, showToast, askDiscard } = args;
  const { locale, t } = useI18n();
  const [requested, setRequested] = useState(initialRequested);
  const history = useRetouchHistory(DEFAULT_RECIPE);
  const { recipe, setRecipe, amend } = history;
  const [tab, setTab] = useState<RetouchTab>("color");
  const [gradeRange, setGradeRange] = useState<HslBand | null>(null);
  const [filterLibrary, setFilterLibrary] = useState<Record<string, FilterSelection>>({});
  const [localId, setLocalId] = useState<string | null>(null);
  const [erase, setErase] = useState(false);
  const [maskSize, setMaskSize] = useState(10);
  const [maskHardness, setMaskHardness] = useState(50);
  const [maskOpacity, setMaskOpacity] = useState(100);
  const [brushMode, setBrushMode] = useState<BrushMode>("push");
  const [brushSize, setBrushSize] = useState(8);
  const [brushStrength, setBrushStrength] = useState(70);
  const [brushOpen, setBrushOpen] = useState(false);
  const [bodyOpen, setBodyOpen] = useState(false);
  const [levelsChannel, setLevelsChannel] = useState<LevelsChannel>("rgb");
  const [curveChannel, setCurveChannel] = useState<CurveChannel>("rgb");
  const skinTool = useRetouchSkinTool();
  const [landmarks, setLandmarks] = useState(false);
  const [clipToggle, setClipToggle] = useState(CLIP_OFF);
  const [clipDrag, setClipDrag] = useState<number | null>(null);
  const open = requested && active && !blocked;
  const imageKey = imageKeyOf(canvasDisplayImage);
  const wantsFaces = tab === "portrait" || tab === "locals";
  const [cachedFace, setCachedFace] = useState<{ key: string; result: DetectionResult } | null>(null);
  const [detectAttempt, setDetectAttempt] = useState(0);
  const detection = useRetouchDetection(open && wantsFaces && cachedFace?.key !== imageKey, imageKey, imageElementRef, wantsFaces ? FACE_KINDS : POSE_KINDS, detectAttempt);
  /** Detect again for this image: the remembered answer is dropped so the detection runs and its result is the one used. */
  const retryDetection = useCallback(() => {
    setCachedFace(null);
    setDetectAttempt((attempt) => attempt + 1);
  }, []);
  useEffect(() => {
    if (detection.result?.imageId === imageKey && detection.result.faces && detection.result.segmentation) {
      setCachedFace({ key: imageKey, result: detection.result });
    }
  }, [detection.result, imageKey]);
  useEffect(() => {
    if (!open) setCachedFace(null);
  }, [open]);
  const warpResult = detection.result?.imageId === imageKey && detection.result.faces && detection.result.segmentation ? detection.result
    : cachedFace?.key === imageKey && cachedFace.result.imageId === imageKey ? cachedFace.result : null;
  const semanticResult = detection.result?.imageId === imageKey ? detection.result
    : cachedFace?.key === imageKey && cachedFace.result.imageId === imageKey ? cachedFace.result : null;
  const semantic: SemanticSource = { status: semanticResult?.segmentation ? "ready" : detection.status, result: semanticResult };
  // Filled in by the screen, not by the user: no undo step (see amendRecipe).
  useEffect(() => {
    const snapshot = buildSemanticSnapshot(semanticResult);
    if (snapshot) amend((current) => withSemanticSnapshot(current, snapshot));
  }, [semanticResult, amend]);
  useEffect(() => {
    const pose = detection.result?.imageId === imageKey ? detection.result.poses?.[0] : null;
    const boundaries = pose ? bodyBoundaries(pose) : null;
    if (boundaries) amend((current) => withPoseBoundaries(current, boundaries));
  }, [detection.result, imageKey, amend]);
  const moveBoundary = useCallback((name: "neck" | "waist" | "feet", value: number) => {
    setRecipe((current) => {
      const { neck, waist, feet } = current.body;
      const min = name === "neck" ? 0.03 : name === "waist" ? neck + 0.05 : waist + 0.05;
      const max = name === "neck" ? waist - 0.05 : name === "waist" ? feet - 0.05 : 0.98;
      return { ...current, body: { ...current.body, [name]: Math.max(min, Math.min(max, value)), manual: true } };
    });
  }, [setRecipe]);

  const compare = useRetouchCompare(open);
  const gpu = useRetouchGpu({
    open, imageElementRef, imageKey, recipe: compare.showOriginal ? DEFAULT_RECIPE : recipe, detection: warpResult, zoom: canvasZoom,
    clip: clipDrag ?? clipToggle, wantHistogram: open && tab !== "portrait", skinTab: tab === "portrait", skinRecipe: recipe.skin,
    gradeRange: tab === "grade" && !compare.showOriginal ? gradeRange : null,
  });
  const pick = useRetouchPick({ levelsChannel, curveChannel, sampleRaw: gpu.sampleRaw, samplePreLut: gpu.samplePreLut, setRecipe });
  const { setPickMode } = pick;

  const resetControls = useCallback(() => {
    setPickMode(null);
    setClipToggle(CLIP_OFF);
    setGradeRange(null);
    setLocalId(null);
  }, [setPickMode]);
  /** A new image or a closed panel: the whole session starts over, including which face is selected. */
  const { clear: clearHistory, resetWith, undo, redo } = history;
  const resetAll = useCallback(() => {
    clearHistory(DEFAULT_RECIPE);
    resetControls();
  }, [clearHistory, resetControls]);
  /** The reset button: every value back to neutral, but the face the user is working on stays selected. */
  const resetByUser = useCallback(() => {
    resetWith(resetRecipeKeepingFace);
    resetControls();
  }, [resetWith, resetControls]);
  const resetSession = useCallback(() => {
    setRequested(false);
    resetAll();
  }, [resetAll]);
  useRetouchSessionEffects({ open, active, blocked, tab, imageKey, imageElementRef, resetAll, close: resetSession, setClipToggle });
  useRetouchHistoryShortcuts(open, { undo, redo });

  const { applying, apply, applied } = useRetouchApply({ ...args, renderFull: gpu.renderFull, retouchBake: bakeForDetector() });
  const neutral = isRecipeNeutral(recipe);
  const close = useCallback(async () => {
    if (await retouchLeaveDecision({ neutral, applying }, () => askDiscard("discardPhotoEdit"))) resetSession();
  }, [neutral, applying, resetSession, askDiscard]);
  const toggle = useCallback(() => (requested ? void close() : setRequested(true)), [close, requested]);
  const labels = localLabels(locale);
  const semanticBlock = semanticApplyBlock(recipe.locals, semantic);
  // Skin work is part of what is applied: a picture whose skin analysis has not arrived (or failed) would be saved without it.
  const skinBlock = skinActive(recipe.skin) ? (gpu.skinFailed ? "failed" : gpu.skinPending ? "loading" : null) : null;
  const guardedApply = useCallback(() => {
    if (skinBlock === "failed") {
      showToast(t("canvas.retouch.skinFailed"), true);
      return undefined;
    }
    if (skinBlock === "loading") return undefined;
    if (semanticBlock) {
      showToast(semanticBlock === "loading" ? labels.semanticLoading
        : semanticBlock === "failed" ? labels.semanticFailed : labels.semanticMissing, true);
      return undefined;
    }
    return apply();
  }, [skinBlock, semanticBlock, apply, showToast, labels, t]);
  /** Baking annotations reads the original image, so unapplied retouch edits would silently vanish: ask first. */
  const guardApply = useCallback((run: () => Promise<void>) => () => runWithRetouchGuard({
    retouchOpen: open, neutral, ask: () => askDiscard("discardRetouch"), run,
  }), [neutral, open, askDiscard]);

  return {
    open, requested, blocked, toggle, close, imageKey, status: gpu.status, tooLarge: gpu.tooLarge, canvasRef: gpu.canvasRef,
    histogram: gpu.histogram, detection: warpResult ? { status: "ready" as const, result: warpResult } : detection,
    recipe, setRecipe, resetByUser, gesture: history.gesture, undo, redo, canUndo: history.canUndo, canRedo: history.canRedo, neutral, guardApply,
    semantic,
    outputScale: gpu.outputScale, moveBoundary, skinPack: gpu.skinPack, skinFailed: gpu.skinFailed, retryDetection, skinWaiting: skinBlock === "loading", ...skinTool,
    tab, setTab, brushMode, setBrushMode, brushSize, setBrushSize, brushStrength, setBrushStrength,
    brushOpen, setBrushOpen: (value: boolean) => { if (value) setBrushMode("push"); setBrushOpen(value); }, bodyOpen, setBodyOpen,
    gradeRange, setGradeRange, localId, setLocalId, erase, setErase, maskSize, setMaskSize, maskHardness, setMaskHardness, maskOpacity, setMaskOpacity,
    filterLibrary, setFilterLibrary,
    levelsChannel, setLevelsChannel, curveChannel, setCurveChannel,
    pickMode: pick.pickMode, setPickMode, handlePick: pick.handlePick,
    ...compare, landmarks, setLandmarks, clipToggle, setClipToggle, setClipDrag, applying, apply: guardedApply, applied,
  };
}

export type RetouchController = ReturnType<typeof useCanvasRetouch>;
