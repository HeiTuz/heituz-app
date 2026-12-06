import { setJobPhase } from "../inflight.js";
import { logEvent } from "../logger.js";
import { makeOAuthError } from "./errors.js";
import { noteGenerationResponse, noteGenerationPartial } from "../generationEvidence.js";

import { errInfo } from "../errInfo.js";
export function extractSseData(block: string): string {
  let eventData = "";
  for (const line of block.split("\n")) {
    if (line.startsWith("data: ")) eventData += line.slice(6);
  }
  return eventData;
}

interface SseImageData {
  type?: string;
  partial_image?: string;
  image?: string;
  result?: string;
  /** Images API frames and the final image carry the bytes here (`image_generation.partial_image`, `image_generation.completed`). */
  b64_json?: string;
  partial_image_index?: number;
  usage?: unknown;
  output_format?: string;
  background?: string;
  index?: number;
  item?: {
    type?: string;
    partial_image?: string;
    image?: string;
    result?: string;
    revised_prompt?: string;
    index?: number;
  };
  error?: { code?: string };
  response?: {
    usage?: unknown;
    tool_usage?: { web_search?: { num_requests?: number } };
  };
}

export interface PartialImage {
  b64: string;
  index: number | null | undefined;
  eventType: string;
}

export function extractPartialImage(data: SseImageData | null | undefined): PartialImage | null {
  if (!data || typeof data?.type !== "string" || !data.type.includes("partial")) return null;
  const item = data.item || {};
  const b64 =
    data.partial_image ||
    data.image ||
    data.result ||
    data.b64_json ||
    item.partial_image ||
    item.image ||
    item.result;
  if (typeof b64 !== "string" || b64.length === 0) return null;
  const index =
    Number.isFinite(data.partial_image_index) ? data.partial_image_index :
      Number.isFinite(data.index) ? data.index :
        Number.isFinite(item.index) ? item.index :
          null;
  return { b64, index, eventType: data.type };
}

/** How long an image stream may go without a byte before the read gives up (the job deadline is the other, wall-clock limit). */
export const OAUTH_IMAGE_STREAM_IDLE_MS = 90_000;
export const OAUTH_STREAM_IDLE_CODE = "OAUTH_STREAM_IDLE";

/** `reader.read()` that also ends on `idleMs` without a chunk or on `signal`; the reader is canceled either way. */
function readWithLimits(reader: ReadableStreamDefaultReader<Uint8Array>, idleMs: number | undefined, signal: AbortSignal | undefined) {
  if (!idleMs && !signal) return reader.read();
  return new Promise<Awaited<ReturnType<typeof reader.read>>>((resolve, reject) => {
    const settle = () => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); };
    const stop = (error: unknown) => { settle(); void reader.cancel().catch(() => undefined); reject(error); };
    const onAbort = () => stop(signal?.reason instanceof Error ? signal.reason : new DOMException("aborted", "AbortError"));
    const timer = idleMs
      ? setTimeout(() => stop(makeOAuthError("OAuth image stream went quiet", { status: 504, code: OAUTH_STREAM_IDLE_CODE })), idleMs)
      : undefined;
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    reader.read().then((chunk) => { settle(); resolve(chunk); }, (error: unknown) => { settle(); reject(error); });
  });
}

/** The Images API's final event (`image_generation.completed`, `image_edit.completed`); `response.*` events are the Responses stream's. */
function completedImageEvent(data: SseImageData) {
  const { type, b64_json: b64 } = data;
  return typeof type === "string" && type.endsWith(".completed") && !type.startsWith("response.") && typeof b64 === "string" && b64 ? b64 : null;
}

export interface ReadImageStreamOptions {
  requestId?: string | null | undefined;
  scope?: string | undefined;
  onPartialImage?: ((p: PartialImage) => void) | null | undefined;
  /** Give up after this long without a chunk (OAUTH_STREAM_IDLE). Off when absent. */
  idleMs?: number | undefined;
  /** The same limit for the wait before the first chunk (a slow render is silent until its first frame). Defaults to `idleMs`; 0 leaves that wait to `signal` alone. */
  firstIdleMs?: number | undefined;
  /** Wall-clock limit: the job's deadline or the caller's cancel. Ends the read with the signal's own reason. */
  signal?: AbortSignal | undefined;
}

/** The body is closed whichever way the read ends (an error event, a throwing listener, a limit), so no upstream connection is left open. */
export async function readImageStream(res: Response, options: ReadImageStreamOptions = {}) {
  if (!res.body) throw makeOAuthError("OAuth response missing body", { code: "OAUTH_NO_BODY" });
  const reader = res.body.getReader();
  try {
    return await readImageEvents(reader, options);
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

async function readImageEvents(reader: ReadableStreamDefaultReader<Uint8Array>, { requestId = null, scope = "oauth", onPartialImage = null, idleMs, firstIdleMs = idleMs, signal }: ReadImageStreamOptions) {
  const eventTypes: Record<string, number> = {};
  let parseSkipCount = 0;
  const decoder = new TextDecoder();
  let buffer = "";
  let imageB64: string | null = null;
  let usage: unknown = null;
  let webSearchCalls = 0;
  let eventCount = 0;
  let revisedPrompt: string | null = null;
  let completed = false;
  let outputFormat: string | null = null;
  let background: string | null = null;
  let chunkCount = 0;

  while (true) {
    const { done, value } = await readWithLimits(reader, chunkCount++ ? idleMs : firstIdleMs, signal);
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary;
    while ((boundary = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const eventData = extractSseData(block);
      if (!eventData || eventData === "[DONE]") continue;

      try {
        const data = JSON.parse(eventData) as SseImageData;
        eventCount++;
        const t = typeof data.type === "string" ? data.type : "_unknown";
        eventTypes[t] = (eventTypes[t] || 0) + 1;

        const partial = extractPartialImage(data);
        if (partial) { noteGenerationPartial(requestId, partial.index);
          logEvent(scope, "partial", {
            requestId,
            index: partial.index,
            imageChars: partial.b64.length,
            eventType: partial.eventType,
          });
          if (requestId) setJobPhase(requestId, "partial");
          if (typeof onPartialImage === "function") onPartialImage(partial);
        }
        if (data.type === "response.output_item.done" && data.item?.type === "image_generation_call") {
          if (data.item.result) {
            const imageB64Local: string = data.item.result;
            imageB64 = imageB64Local;
            logEvent(scope, "image", { requestId, imageChars: imageB64.length });
            if (requestId) setJobPhase(requestId, "decoding");
          }
          if (typeof data.item.revised_prompt === "string" && data.item.revised_prompt.length) {
            revisedPrompt = data.item.revised_prompt;
          }
        }
        if (data.type === "response.output_item.done" && data.item?.type === "web_search_call") {
          webSearchCalls += 1;
        }
        if (data.type === "response.completed") {
          completed = true;
          usage = data.response?.usage || null;
          const wsNum = data.response?.tool_usage?.web_search?.num_requests;
          if (typeof wsNum === "number" && wsNum > webSearchCalls) webSearchCalls = wsNum;
        }
        const finalB64 = completedImageEvent(data);
        if (finalB64) { noteGenerationResponse(requestId, "render", data);
          imageB64 = finalB64;
          completed = true;
          usage = data.usage ?? null;
          outputFormat = data.output_format ?? null;
          background = data.background ?? null;
          if (requestId) setJobPhase(requestId, "decoding");
        }
        if (data.type === "error") {
          const code = data.error?.code || "OAUTH_STREAM_ERROR";
          logEvent(scope, "stream_error", { requestId, code, eventType: data.type, eventCount });
          throw makeOAuthError("OAuth stream returned an error", {
            code,
            eventType: data.type,
            eventCount,
          });
        }
      } catch (e) {
        const err = errInfo(e);
        if (err.message && !err.message.startsWith("Unexpected")) throw e;
        parseSkipCount++;
      }
    }
    // The completed image is the last thing a render sends: don't wait on a connection the upstream keeps open after it.
    if (completed && imageB64) break;
  }

  if (parseSkipCount > 0) {
    logEvent(scope, "parse_skip", { requestId, count: parseSkipCount });
  }

  return { imageB64, usage, webSearchCalls, revisedPrompt, eventCount, eventTypes, completed, outputFormat, background };
}
