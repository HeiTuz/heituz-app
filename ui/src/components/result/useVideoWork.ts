import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "../../i18n";
import { handleError } from "../../lib/errorHandler";
import { resolveErrorSpec } from "../../lib/errorCodes";
import { videoExtensionOwner } from "../../lib/videoExtendStream";
import { postVideoEdit } from "../../lib/videoEditRequest";
import { toVideoHistoryItem } from "../../lib/videoHistoryItem";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";

export type VideoWorkState = "idle" | "pending" | "error" | "tracking-expired";

export interface VideoWork {
  readonly extendState: VideoWorkState;
  readonly editState: "idle" | "pending" | "error";
  readonly extend: () => void;
  readonly cancelExtend: () => void;
  readonly editVideo: () => void;
  readonly cancelEdit: () => void;
}

/**
 * What a video result can still be asked to do after it is made: continue it from its last frame (tracked across screens by
 * `videoExtensionOwner`) and edit it from a sentence (one call, kept here). Both cost the provider's usage and run only from a press.
 * `keepExtensionInLibrary`: for a host that unmounts these actions while the user stays on the library (a panel that folds), a running
 * extension goes on; only leaving the library ends the view.
 */
export function useVideoWork(item: GenerateItem | null, keepExtensionInLibrary: boolean): VideoWork {
  const { t } = useI18n();
  const extendUi = useSyncExternalStore(videoExtensionOwner.subscribe, videoExtensionOwner.getSnapshot);
  const [editState, setEditState] = useState<VideoWork["editState"]>("idle");
  const editAbort = useRef<AbortController | null>(null);
  const source = item?.filename ?? null;

  useEffect(() => () => {
    if (keepExtensionInLibrary && useAppStore.getState().uiMode === "library") return;
    videoExtensionOwner.releaseView();
  }, [keepExtensionInLibrary]);
  useEffect(() => { videoExtensionOwner.select(source); }, [source]);

  const extendState: VideoWorkState = extendUi.status === "pending" || extendUi.source === source ? extendUi.status : "idle";

  const extend = (): void => {
    if (!item?.filename || extendState === "pending" || extendState === "tracking-expired") return;
    void runExtend(item, t);
  };
  const editVideo = (): void => {
    if (!item?.filename || editState === "pending") return;
    const instruction = window.prompt(t("result.editVideoPrompt"))?.trim();
    if (instruction) void runEdit(item, instruction, editAbort, setEditState, t);
  };
  return { extendState, editState, extend, cancelExtend: () => videoExtensionOwner.cancel(), editVideo, cancelEdit: () => editAbort.current?.abort() };
}

type Translate = (key: string) => string;

async function runExtend(item: GenerateItem, t: Translate): Promise<void> {
  const showToast = useAppStore.getState().showToast;
  try {
    const work = videoExtensionOwner.start({
      requestId: `vext_${crypto.randomUUID()}`,
      sourceVideoId: item.filename!,
      prompt: item.prompt?.trim() || undefined,
      provider: item.provider === "grok-api" ? "grok-api" : "grok",
      model: item.model ?? undefined,
    });
    if (!work) return;
    const done = await work;
    useAppStore.getState().addHistoryItem(toVideoHistoryItem(done, item));
    showToast(t("toast.animateDone"));
  } catch (error) {
    const canceled = error instanceof DOMException && error.name === "AbortError";
    const code = resolveErrorSpec(error).code;
    if (code === "JOB_TRACKING_TIMEOUT" || code === "LAN_TOKEN_REQUIRED") handleError(error, useAppStore.getState());
    else if (!canceled) showToast(error instanceof Error ? error.message : t("toast.animateFailed"), true);
  }
}

/**
 * Real video-to-video, distinct from extend's last-frame continuation. grok-imagine-video only: 1.5 answers 400 for edits, and passing the
 * source clip's own model would send exactly the one that fails.
 */
async function runEdit(
  item: GenerateItem, instruction: string, abort: { current: AbortController | null },
  setState: (state: VideoWork["editState"]) => void, t: Translate,
): Promise<void> {
  const showToast = useAppStore.getState().showToast;
  const controller = new AbortController();
  abort.current = controller;
  setState("pending");
  try {
    const done = await postVideoEdit({ videoUrl: item.filename!, prompt: instruction, model: "grok-imagine-video" }, controller.signal);
    useAppStore.getState().addHistoryItem({
      ...item, image: done.url, url: done.url, filename: done.filename, mediaType: "video",
      prompt: instruction, userPrompt: instruction, model: done.model || "grok-imagine-video", format: "mp4",
    });
    setState("idle");
    showToast(t("toast.animateDone"));
  } catch (error) {
    const canceled = error instanceof DOMException && error.name === "AbortError";
    setState(canceled ? "idle" : "error");
    if (!canceled) showToast(error instanceof Error ? error.message : t("toast.animateFailed"), true);
  } finally {
    if (abort.current === controller) abort.current = null;
  }
}
