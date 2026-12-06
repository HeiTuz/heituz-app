import { thrownFields, type CodedError } from "./errInfo.js";
import type { RouteRuntimeContext } from "./runtimeContext.js";
import { mapSizeToGrokImageParams } from "./grokSizeMapper.js";
import { detectImageMimeFromB64 } from "./refs.js";
import { getGrokEndpoint, withGrokAuthRetry, type GrokCredential } from "./grokRuntime.js";
import { retryAfterDelayMs } from "./grokUpstreamRetry.js";
import { downloadGrokImageUrl } from "./grokImageDownload.js";
import { BoundedBodyFailure, MAX_IMAGE_BODY_BYTES, readBoundedText } from "./boundedBody.js";
import { tetherOf } from "./detachedTransport.js";
import { noteGenerationFailure, noteGenerationRequest, noteGenerationResponse } from "./generationEvidence.js";
export { downloadGrokImageUrl };
export { getGrokEndpoint } from "./grokRuntime.js";
export type { GrokCredential } from "./grokRuntime.js";
import { DEFAULT_GROK_PLANNER_MODEL } from "../config.js";

export interface GrokImageResponse {
  data: Array<{
    b64_json?: string;
    url?: string;
    mime_type?: string;
    revised_prompt?: string;
    respect_moderation?: boolean;
  }>;
  usage?: { cost_in_usd_ticks?: number };
  respect_moderation?: boolean;
}

export interface GrokChatResponse {
  choices?: Array<{
    message?: {
      tool_calls?: Array<{
        type?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
}

export interface GrokResponsesResponse {
  output?: Array<{
    type?: string;
    content?: Array<{ type?: string; text?: string }>;
  }>;
}

export interface GrokGenerateResult {
  b64: string;
  providerUrl?: string;
  /** null: nothing rewrote the prompt (the planner was off), so no revised prompt is claimed. */
  revisedPrompt?: string | null | undefined;
  usage: Record<string, number> | null;
  webSearchCalls: number;
  mime?: string;
}

export interface GrokImagePlan {
  prompt: string;
  model: string;
  webSearchCalls: number;
}

export interface GrokSearchResult {
  summary: string;
}

export interface GrokReferenceImage {
  b64: string;
  url?: string;
  declaredMime?: string | null;
  detectedMime?: string | null;
}

export function getGrokTimeout(ctx: RouteRuntimeContext): number {
  return ctx.config?.grokProvider?.generationTimeoutMs || 300_000;
}

export function grokError(message: string, status: number, code: string): Error {
  const err: CodedError = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

/**
 * The words of an error body, whatever shape xAI used: `{"error": "text"}`, `{"error": {"message": "text"}}`, `{"message": "text"}`
 * or no JSON at all. A body is never printed as `[object Object]`.
 */
export function upstreamErrorText(raw: string, status: number): string {
  try {
    const parsed = JSON.parse(raw) as { error?: unknown; message?: unknown } | null;
    const error = parsed?.error;
    if (typeof error === "string" && error) return error;
    if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") return (error as { message: string }).message;
    if (typeof parsed?.message === "string" && parsed.message) return parsed.message;
  } catch { /* not JSON: the text itself */ }
  return raw.trim().slice(0, 300) || `HTTP ${status}`;
}

/**
 * A 401 or 403 from the account: nothing was generated. Only a 403 explicitly saying the OAuth token could not be validated
 * is a token rejection like 401; all other 403s are access refusals. Both token signals are pre-processing refusals,
 * so replaying once after refresh cannot duplicate an image (I1). `upstreamStatus` keeps the actual HTTP answer.
 */
function authRefusal(message: string, status: number): Error {
  const stale = status === 403 && (message.includes("[WKE=unauthenticated:") || message.includes("OAuth2 access token could not be validated"));
  const words = message.toLowerCase();
  const code = status === 401 || stale ? "GROK_AUTH_FAILED"
    : words.includes("do not have an active grok subscription") ? "GROK_SUBSCRIPTION_REQUIRED"
    : words.includes("out of available resources") ? "GROK_USAGE_EXHAUSTED" : "GROK_ACCESS_DENIED";
  return Object.assign(grokError(message, 502, code), { upstreamStatus: status });
}

export function grokStageError(stage: "search" | "planner", message: string, status: number): Error {
  const prefix = stage === "search" ? "GROK_SEARCH" : "GROK_PLANNER";
  if (status === 429) return grokError(`${stage} rate limited: ${message}`, 429, "GROK_RATE_LIMITED");
  if (status === 401 || status === 403) return authRefusal(`${stage} auth failed: ${message}`, status);
  if (status >= 500 || status === 408) return Object.assign(grokError(`${stage} upstream error (HTTP ${status}): ${message}`, 502, "GROK_UPSTREAM_ERROR"), { upstreamStatus: status });
  return grokError(`Grok ${stage} bad request: ${message}`, status, `${prefix}_BAD_REQUEST`);
}

/**
 * Whether the image planner (lib/grokImagePlanner.ts: a prompt rewrite plus the forced web search that rides on it) runs before an
 * image. It is off unless `grokProvider.planner` is on: prompt refinement is MPW's job, and the user's own sentence goes to
 * grok-imagine as written. The video planner is another stage and does not read this.
 */
export function isGrokImagePlannerOn(ctx: Pick<RouteRuntimeContext, "config">): boolean {
  return ctx.config?.grokProvider?.planner === true;
}

export function getPlannerConfig(ctx: RouteRuntimeContext): { model: string; timeoutMs: number; searchTimeoutMs: number } {
  const grokCfg = ctx.config?.grokProvider || {};
  return {
    model: grokCfg.plannerModel || DEFAULT_GROK_PLANNER_MODEL,
    timeoutMs: grokCfg.plannerTimeoutMs || 900_000,
    // The forced web_search brief is bounded separately: it is an enhancement, so a slow
    // search should cost a less-researched prompt, not the whole generation.
    searchTimeoutMs: grokCfg.searchTimeoutMs || 300_000,
  };
}

export function withTimeoutSignal(signal: AbortSignal | undefined, timeoutMs: number) {
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal;
  return { combinedSignal, timer };
}

/** What the app's quality `high` is sent as (`grokProvider.qualityHigh`, default "auto"). */
export function grokQualityHigh(ctx: Pick<RouteRuntimeContext, "config">): "auto" | "high" {
  return ctx.config?.grokProvider?.qualityHigh === "high" ? "high" : "auto";
}

export function grokImageQuality(
  model: string, quality: string | undefined, highAs: "auto" | "high" = "auto",
): "low" | "medium" | "high" | "auto" | undefined {
  if (model !== "grok-imagine-image-2.0") return undefined;
  if (quality === "high") return highAs;
  return quality === "low" || quality === "medium" || quality === "auto" ? quality : undefined;
}

/** Whether `imageLane.grokB64` asks xAI for the image bytes inside the /images answer instead of an artifact URL. */
export function grokB64Enabled(ctx: RouteRuntimeContext): boolean {
  return ctx.config?.imageLane?.grokB64 === true;
}

export function imagePayload(
  model: string, prompt: string, size: string | undefined, quality?: string, b64Response = false, count = 1,
  highAs: "auto" | "high" = "auto",
): Record<string, unknown> {
  const chosenQuality = grokImageQuality(model, quality, highAs);
  return { model, prompt, n: count, response_format: b64Response ? "b64_json" : "url", ...mapSizeToGrokImageParams(size),
    ...(chosenQuality ? { quality: chosenQuality } : {}) };
}

export function referenceImageUrl(ref: GrokReferenceImage): string {
  if (ref.url) return ref.url;
  const inputMime = ref.declaredMime || ref.detectedMime || detectImageMimeFromB64(ref.b64) || "image/png";
  return ref.b64.startsWith("data:") ? ref.b64 : `data:${inputMime};base64,${ref.b64}`;
}

export function imageEditPayload(
  model: string,
  prompt: string,
  references: GrokReferenceImage[],
  size: string | undefined,
  quality?: string,
  b64Response = false,
  count = 1,
  highAs: "auto" | "high" = "auto",
): Record<string, unknown> {
  const sourceImages = references.map((ref) => ({ type: "image_url", url: referenceImageUrl(ref) }));
  return { ...imagePayload(model, prompt, size, quality, b64Response, count, highAs),
    ...(sourceImages.length === 1 ? { image: sourceImages[0] } : { images: sourceImages }) };
}

export function extractResponsesText(response: GrokResponsesResponse): string {
  const chunks: string[] = [];
  for (const item of response.output || []) {
    if (item.type !== "message") continue;
    for (const content of item.content || []) {
      if (typeof content.text === "string" && content.text.trim()) chunks.push(content.text.trim());
    }
  }
  return chunks.join("\n\n").trim();
}

/**
 * The /images answer is read through the byte limit instead of `res.json()`: with `b64_json` it carries whole images, and a
 * chunked reply has no content-length to refuse up front. The image is already billed once the answer starts, so an answer
 * that is over the limit or empty is an outcome nobody saw: `outcome: "unknown"`, never a failure that invites a resend.
 */
async function readImagesJson(res: Response, signal: AbortSignal): Promise<GrokImageResponse> {
  // Node's fetch body is async-iterable; the DOM lib typing of one tsconfig does not say so.
  const source = { headers: res.headers, body: res.body as unknown as AsyncIterable<Uint8Array> | null, cancel: () => res.body?.cancel() };
  try {
    return JSON.parse(await readBoundedText(source, MAX_IMAGE_BODY_BYTES, signal)) as GrokImageResponse;
  } catch (e: unknown) {
    if (!(e instanceof BoundedBodyFailure)) throw e;
    throw Object.assign(e.reason === "too-large"
      ? grokError("Grok image response exceeds 50MB limit", 502, "GROK_IMAGE_RESPONSE_TOO_LARGE")
      : grokError("Grok image response was empty", 502, "GROK_NETWORK_FAILED"), { outcome: "unknown" });
  }
}

export interface GrokImageBytes { b64: string; mime: string; providerUrl?: string }

/**
 * The first image of an /images answer. With `useB64` a `b64_json` entry is used as is (MIME from its bytes) and nothing is
 * downloaded; an entry with only a `url` goes to the artifact download, which is the same answer processed, not a resend.
 * Without `useB64` only `url` counts, as before. Null when the answer holds neither.
 */
export async function grokImageFromResponse(
  result: GrokImageResponse, useB64: boolean, signal: AbortSignal | undefined, requestId?: string | null,
): Promise<GrokImageBytes | null> {
  const first = result.data?.[0];
  if (useB64 && first?.b64_json) {
    return { b64: first.b64_json, mime: detectImageMimeFromB64(first.b64_json) || "image/png" };
  }
  if (!first?.url) return null;
  // The answer was billed: for a job whose cancel is detached after the POST (detachedTransport.ts) the download finishes it, on its own timeout.
  const tether = tetherOf(signal);
  const end = tether?.hold();
  try {
    // Direct lane: the artifact URL is a public https origin, so no proxy hop is trusted.
    noteGenerationRequest(requestId, "download"); const downloaded = await downloadGrokImageUrl(first.url, tether ? undefined : signal, undefined, {}, requestId);
    return { b64: downloaded.b64, mime: downloaded.mime, providerUrl: first.url };
  } catch (error) {
    noteGenerationFailure(requestId, "download"); throw error;
  } finally {
    end?.();
  }
}

/**
 * The images of an /images answer to a request for `limit` of them (`n`), in order. Each entry is read like the single image of
 * `grokImageFromResponse`; entries with neither bytes nor a URL are left out, and entries past `limit` are not read. A download
 * that fails ends the reading: the images before it are returned with the failure, because the answer was billed whole and the
 * unread entries are an outcome nobody saw.
 */
export async function grokImagesFromResponse(
  result: GrokImageResponse, useB64: boolean, signal: AbortSignal | undefined, limit: number, requestId?: string | null,
): Promise<{ images: GrokImageBytes[]; unreadable?: unknown }> {
  const images: GrokImageBytes[] = [];
  for (const entry of (result.data ?? []).slice(0, limit)) {
    try {
      const image = await grokImageFromResponse({ ...result, data: [entry] }, useB64, signal, requestId);
      if (image) images.push(image);
    } catch (error: unknown) {
      return { images, unreadable: error };
    }
  }
  return { images };
}

/**
 * NOT wrapped in grokFetchWithRetry on purpose: a reset or 5xx here may follow an image the
 * origin already generated and billed, and no idempotency key exists to deduplicate it.
 * Retrying would charge twice.
 * See devlog/_plan/260812_navrail_grok_autotag/020_grok_upstream_retry.md.
 *
 * A 401, by contrast, is rejected before anything is generated, so the caller may resolve a
 * fresh credential and call this once more (lib/grokRuntime.ts withGrokAuthRetry).
 */
export async function postGrokImages(
  ctx: RouteRuntimeContext,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
  path = "/v1/images/generations",
  credential?: GrokCredential,
  requestId?: string | null,
): Promise<GrokImageResponse> {
  if (!credential) throw grokError("Grok credential was not resolved before the request", 500, "GROK_CREDENTIAL_UNRESOLVED");
  return withGrokAuthRetry(ctx, credential, signal, (current) => postGrokImagesOnce(ctx, payload, signal, path, current, requestId));
}

async function postGrokImagesOnce(
  ctx: RouteRuntimeContext,
  payload: Record<string, unknown>,
  signal: AbortSignal | undefined,
  path: string,
  credential: GrokCredential,
  requestId?: string | null,
): Promise<GrokImageResponse> {
  const { url, headers } = getGrokEndpoint(path, credential, ctx.packageVersion);
  // A job whose cancel is detached after the POST (detachedTransport.ts) sends nothing once canceled, and once sent follows only the timeout.
  const tether = tetherOf(signal);
  const endPost = tether ? tether.beginPost() : null;
  if (tether && !endPost) throw grokError("Generation canceled", 499, "GENERATION_CANCELED");
  const { combinedSignal, timer } = withTimeoutSignal(tether ? undefined : signal, getGrokTimeout(ctx));
  try {
    noteGenerationRequest(requestId, "render", Array.isArray(payload.images) ? payload.images.length : payload.image ? 1 : 0);
    const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload), signal: combinedSignal });
    noteGenerationResponse(requestId, "render", {}, res.status);
    if (!res.ok) throw refusalOf(res.status, upstreamErrorText(await res.text().catch(() => ""), res.status), res.headers);
    const result = await readImagesJson(res, combinedSignal);
    noteGenerationResponse(requestId, "render", result);
    // Fixture assumption until a real account confirms the shape (E2). Only an answer with nothing usable is a block; with n > 1 a moderated entry beside delivered ones is a short answer.
    if ((result.respect_moderation === false || result.data?.[0]?.respect_moderation === false)
      && !result.data?.some((entry) => entry.url || entry.b64_json)) {
      throw grokError("Grok image blocked by moderation", 422, "GROK_IMAGE_MODERATION_BLOCKED");
    }
    return result;
  } catch (e: unknown) {
    const eFields = thrownFields(e); noteGenerationFailure(requestId, "render");
    if (eFields.name === "AbortError" || combinedSignal.aborted) {
      if (signal?.aborted && !tether) throw grokError("Generation canceled", 499, "GENERATION_CANCELED");
      throw grokError("Grok image generation timed out", 504, "GENERATION_TIMEOUT");
    }
    if (eFields.code && eFields.status) throw e;
    throw grokError(`Grok request failed: ${eFields.message}`, 502, "GROK_NETWORK_FAILED");
  } finally {
    // The timeout covers the body read too: a stall after the headers still ends in 504.
    clearTimeout(timer);
    endPost?.();
  }
}

/** The error an /images answer with a failing status stands for. */
function refusalOf(status: number, msg: string, headers: Headers): Error {
  if (status === 429) {
    const retryAfterMs = retryAfterDelayMs(headers);
    return Object.assign(grokError(`Grok rate limited: ${msg}`, 429, "GROK_RATE_LIMITED"), retryAfterMs === undefined ? {} : { retryAfterMs });
  }
  if (status === 401 || status === 403) return authRefusal(`Grok auth failed: ${msg}`, status);
  if (status === 400 && /moderation|content.policy|safety/i.test(msg)) return grokError(`Grok image blocked by moderation: ${msg}`, 422, "GROK_IMAGE_MODERATION_BLOCKED");
  // A 408 is the provider timing out on its side: what it did with the request is not known, like a 5xx. The actual status stays on
  // the error and in its message (the route answers 502 for all of them), so the ledger shows which one it was.
  if (status >= 500 || status === 408) return Object.assign(grokError(`Grok upstream error (HTTP ${status}): ${msg}`, 502, "GROK_UPSTREAM_ERROR"), { upstreamStatus: status });
  return grokError(`Grok bad request: ${msg}`, status, "GROK_BAD_REQUEST");
}
