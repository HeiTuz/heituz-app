import { useAppStore } from "../store/useAppStore";
import { buildVideoContinuityFromItem, buildContinuityPromptChip } from "./videoContinuity";
import type { GenerateItem, VideoContinuityLineage } from "../types";
import { loadResultAttachment } from "./resultReference";

export type ContinueableItem = Pick<GenerateItem, "image"> & {
  url?: string;
  filename?: string;
  prompt?: string | null;
  userPrompt?: string | null;
  revisedPrompt?: string | null;
  createdAt?: number;
  videoContinuity?: VideoContinuityLineage | null;
  videoSeries?: { topic?: string } | null;
};

export type ContinueResult = {
  ok: boolean;
  isVideo: boolean;
  hasPrompt: boolean;
};

const IMAGE_MIME = /^data:(image\/(?:png|jpeg|webp));/i;

/**
 * The result becomes the one reference of the draft, and the tray remembers which stored result it came from (origin "result"), so the
 * chip can name it. `loadResultAttachment` has already checked that the data is a png, jpeg or webp.
 */
async function addResultAttachment(store: ReturnType<typeof useAppStore.getState>, dataUrl: string, filename: string | undefined): Promise<void> {
  const mimeType = IMAGE_MIME.exec(dataUrl)?.[1]?.toLowerCase() as "image/png" | "image/jpeg" | "image/webp" | undefined;
  if (!mimeType) return;
  await store.addTrayAttachments([{ dataUrl, mimeType, origin: "result", ...(filename ? { resultFilename: filename } : {}) }]);
}

export async function continueFromItem(item: ContinueableItem): Promise<ContinueResult> {
  const store = useAppStore.getState();
  const hasPrompt = Boolean(item.prompt);
  const { dataUrl, isVideo } = await loadResultAttachment(item, "replace");
  store.clearReferences();
  store.setPrompt(hasPrompt && !isVideo ? (item.prompt as string) : "");
  await addResultAttachment(store, dataUrl, item.filename);

  if (isVideo) {
    const lineage = buildVideoContinuityFromItem(
      item as Pick<GenerateItem, "filename" | "userPrompt" | "revisedPrompt" | "createdAt" | "videoContinuity"> & { prompt?: string | null },
    );
    store.setVideoContinuityLineage(lineage);
    if (lineage) {
      store.insertPromptToComposer(buildContinuityPromptChip(lineage));
    }
    if (item.videoSeries?.topic) {
      store.setVideoTopic(item.videoSeries.topic);
    }
    if (!store.videoModelSelected) {
      store.selectVideoModel("grok-imagine-video-1.5");
    }
  }

  return { ok: true, isVideo, hasPrompt };
}

export async function continueFromItemAsUrl(
  item: ContinueableItem & { providerUrl?: string | null },
): Promise<ContinueResult> {
  const result = await continueFromItem(item);
  if (item.providerUrl) {
    useAppStore.getState().setProviderUrlReference(item.providerUrl);
  }
  return result;
}
