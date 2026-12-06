/**
 * GPT OAuth image lane on the Codex backend (the Codex image_gen shape).
 *
 * GPT-6 models on the ChatGPT backend cannot call the hosted image_generation tool, so the
 * lane runs in two steps, the way Codex's image_gen.imagegen does:
 *   1. plan  — the selected GPT-6 model gets HeiTuz's existing developer/user prompts plus a
 *              client function tool \`image_gen\` and writes the final prompt(s);
 *   2. render — each prompt goes to the Images API (OAUTH_RENDER_MODEL): /generations without
 *              input images, /edits with the edit source and references.
 * Direct mode skips the planner and renders the user's prompt verbatim.
 * The result keeps ParsedResponsesResult's shape so routes, SSE, history and error
 * diagnostics stay unchanged.
 */
import { config } from "../config.js";
import { createOAuthJobDeadline, throwIfOAuthAborted } from "./oauthJobDeadline.js";
import { logEvent } from "./logger.js";
import { notePlannerPrompts } from "./generationEvidence.js";
import { isLiveProbe } from "./liveProbe.js";
import type { RouteRuntimeContext } from "./runtimeContext.js";
import type {
  FinalImageHandler,
  ParsedFunctionCall,
  ParsedImage,
  ParsedResponsesResult,
  ResponseDiagnostics,
} from "./responsesParse.js";
import { postOAuthImages, postResponses } from "./responsesTransport.js";
import {
  createOAuthRateLimitBudget,
  oauthRateLimitRetryConfig,
  withOAuthRateLimitRetry,
  type OAuthRateLimitBudget,
} from "./oauthRateLimit.js";

export const OAUTH_IMAGE_TOOL = "image_gen";
export const OAUTH_RENDER_MODEL = "gpt-image-2.6-sunburst";
/**
 * App input-image cap: 16. On gpt-image-2, measured 2026-10-15 (live matrix A40): 16 references were accepted and all parts reached the render.
 * This is not a measurement of gpt-image-2.6-sunburst. Admission holds a request to this cap
 * (lib/modelCapabilities.ts `laneMaxReferences`); nothing here trims. The edit source and a `guide` mask each take one of the 16.
 */
export const OAUTH_MAX_EDIT_IMAGES = 16;
const RENDER_CONCURRENCY = 3;
/**
 * Automatic resends of a rejected image-lane request (plan, render), 429 included. Fixed at 0,
 * not a setting: the image POST has no idempotency key, so a resend may bill twice. Timeouts,
 * 5xx and lost responses are likewise never resent. Only the 401 token refresh in the transport
 * replays, because a 401 is rejected before any work.
 */
const IMAGE_LANE_REPLAYS = 0;
const IMAGES_QUALITY = new Set(["low", "medium", "high"]);
const IMAGES_OUTPUT_FORMATS = new Set(["png", "jpeg", "webp"]);
/** `output_compression` only means something to the lossy formats. */
const LOSSY_OUTPUT_FORMATS = new Set(["jpeg", "webp"]);

const PLANNER_NOTE = [
  "",
  "",
  "Rendering: HeiTuz renders images through the image_gen function tool. Put the final image prompt in its arguments; the renderer sees only that prompt and the attached images, so include every visual detail it needs.",
  "Call image_gen exactly once. Never answer with text instead of calling it.",
].join("\n");

const SEQUENCE_NOTE = (n: number) =>
  `\nFor this request call image_gen once with \`prompts\`: an ordered array of 1 to ${n} stage prompts. Each entry becomes one separate output image.`;

export interface OAuthPlanImage {
  b64: string;
  mime: string;
}

export interface OAuthImageJob {
  ctx: RouteRuntimeContext;
  scope: string;
  requestId?: string | null | undefined;
  signal?: AbortSignal | null | undefined;
  model: string;
  mode: string;
  reasoningEffort: string;
  webSearchEnabled: boolean;
  developerPrompt: string;
  userText: string;
  /** Prompt rendered as-is in Direct mode. */
  directPrompt: string;
  /** Images the planner sees and the renderer edits from, in order (edit source first). */
  images: OAuthPlanImage[];
  /**
   * Edit mask for the render form's own `mask` field (`imageLane.maskField: "native"`). It is not an input slot: the planner
   * still sees it as a trailing guide image, and the render sends it beside `images`, never among them.
   */
  mask?: OAuthPlanImage | undefined;
  maxImages: number;
  quality?: string | undefined;
  size?: string | undefined;
  moderation?: string | undefined;
  background?: string | undefined;
  /** Render `output_format`: png, jpeg or webp. Anything else is left to the backend default. */
  outputFormat?: string | undefined;
  /** Render `output_compression` (0-100). Sent only with `imageLane.outputCompression` on and a jpeg/webp format. */
  outputCompression?: number | undefined;
  /**
   * Partial frames: with `imageLane.partialImages` on and a listener (`onPartialImage`), each render asks for `stream` and
   * `partial_images` and the frames go to the listener. This is what the caller wants at most (0 = none: nobody is watching);
   * absent takes the switch's count. The switch is the ceiling.
   */
  partialImages?: number | undefined;
  onPartialImage?: ((partial: { b64: string | undefined; index: number | null | undefined }) => void) | null | undefined;
  onFinalImage?: FinalImageHandler | null | undefined;
}

export interface OAuthImageJobResult extends ParsedResponsesResult {
  originalIndexes?: number[];
  error?: unknown;
}

/** Point every hosted-tool mention in HeiTuz's prompts at the client function tool. */
export function toFunctionToolWording(text: string): string {
  return text.replace(/image_generation_call/g, "image_gen call").replace(/image_generation/g, "image_gen");
}

export function imageGenTool(maxImages: number) {
  const sequence = maxImages > 1;
  return {
    type: "function",
    name: OAUTH_IMAGE_TOOL,
    description: sequence
      ? "Render the requested image sequence. Call once with one prompt per output image."
      : "Render the final image. Call once with the complete image prompt.",
    parameters: sequence
      ? {
          type: "object",
          properties: {
            prompts: {
              type: "array",
              items: { type: "string" },
              minItems: 1,
              maxItems: maxImages,
              description: "Ordered stage prompts, one per output image.",
            },
          },
          required: ["prompts"],
          additionalProperties: false,
        }
      : {
          type: "object",
          properties: { prompt: { type: "string", description: "Complete image prompt to render." } },
          required: ["prompt"],
          additionalProperties: false,
        },
    strict: false,
  };
}

export function buildPlannerPayload(job: OAuthImageJob, retry = false) {
  const note = PLANNER_NOTE + (job.maxImages > 1 ? SEQUENCE_NOTE(job.maxImages) : "")
    + (retry ? "\nThe previous attempt did not call image_gen. Call it now." : "");
  const text = toFunctionToolWording(job.userText);
  const planned = job.mask ? [...job.images, job.mask] : job.images;
  const content = planned.length
    ? [
        ...planned.map((image) => ({ type: "input_image", image_url: `data:${image.mime};base64,${image.b64}` })),
        { type: "input_text", text },
      ]
    : text;
  return {
    model: job.model,
    input: [
      { role: "developer", content: toFunctionToolWording(job.developerPrompt) + note },
      { role: "user", content },
    ],
    tools: [...(job.webSearchEnabled ? [{ type: "web_search" }] : []), imageGenTool(job.maxImages)],
    reasoning: { effort: job.reasoningEffort },
    stream: true,
  };
}

/** Read the planner's image_gen calls into an ordered prompt list, capped at maxImages. */
export function promptsFromCalls(calls: ParsedFunctionCall[] | undefined, maxImages: number): string[] {
  const prompts: string[] = [];
  for (const call of calls ?? []) {
    if (call.name !== OAUTH_IMAGE_TOOL) continue;
    let args: unknown;
    try { args = JSON.parse(call.arguments || "{}"); } catch { continue; }
    if (!args || typeof args !== "object") continue;
    const record = args as { prompt?: unknown; prompts?: unknown };
    if (Array.isArray(record.prompts)) {
      for (const entry of record.prompts) if (typeof entry === "string" && entry.trim()) prompts.push(entry.trim());
    } else if (typeof record.prompt === "string" && record.prompt.trim()) {
      prompts.push(record.prompt.trim());
    }
  }
  return prompts.slice(0, Math.max(1, maxImages));
}

/** Frames to ask of a render: up to the switch's count while a listener exists, 0 otherwise (no streaming, no extra tokens). */
function partialFrameCount(job: Pick<OAuthImageJob, "partialImages" | "onPartialImage"> & { ctx?: OAuthImageJob["ctx"] }): number {
  if (isLiveProbe() && typeof job.onPartialImage === "function" && Number.isInteger(job.partialImages) && (job.partialImages ?? 0) > 0) return job.partialImages!;
  const ceiling = job.ctx?.config?.imageLane?.partialImages ?? 0;
  return typeof job.onPartialImage === "function" ? Math.max(0, Math.min(ceiling, job.partialImages ?? ceiling)) : 0;
}

/** Map HeiTuz's request fields onto what the OAuth Images API accepts. */
export function renderFields(
  job: Pick<OAuthImageJob, "quality" | "size" | "background" | "moderation" | "outputFormat" | "outputCompression" | "partialImages" | "onPartialImage"> & { ctx?: OAuthImageJob["ctx"] },
) {
  const fields: Record<string, string | number | boolean> = {};
  const quality = job.quality === "xhigh" || job.quality === "max" ? "high" : job.quality;
  if (quality && IMAGES_QUALITY.has(quality)) fields.quality = quality;
  if (job.size && job.size !== "auto" && /^\d+x\d+$/.test(job.size)) fields.size = job.size;
  if (job.background && ["transparent", "opaque", "auto"].includes(job.background)) fields.background = job.background;
  // Measured on gpt-image-2, 2026-09-25: moderation "low" returned 200 and one image; not remeasured on 2.6.
  if (job.moderation === "auto" || job.moderation === "low") fields.moderation = job.moderation;
  const format = job.outputFormat && IMAGES_OUTPUT_FORMATS.has(job.outputFormat) ? job.outputFormat : undefined;
  if (format) fields.output_format = format;
  // Not measured on the Codex backend (plan check C2): sent only while the switch is on.
  const compression = job.outputCompression;
  if (job.ctx?.config?.imageLane?.outputCompression === true && format && LOSSY_OUTPUT_FORMATS.has(format)
    && typeof compression === "number" && Number.isInteger(compression) && (isLiveProbe() || (compression >= 0 && compression <= 100))) {
    fields.output_compression = compression;
  }
  // Not measured on the Codex backend (plan check C4): asked only while the switch is on and someone is listening.
  const frames = partialFrameCount(job);
  if (frames > 0) Object.assign(fields, { stream: true, partial_images: frames });
  return fields;
}

/** A transparent background cannot be rendered as JPEG; refuse before anything is posted. */
function assertRenderFormat(job: Pick<OAuthImageJob, "background" | "outputFormat">) {
  if (job.background === "transparent" && job.outputFormat === "jpeg") {
    throw Object.assign(
      new Error('a transparent background requires an alpha-capable output format (png, webp); received "jpeg"'),
      { status: 400, code: "TRANSPARENT_FORMAT_CONFLICT" },
    );
  }
}

function extensionFor(mime: string) {
  return mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png";
}

/** Surface rejected generation requests, tagged with `rateLimit`/`retryAfterMs`; a new attempt needs a user action. */
function withRateLimitBackoff<T>(job: OAuthImageJob, budget: OAuthRateLimitBudget, stage: "plan" | "render", request: () => Promise<T>) {
  return withOAuthRateLimitRetry(request, {
    config: { ...oauthRateLimitRetryConfig(job.ctx?.config?.oauth?.rateLimitRetry), maxRetries: IMAGE_LANE_REPLAYS },
    budget,
    signal: job.signal,
    onRetry: (info) => logEvent(job.scope, "rate_limit_retry", { requestId: job.requestId, stage, ...info }),
    onExhausted: (info) => logEvent(job.scope, "rate_limit_exhausted", { requestId: job.requestId, stage, ...info }),
  });
}

async function renderOne(job: OAuthImageJob, budget: OAuthRateLimitBudget, prompt: string) {
  return withRateLimitBackoff(job, budget, "render", () => renderOnce(job, prompt));
}

async function renderOnce(job: OAuthImageJob, prompt: string, count = 1) {
  const fields = renderFields(job);
  if (!job.images.length) {
    return postOAuthImages({
      ctx: job.ctx,
      scope: job.scope,
      kind: "generations",
      json: { model: OAUTH_RENDER_MODEL, prompt, n: count, ...fields },
      requestId: job.requestId,
      signal: job.signal,
      onPartialImage: fields.stream ? job.onPartialImage : null,
    });
  }
  const form = new FormData();
  form.set("model", OAUTH_RENDER_MODEL);
  form.set("prompt", prompt);
  for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
  if (count > 1) form.set("n", String(count));
  job.images.forEach((image, index) => {
    const blob = new Blob([Buffer.from(image.b64, "base64")], { type: image.mime });
    form.append("image", blob, `input-${index + 1}.${extensionFor(image.mime)}`);
  });
  if (job.mask) form.set("mask", new Blob([Buffer.from(job.mask.b64, "base64")], { type: job.mask.mime }), "mask.png");
  return postOAuthImages({
    ctx: job.ctx, scope: job.scope, kind: "edits", form, requestId: job.requestId, signal: job.signal,
    onPartialImage: fields.stream ? job.onPartialImage : null,
  });
}

function addUsage(target: Record<string, number>, usage: Record<string, unknown> | null | undefined) {
  for (const [key, value] of Object.entries(usage ?? {})) {
    if (typeof value === "number") target[key] = (target[key] ?? 0) + value;
  }
}

function emptyDiagnostics(): ResponseDiagnostics {
  return {
    eventTypes: {},
    streamStats: {
      chunkCount: 0, bytesRead: 0, maxChunkBytes: 0, lfBoundaryCount: 0, crlfBoundaryCount: 0,
      parseSkipCount: 0, finalBufferChars: 0, sawDoneSentinel: false, sawResponseCompleted: false,
    },
    outputItemSummary: [],
    imageCallSeen: false,
    imageCallCompleted: false,
    imageCallFailed: false,
    imageResultCount: 0,
    webSearchCallSeen: false,
    messageOutputSeen: false,
    outputTextChars: 0,
  };
}

async function plan(job: OAuthImageJob, budget: OAuthRateLimitBudget) {
  let result = await withRateLimitBackoff(job, budget, "plan", () => postResponses({
    ctx: job.ctx, provider: "oauth", scope: `${job.scope}-plan`, requestId: job.requestId,
    signal: job.signal, maxImages: 0, payload: buildPlannerPayload(job),
  }));
  let prompts = promptsFromCalls(result.functionCalls, job.maxImages);
  if (!prompts.length) {
    logEvent(job.scope, "plan_retry", { requestId: job.requestId, events: result.eventCount });
    result = await withRateLimitBackoff(job, budget, "plan", () => postResponses({
      ctx: job.ctx, provider: "oauth", scope: `${job.scope}-plan`, requestId: job.requestId,
      signal: job.signal, maxImages: 0, payload: buildPlannerPayload(job, true),
    }));
    prompts = promptsFromCalls(result.functionCalls, job.maxImages);
  }
  notePlannerPrompts(job.requestId, prompts.length); return { result, prompts };
}

type Settled = { status: "done"; value: Awaited<ReturnType<typeof renderOne>> } | { status: "failed"; error: unknown };

function startRenders(job: OAuthImageJob, budget: OAuthRateLimitBudget, prompts: string[]) {
  const slots = prompts.map(() => {
    let resolve!: (value: Settled) => void;
    const promise = new Promise<Settled>((r) => { resolve = r; });
    return { promise, resolve };
  });
  let cursor = 0;
  const worker = async () => {
    while (cursor < prompts.length) {
      const index = cursor++;
      try {
        slots[index]?.resolve({ status: "done", value: await renderOne(job, budget, prompts[index] as string) });
      } catch (error) {
        slots[index]?.resolve({ status: "failed", error });
      }
    }
  };
  const workers = Array.from({ length: Math.min(RENDER_CONCURRENCY, prompts.length) }, () => worker());

  return { slots, workers };
}

interface RenderContext {
  prompts: string[];
  direct: boolean;
  eventTypes: Record<string, number>;
  usage: Record<string, number>;
  kind: string;
}

async function collectRenders(job: OAuthImageJob, batch: ReturnType<typeof startRenders>, context: RenderContext) {
  const { prompts, direct, eventTypes, usage, kind } = context;
  const images: ParsedImage[] = [];
  const originalIndexes: number[] = [];
  let firstError: unknown;
  // Deliver in stage order so sequences persist and stream in the order the planner wrote them.
  for (const [index, slot] of batch.slots.entries()) {
    const settled = await slot.promise;
    eventTypes[kind] = (eventTypes[kind] ?? 0) + 1;
    if (settled.status === "failed") {
      firstError ??= settled.error;
      logEvent(job.scope, "render_failed", { requestId: job.requestId, index });
      continue;
    }
    addUsage(usage, settled.value.usage);
    const b64 = settled.value.images[0]?.b64;
    if (!b64) continue;
    // A response without output_format still came from the format the request asked for.
    const format = settled.value.outputFormat ?? job.outputFormat;
    const image: ParsedImage = { b64, revisedPrompt: direct ? null : (prompts[index] as string) };
    if (format && IMAGES_OUTPUT_FORMATS.has(format)) image.mime = `image/${format}`;
    images.push(image);
    originalIndexes.push(index);
    await job.onFinalImage?.(image, index);
  }
  await Promise.all(batch.workers);
  return { images, originalIndexes, firstError };
}

async function runOAuthImageJobWithinDeadline(job: OAuthImageJob, budget: OAuthRateLimitBudget): Promise<OAuthImageJobResult> {
  // Direct mode renders the user's prompt verbatim, but a multi-image request still needs one
  // prompt per stage, so it goes through the planner (its user text already carries the
  // sequence instructions and the Direct fidelity rule).
  const direct = job.mode === "direct" && job.maxImages <= 1;
  const planned = direct
    ? { result: null, prompts: Array.from({ length: Math.max(1, job.maxImages) }, () => job.directPrompt) }
    : await plan(job, budget);
  const base = planned.result;
  const usage: Record<string, number> = {};
  addUsage(usage, base?.usage);
  const eventTypes: Record<string, number> = { ...(base?.eventTypes ?? {}) };
  const diagnostics = base?.diagnostics ? { ...base.diagnostics } : emptyDiagnostics();
  const kind = job.images.length ? "images.edits" : "images.generations";
  logEvent(job.scope, "plan_done", { requestId: job.requestId, direct, prompts: planned.prompts.length });

  const batch = startRenders(job, budget, planned.prompts);
  const { images, originalIndexes, firstError } = await collectRenders(job, batch, {
    prompts: planned.prompts, direct, eventTypes, usage, kind,
  });
  // A single render has no partial result to return: surface its own error.
  if (planned.prompts.length === 1 && firstError !== undefined) throw firstError;
  diagnostics.eventTypes = eventTypes;
  diagnostics.imageCallSeen = planned.prompts.length > 0;
  diagnostics.imageCallCompleted = images.length > 0;
  diagnostics.imageCallFailed = firstError !== undefined;
  diagnostics.imageResultCount = images.length;
  return {
    images,
    usage: Object.keys(usage).length ? usage : null,
    webSearchCalls: base?.webSearchCalls ?? 0,
    eventCount: (base?.eventCount ?? 0) + planned.prompts.length,
    eventTypes,
    extraIgnored: 0,
    text: base?.text ?? null,
    diagnostics,
    ...(base?.functionCalls ? { functionCalls: base.functionCalls } : {}),
    ...(originalIndexes.length !== planned.prompts.length || firstError !== undefined ? { originalIndexes } : {}),
    ...(firstError !== undefined ? { error: firstError } : {}),
  };
}

export async function runOAuthImageJob(job: OAuthImageJob): Promise<OAuthImageJobResult> {
  assertRenderFormat(job);
  const lifetime = createOAuthJobDeadline(
    job.ctx.config?.oauth?.generationTimeoutMs ?? config.oauth.generationTimeoutMs, job.signal,
  );
  try {
    throwIfOAuthAborted(lifetime.signal);
    return await runOAuthImageJobWithinDeadline(
      { ...job, signal: lifetime.signal }, createOAuthRateLimitBudget(lifetime.timeoutMs),
    );
  } finally {
    lifetime.dispose();
  }
}

/**
 * Direct mode, `count` images of the one prompt in a single render request (`n: count`; imageLane.batchN). The planner is skipped and
 * the request is never resent. The answer may carry fewer images than asked and says nothing else about it; the caller settles that.
 * Frames are one image's stream, so a batch never asks for them. Usage is the request's total and stays on the first image (plan check C5).
 */
export async function runOAuthDirectBatch(job: OAuthImageJob, count: number): Promise<{ images: ParsedImage[]; usage: Record<string, number> | null }> {
  assertRenderFormat(job);
  const lifetime = createOAuthJobDeadline(
    job.ctx.config?.oauth?.generationTimeoutMs ?? config.oauth.generationTimeoutMs, job.signal,
  );
  try {
    throwIfOAuthAborted(lifetime.signal);
    // A batch asks for no partial frames: k images share one request, so a progress listener sees only the finished answer.
    const scoped = { ...job, signal: lifetime.signal, onPartialImage: null };
    const budget = createOAuthRateLimitBudget(lifetime.timeoutMs);
    const rendered = await withRateLimitBackoff(scoped, budget, "render", () => renderOnce(scoped, job.directPrompt, count));
    const format = rendered.outputFormat ?? job.outputFormat;
    const mime = format && IMAGES_OUTPUT_FORMATS.has(format) ? `image/${format}` : undefined;
    logEvent(job.scope, "batch_done", { requestId: job.requestId, asked: count, images: rendered.images.length });
    // Images past `count` were billed with the answer but are not stored; batch_done above records asked and received.
    return { images: rendered.images.slice(0, count).map(({ b64 }) => ({ b64, revisedPrompt: null, ...(mime ? { mime } : {}) })), usage: rendered.usage };
  } finally {
    lifetime.dispose();
  }
}
