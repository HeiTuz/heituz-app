import { config } from "../config.js";
import { createOAuthRequestDeadline, OAuthJobAbort, oauthAbortError, withOAuthAbort } from "./oauthJobDeadline.js";
import { beginTetheredPost } from "./detachedTransport.js";
import { logEvent } from "./logger.js";
import { classifyUpstreamError, classifyUpstreamErrorCode } from "./errorClassify.js";
import { errInfo } from "./errInfo.js";
import { setJobPhase } from "./inflight.js";
import { noteGenerationFailure, noteGenerationRequest, noteGenerationResponse } from "./generationEvidence.js";
import type { RouteRuntimeContext } from "./runtimeContext.js";
import {
  parseJson,
  parseStream,
  safeDiagnosticLabel,
  type FinalImageHandler,
  type ParsedResponsesResult,
} from "./responsesParse.js";
import { waitForOAuthReady } from "./oauthProxy.js";
import { oauthFetch } from "./codexBackend/index.js";
import { oauthRateLimitFields, oauthRateLimitRetryConfig } from "./oauthRateLimit.js";
import { OAUTH_IMAGE_STREAM_IDLE_MS, OAUTH_STREAM_IDLE_CODE, readImageStream, type PartialImage } from "./oauthProxy/streams.js";

interface MakeErrorOptions {
  status?: number | undefined;
  code?: string | undefined;
  cause?: unknown | undefined;
  [key: string]: unknown;
}

interface ResponsesError extends Error {
  status: number;
  code: string;
  cause?: unknown | undefined;
  [key: string]: unknown;
}

const RESPONSES_ERROR_MARKER = "imggen2ResponsesError";

function makeError(message: string, { status = 500, code = "RESPONSES_IMAGE_ERROR", cause, ...rest }: MakeErrorOptions = {}): ResponsesError {
  const err = new Error(message) as ResponsesError;
  err.status = status;
  err.code = code;
  if (cause) err.cause = cause;
  Object.assign(err, rest);
  Object.defineProperty(err, RESPONSES_ERROR_MARKER, { value: true });
  return err;
}

interface UpstreamError {
  message: string;
  code: string | null;
  type: string | null;
  param: string | null;
}

function parseOpenAIErrorBody(text: string): UpstreamError | null {
  try {
    const parsed = JSON.parse(text);
    const error = parsed?.error || {};
    return {
      message: typeof error.message === "string" && error.message ? error.message : "OpenAI request failed",
      code: safeDiagnosticLabel(error.code),
      type: safeDiagnosticLabel(error.type),
      param: safeDiagnosticLabel(error.param),
    };
  } catch {
    return null;
  }
}

const MODEL_REJECTION_CODES = new Set(["model_not_found", "model_not_supported", "unsupported_model", "invalid_model"]);
const MODEL_REJECTION_MESSAGE = /\bmodel\b[^.\n]{0,60}\b(is not supported|does not exist|was not found|is not available|not found)\b|\b(unknown|invalid) model\b/i;

/**
 * The account's backend turned the chosen model itself away (it is not on the account, or not served): a refusal status plus the
 * provider's model code or a message that names the model. Anything else that merely mentions a model is not this (an unsupported
 * parameter is "unsupported ... with this model"). Only 400, 404 and 422 count: all three are statuses the ledger reads as "the provider
 * looked at the request and refused it" (lib/engine/classify.ts), so this is a refusal before any work: failed, free.
 */
function isModelRejection(upstream: UpstreamError | null | undefined, status?: number): boolean {
  if (!upstream || (status !== 400 && status !== 404 && status !== 422)) return false;
  if (MODEL_REJECTION_CODES.has((upstream.code ?? "").toLowerCase()) || MODEL_REJECTION_CODES.has((upstream.type ?? "").toLowerCase())) return true;
  return MODEL_REJECTION_MESSAGE.test(upstream.message);
}

function normalizedCode(upstream: UpstreamError | null | undefined, status?: number, provider?: string) {
  // The in-process GPT OAuth client reports an unusable ChatGPT session in three ways (lib/codexBackend/session.ts).
  if (upstream?.code === "OAUTH_SESSION_REQUIRED") return "AUTH_CHATGPT_REQUIRED";
  if (upstream?.code === "OAUTH_SESSION_EXPIRED") return "AUTH_CHATGPT_EXPIRED";
  if (upstream?.code === "OAUTH_REFRESH_UNAVAILABLE") return "OAUTH_UNAVAILABLE";
  if (upstream?.code === "OAUTH_ACCESS_DENIED") return "OAUTH_ACCESS_DENIED";
  if (provider !== "api" && isModelRejection(upstream, status)) return "OAUTH_MODEL_UNAVAILABLE";
  const byCode = classifyUpstreamErrorCode(upstream?.code);
  if (byCode !== "UNKNOWN") return byCode;
  const byType = classifyUpstreamErrorCode(upstream?.type);
  if (byType !== "UNKNOWN") return byType;
  const byMessage = classifyUpstreamError(upstream?.message);
  if (byMessage !== "UNKNOWN") return byMessage;
  // The account's own answer by status: refused the login, or the usage limit / per-minute bucket is full.
  if (provider !== "api" && status === 401) return "AUTH_CHATGPT_EXPIRED";
  if (provider !== "api" && status === 429) return "OAUTH_RATE_LIMITED";
  return "RESPONSES_IMAGE_ERROR";
}

/**
 * A rejection with a message the app can classify: a 4xx the provider explained, or the in-process client's own report that the
 * login could not be renewed (a 503 raised before anything was sent).
 */
function isClientSideAccountFailure(status: number, upstream: UpstreamError | null | undefined): upstream is UpstreamError {
  if (upstream?.code === "OAUTH_REFRESH_UNAVAILABLE") return true;
  return status >= 400 && status < 500 && upstream != null && Boolean(upstream.message);
}

function safeUpstreamClientMessage(upstream: UpstreamError | null | undefined, status: number, provider?: string) {
  const code = normalizedCode(upstream, status, provider);
  if (code === "AUTH_CHATGPT_REQUIRED") return "ChatGPT account is not connected. Connect it in Settings > Account.";
  if (code === "AUTH_CHATGPT_EXPIRED") return "ChatGPT sign-in has expired. Log in again in Settings > Account.";
  if (code === "OAUTH_RATE_LIMITED") return "The connected ChatGPT account has reached its usage limit or is sending too fast.";
  if (code === "OAUTH_MODEL_UNAVAILABLE") return "The selected image model is not available to the connected ChatGPT account. Choose another model; nothing was generated.";
  if (code === "OAUTH_ACCESS_DENIED") return "The connected ChatGPT account does not allow this. The login is fine; check the account's plan or access.";
  if (upstream?.code === "OAUTH_REFRESH_UNAVAILABLE") return "The ChatGPT account service could not be reached to renew the login. Nothing was sent; try again in a moment.";
  if (code === "AUTH_API_KEY_INVALID") return "API key is invalid or unavailable.";
  if (code === "MODERATION_REFUSED") return "OpenAI refused the image request for safety reasons.";
  if (code === "INVALID_REQUEST") {
    return upstream?.param
      ? "OpenAI rejected the image request parameters."
      : "OpenAI rejected the image request.";
  }
  if (status === 401 || status === 403) return "OpenAI authentication failed.";
  if (status === 429) return "OpenAI rate limited the image request.";
  return "OpenAI rejected the image request.";
}

/**
 * Rate-limit kind and wait hint for a rejected GPT OAuth call, read from the raw upstream text
 * before the client message is redacted. Only the kind and a number leave this function.
 */
function rateLimitFieldsOf(ctx: RouteRuntimeContext, res: Response, upstream: UpstreamError | null, text: string) {
  const raw = upstream ? [upstream.message, upstream.code, upstream.type].filter(Boolean).join(" ") : text.slice(0, 2000);
  const { maxDelayMs } = oauthRateLimitRetryConfig(ctx?.config?.oauth?.rateLimitRetry);
  return oauthRateLimitFields(res.status, raw, res.headers, maxDelayMs, text);
}

function apiAuthorizationHeader(apiKey: string | undefined) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key) {
    throw makeError("API key is required for API provider image generation", {
      status: 401,
      code: "API_KEY_REQUIRED",
    });
  }
  if (/[\u0000-\u001f\u007f]/.test(key)) {
    throw makeError("API key contains invalid characters.", {
      status: 401,
      code: "AUTH_API_KEY_INVALID",
    });
  }
  return `Bearer ${key}`;
}

function isKnownResponsesError(value: unknown) {
  return Boolean(
    value &&
    typeof value === "object" &&
    (value as { imggen2ResponsesError?: unknown | undefined }).imggen2ResponsesError === true,
  );
}

async function getEndpoint(ctx: RouteRuntimeContext, provider: string | undefined, signal?: AbortSignal | null) {
  if (provider === "api") {
    return {
      url: "https://api.openai.com/v1/responses",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Authorization: apiAuthorizationHeader(ctx.apiKey),
      },
    };
  }
  await waitForOAuthReady(ctx, signal);
  // GPT OAuth: path only; oauthFetch picks the in-process Codex client or the configured proxy.
  return {
    url: null,
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
  };
}

function requestResponses(ctx: RouteRuntimeContext, url: string | null, init: RequestInit): Promise<Response> {
  return url ? fetch(url, init) : oauthFetch(ctx, "/v1/responses", init);
}

export interface PostResponsesArgs {
  ctx: RouteRuntimeContext;
  provider: string | undefined;
  scope: string;
  payload: unknown;
  requestId?: string | null | undefined;
  maxImages?: number | undefined;
  signal?: AbortSignal | null | undefined;
  onPartialImage?: ((partial: { b64: string | undefined; index: number | null | undefined }) => void) | null;
  onFinalImage?: FinalImageHandler | null | undefined;
}

function combineAbortSignals(signals: AbortSignal[]): AbortSignal {
  const only = signals[0];
  if (signals.length === 1 && only) return only;
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort();
      break;
    }
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  return controller.signal;
}

type TransportWait = <T>(run: () => Promise<T>) => Promise<T>;

function transportLifetime(ctx: RouteRuntimeContext, provider: string | undefined, parent?: AbortSignal | null) {
  if (provider !== "api") {
    const lifetime = createOAuthRequestDeadline(
      ctx.config?.oauth?.generationTimeoutMs ?? config.oauth.generationTimeoutMs, parent,
    );
    return { ...lifetime, wait: <T>(run: () => Promise<T>) => withOAuthAbort(run, lifetime.signal) };
  }
  // Preserve API's original scheduling (including negative values) and unraced callbacks.
  const timeoutMs = ctx?.config?.oauth?.generationTimeoutMs || 400 * 1000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: parent ? combineAbortSignals([controller.signal, parent]) : controller.signal,
    wait: <T>(run: () => Promise<T>) => run(),
    dispose: () => clearTimeout(timer),
  };
}

function transportAbortError(error: unknown, signal: AbortSignal, provider?: string, parent?: AbortSignal | null) {
  if (provider === "api") {
    return parent?.aborted
      ? makeError("Generation canceled", { status: 499, code: "GENERATION_CANCELED", cause: error })
      : makeError("Responses image generation timed out", { status: 504, code: "RESPONSES_IMAGE_TIMEOUT", cause: error });
  }
  const aborted = signal.aborted ? oauthAbortError(signal) : new OAuthJobAbort("request-timeout");
  return makeError(aborted.message, { status: aborted.status, code: aborted.code, cause: error });
}

async function readResponses(res: Response, args: PostResponsesArgs, wait: TransportWait) {
  const { ctx, provider, scope, requestId, maxImages = 1, onPartialImage = null, onFinalImage = null } = args;
  logEvent(scope, "response", { requestId, provider, status: res.status, contentType: res.headers.get("content-type") });
  noteGenerationResponse(requestId, "planner", {}, res.status);
  if (!res.ok) {
    const text = await wait(() => res.text());
    const upstream = parseOpenAIErrorBody(text);
    const rateLimit = provider === "api" ? {} : rateLimitFieldsOf(ctx, res, upstream, text);
    if (isClientSideAccountFailure(res.status, upstream)) {
      throw makeError(safeUpstreamClientMessage(upstream, res.status, provider), {
        status: res.status,
        code: normalizedCode(upstream, res.status, provider),
        upstreamBodyChars: text.length,
        upstreamCode: upstream.code,
        upstreamType: upstream.type,
        upstreamParam: upstream.param,
        upstreamMessageRedacted: true,
        ...rateLimit,
      });
    }
    const statusCode = normalizedCode(null, res.status, provider);
    throw makeError(`${provider === "api" ? "OpenAI API" : "OAuth proxy"} returned ${res.status}`, {
      status: res.status,
      ...(statusCode === "RESPONSES_IMAGE_ERROR" ? {} : { code: statusCode }),
      upstreamBodyChars: text.length,
      ...rateLimit,
    });
  }
  if (requestId) setJobPhase(requestId, "streaming");
  const contentType = res.headers.get("content-type") || "";
  return contentType.includes("text/event-stream")
    ? await wait(() => parseStream(res, { requestId, scope, maxImages, onPartialImage, onFinalImage }))
    : await wait(() => parseJson(res, maxImages, requestId));
}

export async function postResponses(args: PostResponsesArgs): Promise<ParsedResponsesResult> {
  const { ctx, provider, payload, signal = null } = args;
  const { url, headers } = await getEndpoint(ctx, provider, signal);
  const lifetime = transportLifetime(ctx, provider, signal);
  try {
    noteGenerationRequest(args.requestId, "planner");
    const res = await lifetime.wait(() => requestResponses(ctx, url, {
      method: "POST", headers: headers as Record<string, string>,
      signal: lifetime.signal, body: JSON.stringify(payload),
    }));
    return await readResponses(res, args, lifetime.wait);
  } catch (e) {
    const err = errInfo(e); noteGenerationFailure(args.requestId, "planner");
    if (err.name === "AbortError") throw transportAbortError(err.raw, lifetime.signal, provider, signal);
    if (isKnownResponsesError(err.raw)) throw err.raw;
    throw makeError("Responses request failed before receiving a response", {
      status: 502, code: "NETWORK_FAILED", errorName: err.name, upstreamMessageRedacted: true,
    });
  } finally {
    lifetime.dispose();
  }
}

export interface PostOAuthImagesArgs {
  ctx: RouteRuntimeContext;
  scope: string;
  kind: "generations" | "edits";
  /** JSON body for /v1/images/generations. */
  json?: Record<string, unknown> | undefined;
  /** Multipart body for /v1/images/edits. */
  form?: FormData | undefined;
  requestId?: string | null | undefined;
  signal?: AbortSignal | null | undefined;
  /** Called for each partial frame of a streamed render (the body asked for `stream` and `partial_images`). */
  onPartialImage?: ((partial: PartialImage) => void) | null | undefined;
}

export interface OAuthImagesResult {
  images: Array<{ b64: string }>;
  usage: Record<string, number> | null;
  background: string | null;
  outputFormat: string | null;
}

/**
 * A streamed render that stopped on its own limits or on an error event. The image may already be billed, so none of these is a
 * clean failure: the idle limit is a timeout, a coded stream error maps like an upstream error code, a transport break with no
 * code (undici `terminated`) is a stream error, and all are unknown to the ledger. The job deadline and a cancel (AbortError) go on to postOAuthImages unchanged.
 */
function streamFailure(error: unknown): unknown {
  const err = errInfo(error);
  if (err.name === "AbortError" || isKnownResponsesError(err.raw)) return error;
  if (!err.code) {
    return makeError("GPT OAuth image stream was interrupted", { status: 502, code: "RESPONSES_STREAM_ERROR", outcome: "unknown", errorName: err.name });
  }
  if (err.code === OAUTH_STREAM_IDLE_CODE) {
    return makeError("GPT OAuth image stream went quiet", { status: 504, code: "RESPONSES_IMAGE_TIMEOUT", cause: error });
  }
  const upstreamCode = safeDiagnosticLabel(err.code);
  const mapped = normalizedCode({ message: "", code: upstreamCode, type: null, param: null }, undefined, "oauth");
  return makeError("GPT OAuth image stream reported an error", {
    status: 502, code: mapped === "RESPONSES_IMAGE_ERROR" ? "RESPONSES_STREAM_ERROR" : mapped,
    upstreamCode, upstreamMessageRedacted: true,
  });
}

/**
 * The streamed render (`stream: true` + `partial_images`): partial frames go to the caller as they arrive and the result is the
 * final event's image. The idle limit (between chunks, not before the first: a large render is silent until its first frame, as
 * the non-stream wait was) and the job deadline (`signal`) end the read; a stream that closes without a completed image, or breaks
 * after the headers, is an outcome nobody saw (`outcome: "unknown"`), never a failure that invites a resend.
 */
async function readOAuthImageStream(res: Response, args: PostOAuthImagesArgs, wait: TransportWait, signal: AbortSignal): Promise<OAuthImagesResult> {
  const { scope, kind, requestId, onPartialImage } = args;
  let streamed: Awaited<ReturnType<typeof readImageStream>>;
  try {
    streamed = await wait(() => readImageStream(res, { requestId, scope, onPartialImage, idleMs: OAUTH_IMAGE_STREAM_IDLE_MS, firstIdleMs: 0, signal }));
  } catch (error) {
    throw streamFailure(error);
  }
  const { imageB64, completed, usage, eventCount } = streamed;
  logEvent(scope, "images_end", { requestId, kind, imageCount: imageB64 ? 1 : 0, events: eventCount, completed });
  if (!completed || !imageB64) {
    throw makeError("GPT OAuth image stream ended without a completed image", { status: 502, code: "RESPONSES_STREAM_ERROR", outcome: "unknown", eventCount });
  }
  return {
    images: [{ b64: imageB64 }],
    usage: usage && typeof usage === "object" ? usage as Record<string, number> : null,
    background: streamed.background,
    outputFormat: streamed.outputFormat,
  };
}

/**
 * Render through the GPT OAuth Images API (gpt-image-2 on the ChatGPT backend, called in
 * process by lib/codexBackend). Shares postResponses' endpoint readiness, timeout, cancellation and upstream
 * error classification so OAuth failures surface with the same codes as before.
 */
async function readOAuthImages(res: Response, args: PostOAuthImagesArgs, wait: TransportWait, signal: AbortSignal): Promise<OAuthImagesResult> {
  const { ctx, scope, kind, requestId } = args;
  logEvent(scope, "images_response", { requestId, kind, status: res.status }); noteGenerationResponse(requestId, "render", {}, res.status);
  if (res.ok && (res.headers.get("content-type") || "").includes("text/event-stream")) {
    return readOAuthImageStream(res, args, wait, signal);
  }
  const text = await wait(() => res.text());
  if (!res.ok) {
    const upstream = parseOpenAIErrorBody(text);
    const rateLimit = rateLimitFieldsOf(ctx, res, upstream, text);
    if (isClientSideAccountFailure(res.status, upstream)) {
      throw makeError(safeUpstreamClientMessage(upstream, res.status, "oauth"), {
        status: res.status,
        code: normalizedCode(upstream, res.status, "oauth"),
        upstreamBodyChars: text.length,
        upstreamCode: upstream.code,
        upstreamType: upstream.type,
        upstreamParam: upstream.param,
        upstreamMessageRedacted: true,
        ...rateLimit,
      });
    }
    const statusCode = normalizedCode(null, res.status, "oauth");
    throw makeError(`GPT OAuth returned ${res.status}`, {
      status: res.status,
      ...(statusCode === "RESPONSES_IMAGE_ERROR" ? {} : { code: statusCode }),
      upstreamBodyChars: text.length,
      ...rateLimit,
    });
  }
  let parsed: { data?: Array<{ b64_json?: unknown }>; usage?: Record<string, number>; background?: unknown; output_format?: unknown };
  try {
    parsed = JSON.parse(text); noteGenerationResponse(requestId, "render", parsed);
  } catch {
    throw makeError("GPT OAuth returned a non-JSON image response", { status: 502, upstreamBodyChars: text.length });
  }
  const images = (Array.isArray(parsed.data) ? parsed.data : [])
    .map((item) => (typeof item?.b64_json === "string" && item.b64_json ? { b64: item.b64_json } : null))
    .filter((item): item is { b64: string } => item !== null);
  logEvent(scope, "images_end", { requestId, kind, imageCount: images.length });
  return {
    images,
    usage: parsed.usage && typeof parsed.usage === "object" ? parsed.usage : null,
    background: typeof parsed.background === "string" ? parsed.background : null,
    outputFormat: typeof parsed.output_format === "string" ? parsed.output_format : null,
  };
}

export async function postOAuthImages(args: PostOAuthImagesArgs): Promise<OAuthImagesResult> {
  const { ctx, kind, json, form, signal = null } = args;
  await waitForOAuthReady(ctx, signal);
  const lifetime = transportLifetime(ctx, "oauth", signal);
  // From here the job's cancel no longer reaches this request, only its deadline does (detachedTransport.ts); a cancel that came first sends nothing.
  let endPost = () => {};
  try {
    endPost = beginTetheredPost(lifetime.signal, () => makeError("Generation canceled", { status: 499, code: "GENERATION_CANCELED" }));
    noteGenerationRequest(args.requestId, "render", form?.getAll("image").length ?? 0);
    const res = await lifetime.wait(() => oauthFetch(ctx, `/v1/images/${kind}`, {
      method: "POST",
      ...(json ? { headers: { "Content-Type": "application/json", ...(json.stream === true ? { Accept: "text/event-stream" } : {}) }, body: JSON.stringify(json) } : { body: form ?? null }),
      signal: lifetime.signal,
    }));
    return await readOAuthImages(res, args, lifetime.wait, lifetime.signal);
  } catch (e) {
    const err = errInfo(e); noteGenerationFailure(args.requestId, "render");
    if (err.name === "AbortError") throw transportAbortError(err.raw, lifetime.signal);
    if (isKnownResponsesError(err.raw)) throw err.raw;
    throw makeError("OAuth image request failed before receiving a response", {
      status: 502, code: "NETWORK_FAILED", errorName: err.name, upstreamMessageRedacted: true,
    });
  } finally {
    endPost();
    lifetime.dispose();
  }
}
