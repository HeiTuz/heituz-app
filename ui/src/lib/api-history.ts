import { jsonFetch, jsonFetchWithBrowserId } from "./api-core";

export type HistoryItem = {
  retouchBake?: unknown;
  kie?: import('./kieTracking').KieTracking;
  filename: string;
  url: string;
  providerUrl?: string | null;
  thumb?: string | null;
  mediaType?: "image" | "video" | string;
  video?: import("../types").GenerateItemVideo | null;
  videoSeries?: { topic?: string; chainIndex?: number } | null;
  videoContinuity?: import("../types").VideoContinuityLineage | null;
  videoLineage?: import("../types").VideoLineage | null;
  createdAt: number;
  prompt: string | null;
  userPrompt?: string | null;
  actualPrompt?: string | null;
  revisedPrompt?: string | null;
  promptMode?: "auto" | "direct" | null;
  composerPrompt?: string | null;
  composerInsertedPrompts?: import("../types").ComposerInsertedPromptSnapshot[] | null;
  quality: string | null;
  /** The size that was requested; the pixels the file really has are `width` and `height`. */
  size: string | null;
  width?: number | null;
  height?: number | null;
  moderation?: string | null;
  model?: string | null;
  imageToolModel?: import("../types").ImageToolModel | null;
  reasoningEffort?: string | null;
  elapsed?: number | null;
  format: string;
  provider: string;
  usage: Record<string, unknown> | null;
  webSearchCalls: number;
  sessionId?: string | null;
  nodeId?: string | null;
  parentNodeId?: string | null;
  clientNodeId?: string | null;
  requestId?: string | null;
  kind?: string | null;
  canvasVersion?: boolean;
  canvasSourceFilename?: string | null;
  canvasEditableFilename?: string | null;
  canvasMergedAt?: number | null;
  annotationsBaked?: boolean;
  annotationSnapshot?: import("../types/canvas").SavedCanvasAnnotations | null;
  annotationOnly?: boolean;
  refsCount?: number;
  isFavorite?: boolean;
  sequenceId?: string | null;
  sequenceIndex?: number | null;
  sequenceTotalRequested?: number | null;
  sequenceTotalReturned?: number | null;
  sequenceStatus?: "complete" | "partial" | "empty" | null;
  layer?: import("../types").ResultLayer | null;
  derivedFrom?: string | null;
};

export type HistoryCursor = { before: number; beforeFilename: string };

export type HistoryPage = {
  items: HistoryItem[];
  total: number;
  nextCursor: HistoryCursor | null;
};

export type HistorySessionGroup = {
  sessionId: string;
  title?: string | null;
  label?: string | null;
  items: HistoryItem[];
  lastUsedAt: number;
};

export type HistoryGroupedPage = {
  sessions: HistorySessionGroup[];
  loose: HistoryItem[];
  total: number;
  nextCursor: HistoryCursor | null;
};

export type StorageStatusState = "ok" | "unknown";

export type StorageStatus = {
  generatedDirLabel: string;
  targetExists?: boolean;
  generatedCount: number;
  state: StorageStatusState;
  doctorCommand: string;
  overrides: {
    generatedDir: boolean;
    configDir: boolean;
  };
};

export function getHistory(
  params: {
    limit?: number;
    since?: number;
    cursor?: HistoryCursor;
    sessionId?: string;
    favoritesOnly?: boolean;
    /** Only the results of one request (a layer decomposition's images share one). */
    requestId?: string;
  } = {},
): Promise<HistoryPage> {
  const qs = new URLSearchParams();
  qs.set("limit", String(params.limit ?? 50));
  if (params.since != null) qs.set("since", String(params.since));
  if (params.cursor) {
    qs.set("before", String(params.cursor.before));
    qs.set("beforeFilename", params.cursor.beforeFilename);
  }
  if (params.sessionId) qs.set("sessionId", params.sessionId);
  if (params.favoritesOnly) qs.set("favoritesOnly", "1");
  if (params.requestId) qs.set("requestId", params.requestId);
  return jsonFetchWithBrowserId(`/api/history?${qs.toString()}`);
}

export function getHistoryGrouped(
  params: { limit?: number; cursor?: HistoryCursor; sessionId?: string | null } = {},
): Promise<HistoryGroupedPage> {
  const qs = new URLSearchParams();
  qs.set("groupBy", "session");
  qs.set("limit", String(params.limit ?? 200));
  if (params.cursor) {
    qs.set("before", String(params.cursor.before));
    qs.set("beforeFilename", params.cursor.beforeFilename);
  }
  if (params.sessionId) qs.set("sessionId", params.sessionId);
  return jsonFetchWithBrowserId(`/api/history?${qs.toString()}`);
}

export function toggleGalleryFavorite(filename: string): Promise<{ isFavorite: boolean }> {
  return jsonFetchWithBrowserId<{ isFavorite: boolean }>("/api/history/favorite", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename }),
  });
}

export async function getStorageStatus(): Promise<StorageStatus> {
  const res = await jsonFetch<{ ok: boolean; data: StorageStatus }>("/api/storage/status");
  return res.data;
}

export async function openGeneratedDir(): Promise<{ ok: boolean }> {
  const result = await jsonFetch<{ ok: boolean }>("/api/storage/open-generated-dir", {
    method: "POST",
  });
  if (result.ok !== true) throw new Error("Could not confirm opening the image folder.");
  return result;
}

export function deleteHistoryItem(filename: string): Promise<{
  ok: boolean;
  filename: string;
  trash: "system" | "internal";
  undoableInApp: false;
  trashId?: string;
  sessionsTouched: number;
  nodesTouched: number;
}> {
  return jsonFetch(`/api/history/${encodeURIComponent(filename)}?to=app`, { method: "DELETE" });
}

export function permanentlyDeleteHistoryItem(filename: string): Promise<{
  ok: boolean;
  filename: string;
  sessionsTouched: number;
  nodesTouched: number;
}> {
  return jsonFetch(`/api/history/${encodeURIComponent(filename)}/permanent`, {
    method: "DELETE",
  });
}

export function restoreHistoryItem(filename: string, trashId: string): Promise<{ ok: boolean }> {
  return jsonFetch(`/api/history/${encodeURIComponent(filename)}/restore`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ trashId }),
  });
}

export type ComfyExportResponse = {
  ok: true;
  sourceFilename: string;
  uploadedFilename: string;
};

export function exportImageToComfy(input: { filename: string }): Promise<ComfyExportResponse> {
  return jsonFetch<ComfyExportResponse>("/api/comfy/export-image", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename: input.filename }),
  });
}
