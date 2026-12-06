import { useState, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { exportImageToComfy } from "../../lib/api";
import { continueFromItemAsUrl } from "../../lib/continueFromItem";
import { confirmPermanentDelete, revokePermanentDeleteGrant } from "../../lib/permanentDeleteConfirm";
import { confirmReplaceDraft } from "../../lib/resultReference";
import { copyResultImage, copyResultText, resultMediaSource } from "../../lib/resultMediaActions";
import { extractFirstFrame, extractMidFrame, isVideoItem } from "../../lib/videoMedia";
import { requestPromptFocus } from "../../store/promptFocus";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { Button, type MenuItem } from "../ui";
import { GrokReferenceEditDialog } from "./GrokReferenceEdit";
import { useVideoWork, type VideoWork } from "./useVideoWork";

/**
 * What a result can do that the dictionary does not name (plan 2.4 lists sixteen actions; these are the rest the result menu has always had): copy
 * the first or middle frame of a clip, copy the prompt, continue from the provider's own URL, continue or edit a video, send the file to ComfyUI,
 * delete it for good, and the Grok reference edit. They sit under the dictionary's items in the same menu, and a request that is running stays
 * visible in the row (`pending`) while the menu is closed.
 */
export interface ResultExtras {
  readonly items: MenuItem[];
  readonly pending: ReactNode;
  readonly dialogs: ReactNode;
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;
const PROVIDER_URL_TTL_MS = 3_600_000;

const toastOf = (): ((message: string, isError?: boolean) => void) => useAppStore.getState().showToast;

async function copyFrame(item: GenerateItem, extract: (src: string) => Promise<string>, t: Translate): Promise<void> {
  await copyResultImage(() => extract(resultMediaSource(item)), () => toastOf()(t("toast.frameCopied")), () => toastOf()(t("toast.copyFailed"), true));
}

async function copyPrompt(item: GenerateItem, t: Translate): Promise<void> {
  if (!item.prompt) return;
  await copyResultText(item.prompt, () => toastOf()(t("toast.promptCopied")), () => toastOf()(t("clipboard.writeFailed"), true));
}

/** Continue from the provider's own URL (an hour at most): asks before replacing a draft, then fills the form. */
async function continueAsUrl(item: GenerateItem, t: Translate): Promise<void> {
  if (!await confirmReplaceDraft(item)) return;
  try {
    await continueFromItemAsUrl(item);
  } catch {
    toastOf()(t("toast.forkFailed"), true);
    return;
  }
  requestPromptFocus();
  toastOf()(t("toast.continueAsUrlStarted"));
}

/** The words for why an export to ComfyUI failed, one literal key per kind of failure. */
function comfyFailure(code: string | undefined, t: Translate): string {
  if (code === "COMFY_URL_NOT_LOCAL") return t("toast.comfyExportInvalidUrl");
  if (code === "COMFY_IMAGE_INVALID") return t("toast.comfyExportInvalidImage");
  if (code === "COMFY_IMAGE_NOT_FOUND") return t("toast.comfyExportImageNotFound");
  return t("toast.comfyExportFailed");
}

async function sendToComfy(item: GenerateItem, t: Translate): Promise<void> {
  try {
    const result = await exportImageToComfy({ filename: item.filename! });
    toastOf()(t("toast.comfyExported", { filename: result.uploadedFilename }));
  } catch (error) {
    toastOf()(comfyFailure(error instanceof Error ? (error as Error & { code?: string }).code : undefined, t), true);
  }
}

/** The app's own question first (Cancel is the default); the store then skips the browser's. */
async function deleteForGood(item: GenerateItem, afterFocus: (() => void) | undefined): Promise<void> {
  const filename = item.filename;
  try {
    if (filename && !await confirmPermanentDelete(filename)) return;
    await useAppStore.getState().permanentlyDeleteHistoryItemByClick(item);
  } finally {
    if (filename) revokePermanentDeleteGrant(filename);
    afterFocus?.();
  }
}

function videoItems(item: GenerateItem, work: VideoWork, t: Translate): MenuItem[] {
  if (!isVideoItem(item) || !item.filename) return [];
  const label = (state: string, idle: string): string => state === "pending" ? t("inflight.streaming") : state === "error" ? t("gallery.retry") : idle;
  return [
    { id: "copyFirstFrame", label: t("result.copyFirstFrame"), onSelect: () => void copyFrame(item, extractFirstFrame, t) },
    { id: "copyMidFrame", label: t("result.copyMidFrame"), onSelect: () => void copyFrame(item, extractMidFrame, t) },
    { id: "extend", label: label(work.extendState, t("result.extend")), ...(work.extendState === "tracking-expired" ? { description: t("toast.jobTrackingTimeout") } : {}),
      disabled: work.extendState === "pending" || work.extendState === "tracking-expired", onSelect: work.extend },
    { id: "editVideo", label: label(work.editState, t("result.editVideo")), disabled: work.editState === "pending", onSelect: work.editVideo },
  ];
}

export function useResultExtras(item: GenerateItem | null, opts: { keepExtensionInLibrary: boolean; onAfterDeleteFocus?: (() => void) | undefined }): ResultExtras {
  const { t } = useI18n();
  const work = useVideoWork(item, opts.keepExtensionInLibrary);
  const [comfyBusy, setComfyBusy] = useState(false);
  const [grokOpen, setGrokOpen] = useState(false);
  if (!item) return { items: [], pending: null, dialogs: null };
  const video = isVideoItem(item);
  const grok = item.provider === "grok" || item.provider === "grok-api";
  const urlAlive = grok && !video && Boolean(item.providerUrl && item.createdAt && Date.now() - item.createdAt < PROVIDER_URL_TTL_MS);
  const items: MenuItem[] = [
    ...(item.prompt ? [{ id: "copyPrompt", label: t("result.copyPrompt"), onSelect: () => void copyPrompt(item, t) }] : []),
    ...videoItems(item, work, t),
    ...(urlAlive ? [{ id: "continueAsUrl", label: t("result.continueAsUrl"), onSelect: () => void continueAsUrl(item, t) }] : []),
    ...(grok && !video ? [{ id: "grokEdit", label: t("grokEdit.title"), onSelect: () => setGrokOpen(true) }] : []),
    ...(item.filename ? [
      { id: "comfy", label: t("result.sendToComfyUI"), disabled: comfyBusy,
        onSelect: () => { setComfyBusy(true); void sendToComfy(item, t).finally(() => setComfyBusy(false)); } },
      { id: "permanentDelete", label: t("result.permanentDelete"), destructive: true, onSelect: () => void deleteForGood(item, opts.onAfterDeleteFocus) },
    ] : []),
  ];
  const pending = (
    <>
      {work.extendState === "pending" ? <Pending label={`${t("result.extend")} · ${t("inflight.streaming")}`} cancel={work.cancelExtend} t={t} /> : null}
      {work.editState === "pending" ? <Pending label={`${t("result.editVideo")} · ${t("inflight.streaming")}`} cancel={work.cancelEdit} t={t} /> : null}
    </>
  );
  return { items, pending, dialogs: <GrokReferenceEditDialog item={item} open={grokOpen} onClose={() => setGrokOpen(false)} /> };
}

/** A running video request stays in the row with its cancel button while the menu that started it is closed. Only its words are the status; the button is beside them. */
function Pending({ label, cancel, t }: { label: string; cancel: () => void; t: Translate }) {
  return (
    <span className="result-actions__pending">
      <span role="status">{label}</span>
      <Button size="sm" onClick={cancel}>{t("common.cancel")}</Button>
    </span>
  );
}
