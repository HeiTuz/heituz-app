import type { GenerateItem } from "../../types";
import type { HistoryGroupedPage } from "../../lib/api";

export type GroupedHistoryEntry = HistoryGroupedPage["loose"][number];

function narrowKind(kind: string | null | undefined): GenerateItem["kind"] {
  return kind === "classic" || kind === "edit" || kind === "generate" ? kind : null;
}

function mediaFields(h: GroupedHistoryEntry) {
  const isVideo = h.mediaType === "video" || /\.(mp4|webm|mov)$/i.test(h.filename ?? "");
  return {
    image: h.url,
    url: h.url,
    filename: h.filename,
    thumb: h.thumb ?? (isVideo ? undefined : h.url),
    mediaType: h.mediaType,
    video: h.video ?? null,
    videoSeries: h.videoSeries ?? null,
    videoContinuity: h.videoContinuity ?? null,
  };
}

function promptFields(h: GroupedHistoryEntry) {
  return {
    prompt: h.prompt ?? undefined,
    userPrompt: h.userPrompt ?? null,
    revisedPrompt: h.revisedPrompt ?? null,
    promptMode: h.promptMode ?? null,
    composerPrompt: h.composerPrompt ?? null,
    composerInsertedPrompts: h.composerInsertedPrompts ?? null,
  };
}

function settingsFields(h: GroupedHistoryEntry) {
  return {
    size: h.size ?? undefined,
    width: h.width ?? null,
    height: h.height ?? null,
    quality: h.quality ?? undefined,
    format: h.format,
    moderation: h.moderation ?? undefined,
    model: h.model ?? undefined,
    reasoningEffort: h.reasoningEffort as GenerateItem["reasoningEffort"],
    provider: h.provider,
    providerUrl: h.providerUrl ?? null,
    usage: h.usage as GenerateItem["usage"],
    elapsed: h.elapsed ?? undefined,
  };
}

function lineageFields(h: GroupedHistoryEntry) {
  return {
    createdAt: h.createdAt,
    sessionId: h.sessionId ?? null,
    nodeId: h.nodeId ?? null,
    parentNodeId: h.parentNodeId ?? null,
    clientNodeId: h.clientNodeId ?? null,
    requestId: h.requestId ?? null,
    kind: narrowKind(h.kind),
  };
}

function sequenceFields(h: GroupedHistoryEntry) {
  return {
    refsCount: h.refsCount ?? 0,
    webSearchCalls: h.webSearchCalls ?? 0,
    sequenceId: h.sequenceId ?? null,
    sequenceIndex: h.sequenceIndex ?? null,
    sequenceTotalRequested: h.sequenceTotalRequested ?? null,
    sequenceTotalReturned: h.sequenceTotalReturned ?? null,
    sequenceStatus: h.sequenceStatus ?? null,
  };
}

/** One entry of the server's grouped history as the item the gallery tiles and the result actions work on. */
export function toItem(h: GroupedHistoryEntry): GenerateItem {
  return {
    ...mediaFields(h),
    ...promptFields(h),
    ...settingsFields(h),
    ...lineageFields(h),
    ...sequenceFields(h),
    isFavorite: h.isFavorite ?? false,
  };
}
