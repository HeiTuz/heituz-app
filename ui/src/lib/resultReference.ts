import { useAppStore } from "../store/useAppStore";
import { compressReferenceSource } from "../store/storeHelpers";
import { resolveModelReferenceSrc } from "../store/storeReferenceImpl";
import { t } from "../i18n";
import type { GenerateItem } from "../types";
import { getResultBySha } from "./api-results";
import { askConfirm } from "./confirmQueue";
import { isVideoItem, extractLastFrame } from "./videoMedia";

/**
 * Putting a stored result into the reference tray: the one place that decides whether it fits, loads it, and checks that the
 * draft did not change while it loaded. "Add as reference" and a result dragged into the composer add to what the tray holds;
 * "start from this result" (`continueFromItem`) replaces it, after `confirmReplaceDraft` when there is a draft to lose. Both
 * refuse when the tray cannot take the result, and neither changes anything until the image is ready.
 */

export type ReferenceMode = "append" | "replace";
export type ReferenceOutcome = "added" | "full" | "changed" | "unusable";

export type ReferenceSource = Pick<GenerateItem, "image"> & Partial<Pick<GenerateItem, "url" | "filename" | "canvasSourceFilename" | "canvasVersion">>;
export const REFERENCE_TRAY_FULL = "Reference tray cannot accept this result";
export const REFERENCE_DRAFT_CHANGED = "The draft changed while loading the result";
export const REFERENCE_NOT_ATTACHABLE = "Result is not an attachable image";

type AppSnapshot = ReturnType<typeof useAppStore.getState>;

/** Whether the tray has a free slot for one more image: replacing keeps only the elements, adding keeps everything. */
export function trayHasRoom(mode: ReferenceMode): boolean {
  const state = useAppStore.getState();
  const kept = mode === "replace" ? state.trayItems.filter((entry) => entry.kind !== "attachment").length : state.trayItems.length;
  return kept < state.activeReferenceLimit();
}

/** Something the user can lose or that the result's load would overwrite changed since `before`. */
export function draftChanged(before: AppSnapshot): boolean {
  const now = useAppStore.getState();
  return now.prompt !== before.prompt || now.trayItems !== before.trayItems || now.insertedPrompts !== before.insertedPrompts
    || now.currentImage !== before.currentImage || now.uiMode !== before.uiMode
    || now.provider !== before.provider || now.imageModel !== before.imageModel
    || now.videoModelSelected !== before.videoModelSelected;
}

async function prepare(item: ReferenceSource, isVideo: boolean): Promise<string> {
  const source = item as GenerateItem;
  return isVideo ? extractLastFrame(item.url || item.image)
    : compressReferenceSource(resolveModelReferenceSrc(source), source.canvasSourceFilename || item.filename || "reference.png");
}

/** The image data of a result, once it fits and the draft is still what it was. Throws (and changes nothing) otherwise. */
export async function loadResultAttachment(item: ReferenceSource, mode: ReferenceMode): Promise<{ dataUrl: string; isVideo: boolean }> {
  const before = useAppStore.getState();
  const isVideo = isVideoItem(item as Pick<GenerateItem, "filename" | "url" | "image">);
  if (!trayHasRoom(mode)) throw new Error(REFERENCE_TRAY_FULL);
  const dataUrl = await prepare(item, isVideo);
  if (draftChanged(before)) throw new Error(REFERENCE_DRAFT_CHANGED);
  if (!trayHasRoom(mode) || !/^data:image\/(?:png|jpeg|webp);base64,/i.test(dataUrl)) throw new Error(REFERENCE_NOT_ATTACHABLE);
  return { dataUrl, isVideo };
}

const MIME = /^data:(image\/(?:png|jpeg|webp));/i;

async function addToTray(dataUrl: string, filename: string | undefined): Promise<boolean> {
  const mimeType = MIME.exec(dataUrl)?.[1]?.toLowerCase() as "image/png" | "image/jpeg" | "image/webp" | undefined;
  if (!mimeType) return false;
  const added = await useAppStore.getState().addTrayAttachments([{ dataUrl, mimeType, origin: "result", ...(filename ? { resultFilename: filename } : {}) }]);
  return added.length > 0;
}

/** A draft worth asking about: a prompt the user wrote, or an image they attached. */
const hasDraft = (state: AppSnapshot): boolean => state.prompt.trim() !== "" || state.trayItems.some((entry) => entry.kind === "attachment");

function report(outcome: ReferenceOutcome): void {
  const show = useAppStore.getState().showToast;
  if (outcome === "added") show(t("chain.refAdded"));
  else if (outcome === "full") show(t("toast.refSlotFull"), true);
  else if (outcome === "changed" || outcome === "unusable") show(t("chain.refFailed"), true);
}

/** What starting from a result would replace: asked about when there is a draft, answered yes at once when there is none. */
export async function confirmReplaceDraft(item: Pick<GenerateItem, "image"> & Partial<Pick<GenerateItem, "userPrompt" | "prompt">>): Promise<boolean> {
  if (!hasDraft(useAppStore.getState())) return true;
  return askConfirm({ variant: "notice", kind: "replaceDraft", count: 1, prompt: item.userPrompt ?? item.prompt ?? "", settings: [] });
}

/** Adds a result to the references the tray holds (the button, the details dialog, a drag). Reports its outcome as a toast. */
export async function addResultReference(item: ReferenceSource): Promise<ReferenceOutcome> {
  let outcome: ReferenceOutcome = "added";
  try {
    const { dataUrl } = await loadResultAttachment(item, "append");
    if (!await addToTray(dataUrl, item.filename)) outcome = "full";
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    outcome = message === REFERENCE_TRAY_FULL ? "full" : message === REFERENCE_DRAFT_CHANGED ? "changed" : "unusable";
  }
  report(outcome);
  return outcome;
}

/**
 * Restores stored results (by content hash) as references, replacing the tray's images. Everything is read first; the tray is
 * touched only when at least one image is ready and the draft is still what it was, so a result the library no longer holds (or a
 * draft that changed while the images loaded) leaves the user's references as they are. `gone`: results the library no longer
 * holds or that could not be added. `changed`: the draft changed meanwhile, so nothing was done.
 */
export async function restoreResultReferences(hashes: readonly string[]): Promise<{ added: number; gone: number; changed: boolean }> {
  const before = useAppStore.getState();
  const found = await Promise.all(hashes.map((hash) => getResultBySha(hash).catch(() => null)));
  const ready = await Promise.all(found.map(async (entry) => {
    const dataUrl = entry ? await compressReferenceSource(entry.url, entry.filename).catch(() => null) : null;
    return entry && dataUrl ? { dataUrl, filename: entry.filename } : null;
  }));
  const images = ready.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  if (images.length === 0) return { added: 0, gone: hashes.length, changed: false };
  if (draftChanged(before)) return { added: 0, gone: 0, changed: true };
  useAppStore.getState().clearReferences();
  let added = 0;
  for (const image of images) if (await addToTray(image.dataUrl, image.filename)) added += 1;
  return { added, gone: hashes.length - added, changed: false };
}
