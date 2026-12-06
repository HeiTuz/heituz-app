import { fetchApi } from "./api-core";
import type { GenerateItem } from "../types";
import type {
  AgentGenerationSettings,
  AgentImageHandle,
  AgentQueueItem,
  AgentWorkspacePayload,
} from "../components/agent/agentTypes";

type AgentSessionPatch = {
  title?: string;
  webSearchEnabled?: boolean;
  currentImageId?: string;
  currentImage?: AgentImageHandle | null;
  generationSettings?: Partial<AgentGenerationSettings>;
};

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetchApi(url, init);
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as {
      error?: string | { message?: string; code?: string };
      code?: string;
    };
    const raw = data.error;
    const message = typeof raw === "string" ? raw : raw?.message ?? `Request failed: ${res.status}`;
    const err = new Error(message) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = typeof raw === "object" ? raw?.code : data.code;
    throw err;
  }
  return (await res.json()) as T;
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export function agentErrorText(error: unknown, t: Translate) {
  switch ((error as { code?: unknown } | null)?.code) {
    case "OFFLINE_PREVIEW": return t("agent.errorOfflinePreview");
    case "AGENT_SESSION_NOT_FOUND": return t("agent.errorSessionNotFound");
    case "AGENT_QUEUE_ITEM_NOT_FOUND": return t("agent.errorQueueItemNotFound");
    case "AGENT_QUEUE_CANCEL_FAILED": return t("agent.errorQueueCancelFailed");
    case "AGENT_QUEUE_RETRY_FAILED": return t("agent.errorQueueRetryFailed");
  }
  return error instanceof Error ? error.message : String(error);
}

function currentImageUrl(item: GenerateItem) {
  if (item.filename) return `/generated/${item.filename}`;
  if (typeof item.url === "string" && item.url) return item.url;
  if (typeof item.thumb === "string" && item.thumb) return item.thumb;
  return null;
}

export function imageHandleFromCurrent(item: GenerateItem): AgentImageHandle | null {
  const url = currentImageUrl(item);
  if (!url) return null;
  const filename = item.filename ?? item.canvasEditableFilename ?? "current-image.png";
  return {
    id: `current-${filename}`,
    filename,
    url,
    thumbUrl: item.thumb ?? url,
    prompt: item.prompt ?? item.userPrompt ?? null,
    revisedPrompt: item.revisedPrompt ?? null,
    createdAt: item.createdAt ?? Date.now(),
  };
}

export async function getAgentWorkspace(selectedSessionId?: string | null) {
  const query = selectedSessionId ? `?selectedSessionId=${encodeURIComponent(selectedSessionId)}` : "";
  return jsonFetch<AgentWorkspacePayload>(`/api/agent/sessions${query}`);
}

/** A conversation starts empty: a picture reaches it only when the user attaches one or a request makes one. */
export async function createAgentSession(input: { title: string; webSearchEnabled?: boolean }) {
  return jsonFetch<AgentWorkspacePayload>("/api/agent/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: input.title, webSearchEnabled: input.webSearchEnabled ?? true }),
  });
}

export async function updateAgentSession(sessionId: string, patch: AgentSessionPatch) {
  return jsonFetch<AgentWorkspacePayload>(`/api/agent/sessions/${encodeURIComponent(sessionId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export async function deleteAgentSession(sessionId: string) {
  return jsonFetch<AgentWorkspacePayload>(`/api/agent/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
  });
}

/** `options` are the settings the screen shows; whatever is left out the server takes from the conversation. */
export async function enqueueAgentTurn(sessionId: string, prompt: string, options: Partial<AgentGenerationSettings>) {
  return jsonFetch<{ queueItem: AgentQueueItem | null; workspace: AgentWorkspacePayload }>(`/api/agent/sessions/${encodeURIComponent(sessionId)}/queue`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, options }),
  });
}

export async function cancelAgentQueueItem(itemId: string) {
  return jsonFetch<AgentWorkspacePayload>(`/api/agent/queue/${encodeURIComponent(itemId)}/cancel`, {
    method: "POST",
  });
}

export async function retryAgentQueueItem(itemId: string) {
  return jsonFetch<AgentWorkspacePayload>(`/api/agent/queue/${encodeURIComponent(itemId)}/retry`, {
    method: "POST",
  });
}
