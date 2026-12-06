import type { ImageToolModel } from "../types";
import { fetchApi } from "./api-core";
import type { Provider } from "../types";
import { subscribe, ensureConnected, armStreamTimeout } from "./eventChannel";
import { cancelAndExplain } from "./canceledInDoubt";
import { parseSseErrorPayload } from "./sseStreamError";
import { mergeAbortSignals, submitAsyncJobWithCapacityRetry } from "./asyncJobSubmit";

export type NodeGenerateRequest = {
  parentNodeId: string | null;
  externalSrc?: string;
  extraParentNodeIds?: string[];
  prompt: string;
  quality?: string;
  size?: string;
  format?: string;
  moderation?: "low" | "auto";
  model?: string;
  imageToolModel?: ImageToolModel;
  reasoningEffort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
  provider?: Provider;
  mode?: "auto" | "direct";
  contextMode?: "parent-plus-refs" | "parent-only" | "ancestry";
  searchMode?: "off" | "auto" | "on";
  webSearchEnabled?: boolean;
  references?: string[];
  /** Resolved element inputs for this run (WP 120): server records
   * ids/revisions into the sidecar and appends notes at generation time
   * while keeping the stored prompt raw. */
  elementIds?: string[];
  elementRevisions?: Record<string, unknown>;
  elementNotes?: string[];
  requestId?: string;
  sessionId?: string | null;
  clientNodeId?: string | null;
  storyboard?: boolean;
  // NovelAI tuning. Node has its own request type — it does not derive from
  // GenerateRequest — so the fields are declared explicitly here too.
  negativePrompt?: string;
  steps?: number;
  scale?: number;
  cfgRescale?: number;
  sampler?: string;
  noiseSchedule?: string;
  seed?: number;
  straightAlpha?: boolean;
  varietyPlus?: boolean;
  ucPresetId?: string;
  qualityPresetId?: string;
};

export type NodeGenerateResponse = {
  actualPrompt?: string;
  quality?: string;
  format?: string;
  kie?: import('./kieTracking').KieTracking;
  nodeId: string;
  parentNodeId: string | null;
  requestId?: string | null;
  image: string;
  filename: string;
  url: string;
  elapsed: number;
  reasoningEffort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
  usage?: { total_tokens?: number } & Record<string, unknown>;
  webSearchCalls: number;
  provider: Provider;
  moderation?: string;
  model?: string | null;
  imageToolModel?: ImageToolModel | null;
  size?: string | null;
  /** The pixels the stored file really has; absent when the server could not measure them. */
  width?: number;
  height?: number;
  refsCount?: number;
  contextMode?: "parent-plus-refs" | "parent-only" | "ancestry";
  searchMode?: "off" | "auto" | "on";
  revisedPrompt?: string | null;
  promptMode?: "auto" | "direct";
};

export type NodeErrorResponse = {
  error: { code: string; message: string };
  parentNodeId: string | null;
  status?: number;
  retryAfterMs?: number;
};

export async function postNodeGenerate(payload: NodeGenerateRequest): Promise<NodeGenerateResponse> {
  const res = await fetchApi("/api/node/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = data as NodeErrorResponse;
    const msg = err?.error?.message ?? `Request failed: ${res.status}`;
    const e = new Error(msg) as Error & { code?: string; status?: number; retryAfterMs?: number };
    e.code = err?.error?.code;
    e.status = err?.status ?? res.status;
    if (typeof err?.retryAfterMs === "number" && Number.isFinite(err.retryAfterMs) && err.retryAfterMs >= 0) e.retryAfterMs = err.retryAfterMs;
    throw e;
  }
  return data as NodeGenerateResponse;
}

/**
 * What the app tells the engine besides the graph: the panel the user was looking at, and the images it holds for a node.
 * The engine builds every provider request itself from the saved graph (prompt chain, MPW, parents, elements, per-node options);
 * nothing here is a request. (`shared/run/settings.ts` is the contract; the renderer does not import it, zod stays out of the bundle.)
 */
export type RunSettingsBody = {
  provider?: string;
  model?: string;
  size?: string;
  quality?: string;
  format?: string;
  moderation?: string;
  imageToolModel?: string | null;
  reasoningEffort?: string;
  webSearchEnabled?: boolean;
  storyboard?: boolean;
  nai?: Record<string, unknown>;
  mpw?: { engine?: "codex" | "claude" | "grok"; models?: Partial<Record<"codex" | "claude" | "grok", string>> };
};

export type NodeInputBody = {
  /** Reference images attached to the node (base64, with or without a data: prefix). */
  references?: string[];
  size?: string;
  parentNodeId?: string | null;
};

/**
 * A node run: the RunRequest (session, graph version the server must find, target node, mode) and the app's context.
 * `requestId` is the id the app subscribes to for progress and the result.
 */
export type RunSubmissionRequest = {
  sessionId: string;
  graphVersion: number;
  targets: string[];
  mode: "node";
  requestId: string;
  spendCap?: number;
  reuse?: "never" | "if-same-input";
  upstreamReuse?: "never" | "if-same-input";
  supersedesAttemptId?: string;
  settings?: RunSettingsBody;
  nodeInputs?: Record<string, NodeInputBody>;
};

type RunError = Error & { code?: string; status?: number; details?: unknown; retryAfterMs?: number };

function runErrorFrom(res: Response, data: NodeErrorResponse & { error?: { details?: unknown } }): RunError {
  const msg = data?.error?.message ?? `Request failed: ${res.status}`;
  const e = new Error(msg) as RunError;
  e.code = data?.error?.code;
  e.status = data?.status ?? res.status;
  if (typeof data?.retryAfterMs === "number" && Number.isFinite(data.retryAfterMs) && data.retryAfterMs >= 0) e.retryAfterMs = data.retryAfterMs;
  if (data?.error?.details !== undefined) e.details = data.error.details;
  return e;
}

/**
 * Submits a run and follows it on the job events (the same stream, keyed by `requestId`, the
 * node route has always used). Resolves with the `done` payload, rejects with the `error` one.
 * One call submits once; nothing here retries a submission.
 */
export async function postRunStream(
  submission: RunSubmissionRequest,
  handlers: {
    onPartial?: (partial: { image: string; requestId?: string | null; index?: number | null }) => void;
    onPhase?: (phase: { phase?: string; requestId?: string | null }) => void;
  } = {},
  options: { signal?: AbortSignal } = {},
): Promise<NodeGenerateResponse> {
  const requestId = submission.requestId;
  ensureConnected();

  return new Promise<NodeGenerateResponse>((resolve, reject) => {
    let settled = false;
    const submitController = new AbortController();
    const submitSignal = mergeAbortSignals(options.signal, submitController.signal);
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimer();
      unsub();
      fn();
    };
    const unsub = subscribe(requestId, null, (event, data) => {
      if (settled) return;
      if (event === "partial") {
        handlers.onPartial?.(data as { image: string; requestId?: string | null; index?: number | null });
      } else if (event === "phase") {
        handlers.onPhase?.(data as { phase?: string; requestId?: string | null });
      } else if (event === "done") {
        finish(() => resolve(data as unknown as NodeGenerateResponse));
      } else if (event === "error") {
        finish(() => reject(parseSseErrorPayload(data, "Node generation failed")));
      }
    });
    // The abort ends the call; what it came to is the server's to say (a request that was already submitted is in doubt).
    const abortRun = (error: Error) => finish(() => {
      submitController.abort();
      void cancelAndExplain(requestId, error).then(reject);
    });
    const clearTimer = armStreamTimeout(() => abortRun(new Error("Node generation stream timed out")));

    if (options.signal) {
      if (options.signal.aborted) {
        abortRun(new DOMException("Aborted", "AbortError"));
        return;
      }
      options.signal.addEventListener("abort", () => abortRun(new DOMException("Aborted", "AbortError")), { once: true });
    }

    void submitAsyncJobWithCapacityRetry({
      url: "/api/runs",
      payload: submission as unknown as Record<string, unknown>,
      requestId,
      signal: submitSignal,
      parseError: runErrorFrom,
    }).catch((err) => {
      finish(() => reject(err instanceof Error ? err : new Error(String(err))));
    });
  });
}
