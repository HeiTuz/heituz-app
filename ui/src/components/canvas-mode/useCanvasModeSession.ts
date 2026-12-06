import type { useCanvasAnnotations } from "../../hooks/useCanvasAnnotations";
import { useCallback, useEffect, type RefObject } from "react";
import {
  createCanvasVersion,
  deleteCanvasAnnotations,
  postEdit,
  recordCanvasAnnotationBake,
  revertCanvasAnnotations,
  saveCanvasAnnotations,
  updateCanvasVersion,
} from "../../lib/api";
import { renderMergedCanvasImage } from "../../lib/canvas/mergeRenderer";
import {
  blobToDataUrl,
  renderMaskFromBoxes,
} from "../../lib/canvas/maskRenderer";
import { buildMemoEditInstructions } from "../../lib/canvas/memoPrompt";
import {
  downloadCanvasBlob,
  exportCanvasAs,
  exportCanvasImage,
  makeCanvasExportFilename,
  type CanvasExportFormat,
} from "../../lib/canvas/exportRenderer";
import { objectKeyMatches } from "../../lib/canvas/objectKeys";
import { useAppStore } from "../../store/useAppStore";
import { useEditSession } from "../../store/storeEditSession";
import type { Format, GenerateItem, ImageModel, Moderation, Provider, Quality } from "../../types";
import type { ReasoningEffort } from "../../lib/reasoning";
import {
  loadCleanSourceDataUrl,
  responseToGenerateItem,
  withSourcePrompt,
} from "./canvasModeHelpers";

import { pendingCanvasConnection, saveOrReconnectCanvas } from "../../lib/canvasConnectionReceipt";

interface UseCanvasModeSessionArgs {
  canvasOpen: boolean;
  imageElementRef: RefObject<HTMLImageElement | null>;
  currentImage: GenerateItem | null;
  canvasDisplayImage: GenerateItem | null;
  canvasSourceImageRef: RefObject<GenerateItem | null>;
  lastMergedDataUrlRef: RefObject<string | null>;
  lastCleanDataUrlRef: RefObject<string | null>;
  canvasVersionItem: GenerateItem | null;
  annotations: ReturnType<typeof useCanvasAnnotations>;
  exportBackground: string;
  exportMatteColor: string;
  quality: Quality;
  format: Format;
  moderation: Moderation;
  provider: Provider;
  imageModel: ImageModel;
  reasoningEffort: ReasoningEffort | undefined;
  promptMode: "auto" | "direct";
  webSearchEnabled: boolean;
  getResolvedSize: () => string;
  setCanvasVersionItem: (item: GenerateItem | null) => void;
  setCanvasSaveState: (state: "idle" | "saving" | "saved" | "error" | "connection-error") => void;
  setIsApplying: (value: boolean) => void;
  setIsExporting: (value: boolean) => void;
  setIsEditingWithMask: (value: boolean) => void;
  setIsTransparencyRunning: (value: boolean) => void;
  applyMergedCanvasImage: (item: GenerateItem) => void;
  addGeneratedHistoryItem: (item: GenerateItem) => Promise<void> | void;
  attachCanvasVersionReference: (item: GenerateItem, overrideSource?: string) => Promise<void>;
  closeCanvas: () => void;
  resetCanvasSession: () => void;
  showToast: (message: string, error?: boolean) => void;
  t: (key: string) => string;
}

export function useCanvasModeSession({
  canvasOpen,
  imageElementRef,
  currentImage,
  canvasDisplayImage,
  canvasSourceImageRef,
  lastMergedDataUrlRef,
  lastCleanDataUrlRef,
  canvasVersionItem,
  annotations,
  exportBackground,
  exportMatteColor,
  quality,
  format,
  moderation,
  provider,
  imageModel,
  reasoningEffort,
  promptMode,
  webSearchEnabled,
  getResolvedSize,
  setCanvasVersionItem,
  setCanvasSaveState,
  setIsApplying,
  setIsExporting,
  setIsEditingWithMask,
  setIsTransparencyRunning,
  applyMergedCanvasImage,
  addGeneratedHistoryItem,
  attachCanvasVersionReference,
  closeCanvas,
  resetCanvasSession,
  showToast,
  t,
}: UseCanvasModeSessionArgs) {
  const imageToolModel = useAppStore((s) => s.imageToolModel);
  useEffect(() => {
    if (!canvasOpen || !currentImage?.filename) return;
    try {
      if (pendingCanvasConnection(currentImage.filename)) setCanvasSaveState("connection-error");
    } catch { setCanvasSaveState("error"); }
  }, [canvasOpen, currentImage?.filename, setCanvasSaveState]);
  const saveCanvasVersionAndUseReference = useCallback(async (): Promise<GenerateItem | null> => {
    if (!imageElementRef.current || !currentImage) return null;
    const source = canvasSourceImageRef.current ?? currentImage;
    if (!source?.filename) {
      showToast(t("canvas.version.failed"), true);
      return null;
    }
    setIsApplying(true);
    setCanvasSaveState("saving");
    try {
      const savedItem = await saveOrReconnectCanvas({
        sourceFilename: source.filename,
        save: async () => {
          const merged = await renderMergedCanvasImage({ imageElement: imageElementRef.current!,
            paths: annotations.paths, boxes: annotations.boxes, memos: annotations.memos });
          lastMergedDataUrlRef.current = merged.dataUrl;
          const result = canvasVersionItem?.filename
            ? await updateCanvasVersion(canvasVersionItem.filename, {
                image: merged.blob, sourceFilename: source.canvasSourceFilename ?? source.filename, prompt: source.prompt })
            : await createCanvasVersion({ sourceFilename: source.filename!, image: merged.blob, prompt: source.prompt });
          return { sourceFilename: source.filename!, item: result.item, snapshot: annotations.toPayload(),
            annotationOnly: !canvasVersionItem || Boolean(canvasVersionItem.annotationOnly), baked: false };
        },
        bake: async (receipt) => (await recordCanvasAnnotationBake(
          receipt.item.filename!, receipt.snapshot, receipt.annotationOnly)).item,
        connect: async (receipt) => {
          const item = withSourcePrompt(receipt.item, source);
          setCanvasVersionItem(item);
          applyMergedCanvasImage(item);
          const cleanDataUrl = await loadCleanSourceDataUrl(source);
          lastCleanDataUrlRef.current = cleanDataUrl;
          await attachCanvasVersionReference(item, cleanDataUrl);
          const memoInstructions = buildMemoEditInstructions(receipt.snapshot.memos);
          const chipId = `canvas-annotations:${source.canvasSourceFilename ?? source.filename}`;
          const { insertPromptToComposer, removeInsertedPromptFromComposer } = useAppStore.getState();
          removeInsertedPromptFromComposer(chipId);
          if (memoInstructions) insertPromptToComposer({ id: chipId,
            name: t("canvas.annotationInstructionsChip"), text: memoInstructions, placement: "after" });
          if (JSON.stringify(annotations.toLatestPayload()) === JSON.stringify(receipt.snapshot)) {
            await deleteCanvasAnnotations(source.filename!).catch(() => {});
          }
          // Keep edits made after this saved snapshot as a separate draft.
          annotations.resetLocal(receipt.snapshot);
        },
      });
      setCanvasSaveState("saved");
      showToast(t("canvas.version.saved"));
      return savedItem;
    } catch {
      let pending = null;
      try { pending = pendingCanvasConnection(source.filename); } catch { /* Corrupt receipts block saving. */ }
      setCanvasSaveState(pending ? "connection-error" : "error");
      showToast(t(pending ? "canvas.version.connectionFailed" : "canvas.version.failed"), true);
      return null;
    } finally {
      setIsApplying(false);
    }
  }, [
    annotations,
    applyMergedCanvasImage,
    attachCanvasVersionReference,
    canvasSourceImageRef,
    canvasVersionItem,
    currentImage,
    imageElementRef,
    lastMergedDataUrlRef,
    lastCleanDataUrlRef,
    setCanvasSaveState,
    setCanvasVersionItem,
    setIsApplying,
    showToast,
    t,
  ]);

  const handleApplyCanvas = async (): Promise<void> => {
    await saveCanvasVersionAndUseReference();
  };

  const handleRevertAnnotations = async (): Promise<void> => {
    if (!canvasVersionItem?.filename || !canvasVersionItem.annotationsBaked) return;
    if (!canvasVersionItem.annotationOnly && !window.confirm(t("canvas.revert.mixedConfirm"))) return;
    setIsApplying(true);
    setCanvasSaveState("saving");
    try {
      const result = await revertCanvasAnnotations(canvasVersionItem.filename);
      const source = canvasSourceImageRef.current ?? currentImage ?? canvasVersionItem;
      const revertedItem = withSourcePrompt(result.item, source);
      setCanvasVersionItem(revertedItem);
      applyMergedCanvasImage(revertedItem);
      lastMergedDataUrlRef.current = null;
      if (result.annotationOnly && result.snapshot) {
        annotations.load(result.snapshot);
        const sourceFilename = revertedItem.canvasSourceFilename ?? source.filename;
        if (sourceFilename) await saveCanvasAnnotations(sourceFilename, result.snapshot);
        showToast(t("canvas.revert.restored"));
      } else {
        annotations.resetLocal();
        showToast(t("canvas.revert.completed"));
      }
      setCanvasSaveState("saved");
    } catch {
      setCanvasSaveState("error");
      showToast(t("canvas.revert.failed"), true);
    } finally {
      setIsApplying(false);
    }
  };

  const handleCloseCanvas = async (): Promise<void> => {
    if (annotations.hasAnnotations || annotations.isDirty) {
      const saved = await saveCanvasVersionAndUseReference();
      if (!saved) return;
    }
    closeCanvas();
    resetCanvasSession();
  };

  const handleExportCanvas = async (format: CanvasExportFormat = "png"): Promise<void> => {
    if (!imageElementRef.current || !currentImage) return;
    setIsExporting(true);
    try {
      const matte = exportBackground === "matte";
      const blob = await exportCanvasAs(
        format,
        {
          imageElement: imageElementRef.current,
          paths: annotations.paths,
          boxes: annotations.boxes,
          memos: annotations.memos,
          background: matte
            ? { mode: "matte", color: exportMatteColor }
            : { mode: "alpha" },
        },
        { paths: annotations.paths, boxes: annotations.boxes, memos: annotations.memos },
      );
      downloadCanvasBlob(blob, makeCanvasExportFilename({ matte, format }));
    } catch {
      showToast(t("canvas.toolbar.exportFailed"), true);
    } finally {
      setIsExporting(false);
    }
  };

  const handleTraceCanvas = async (): Promise<void> => {
    if (!imageElementRef.current || !currentImage?.filename) return;
    setIsExporting(true);
    try {
      const matte = exportBackground === "matte";
      const blob = await exportCanvasImage({
        imageElement: imageElementRef.current,
        paths: annotations.paths,
        boxes: annotations.boxes,
        memos: annotations.memos,
        background: matte
          ? { mode: "matte", color: exportMatteColor }
          : { mode: "alpha" },
      });
      const { item: target } = await createCanvasVersion({
        sourceFilename: canvasSourceImageRef.current?.filename ?? currentImage.filename,
        image: blob,
        prompt: currentImage.prompt,
      });
      useAppStore.getState().setVectorizeTarget(target);
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : t("canvas.toolbar.tracePrepareFailed");
      showToast(message, true);
    } finally {
      setIsExporting(false);
    }
  };

  const handleEditWithMask = async (): Promise<void> => {
    if (!imageElementRef.current || !canvasDisplayImage || annotations.boxes.length === 0) return;
    const memoInstructions = buildMemoEditInstructions(annotations.memos);
    const basePrompt = (canvasDisplayImage.prompt ?? currentImage?.prompt ?? "").trim();
    const prompt = [basePrompt, memoInstructions].filter(Boolean).join("\n\n");
    if (!prompt.trim()) {
      showToast(t("canvas.toolbar.editMaskNeedsInstructions"), true);
      return;
    }
    setIsEditingWithMask(true);
    try {
      let editImage = lastCleanDataUrlRef.current;
      // The NovelAI lane is text-to-image only and answers NAI_EDIT_UNSUPPORTED,
      // so fail here with an explanation rather than after a round trip.
      if (provider === "nai") {
        showToast(t("toast.naiEditUnsupported"), true);
        return;
      }
      if (annotations.isDirty || annotations.hasAnnotations) {
        const saved = await saveCanvasVersionAndUseReference();
        if (!saved) return;
        editImage = lastCleanDataUrlRef.current;
      }
      if (!editImage) {
        editImage = await loadCleanSourceDataUrl(canvasSourceImageRef.current ?? canvasDisplayImage);
      }
      const selectedBoxes = annotations.boxes.filter((box: { id: string }) =>
        annotations.selectedIds.some((id: string) => objectKeyMatches(id, "box", box.id)),
      );
      const maskBlob = await renderMaskFromBoxes({
        imageElement: imageElementRef.current,
        boxes: selectedBoxes.length > 0 ? selectedBoxes : annotations.boxes,
      });
      const inheritedSize = canvasDisplayImage.size ?? currentImage?.size ?? null;
      const editSize = inheritedSize && /^\d+x\d+$/.test(inheritedSize) ? inheritedSize : getResolvedSize();
      const response = await postEdit({
        image: editImage,
        mask: await blobToDataUrl(maskBlob),
        prompt,
        quality,
        size: editSize,
        format,
        moderation,
        provider,
        n: 1,
        model: imageModel,
        ...(provider === "api" && imageToolModel ? { imageToolModel } : {}),
        reasoningEffort,
        mode: promptMode,
        webSearchEnabled,
      });
      const edited = responseToGenerateItem(response, prompt);
      await addGeneratedHistoryItem(edited);
      useEditSession.getState().retarget(edited); // the canvas goes on with the result made inside it
    } catch (err) {
      // An edit whose outcome is in doubt is a notice with "check again" (the server holds the same edit back), not an error.
      if (useAppStore.getState().noteClassicFailure(err, "")) return;
      const code = (err as { code?: string }).code;
      showToast(
        code === "EDIT_MASK_NOT_SUPPORTED"
          ? t("canvas.toolbar.editMaskUnsupported")
          : t("canvas.toolbar.editMaskFailed"),
        true,
      );
    } finally {
      setIsEditingWithMask(false);
    }
  };

  /**
   * One-click GPT i2i background transparency. Uses the validated prompt-nudge
   * path (forced background:"transparent" is rejected by the OAuth
   * gpt-image-2-codex variant with 400; "auto" + explicit instructions works —
   * devlog 260821 probe). The server verifies real pixel alpha on the result
   * and reports it as alphaVerified.
   */
  const handleGptTransparency = async (): Promise<void> => {
    if (!canvasDisplayImage && !currentImage) return;
    setIsTransparencyRunning(true);
    try {
      const source = canvasDisplayImage ?? canvasSourceImageRef.current ?? currentImage!;
      const editImage = await loadCleanSourceDataUrl(source.canvasVersion && !source.annotationsBaked
        ? { ...source, canvasSourceFilename: null } : source);
      const inheritedSize = canvasDisplayImage?.size ?? currentImage?.size ?? null;
      const editSize = inheritedSize && /^\d+x\d+$/.test(inheritedSize) ? inheritedSize : getResolvedSize();
      // Always route through the OAuth lane; the workspace provider/model may
      // be a non-GPT lane (Grok, Gemini...), so never forward its model id.
      const response = await postEdit({
        image: editImage,
        prompt:
          "Remove the background completely. Output a PNG with a fully transparent background (real alpha channel). Keep the subject pixel-identical — do not redraw, restyle, or crop the subject.",
        quality: "high",
        size: editSize,
        format,
        moderation,
        provider: "oauth" as Provider,
        n: 1,
        mode: "direct",
        webSearchEnabled: false,
      });
      const item = responseToGenerateItem(
        response,
        canvasDisplayImage?.prompt ?? currentImage?.prompt ?? "transparent background",
      );
      await addGeneratedHistoryItem(item);
      useEditSession.getState().retarget(item);
      showToast(
        item.alphaVerified
          ? t("canvas.toolbar.transparencyVerified")
          : item.alphaReason === "undetectable"
            ? t("canvas.toolbar.transparencyUnverifiable")
            : t("canvas.toolbar.transparencyNoAlpha"),
        !item.alphaVerified,
      );
    } catch (err) {
      if (useAppStore.getState().noteClassicFailure(err, "")) return;
      console.error("[canvas] gpt transparency failed", err);
      const code = (err as { code?: string }).code;
      showToast(
        code
          ? `${t("canvas.toolbar.transparencyFailed")} (${code})`
          : t("canvas.toolbar.transparencyFailed"),
        true,
      );
    } finally {
      setIsTransparencyRunning(false);
    }
  };

  return {
    saveCanvasVersionAndUseReference,
    handleApplyCanvas,
    handleRevertAnnotations,
    handleCloseCanvas,
    handleExportCanvas,
    handleTraceCanvas,
    handleEditWithMask,
    handleGptTransparency,
  };
}
