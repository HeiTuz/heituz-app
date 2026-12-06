import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../../config.js";
import {
  GROK_VIDEO_MODEL_15, GROK_VIDEO_MODEL_15_PREVIEW_ALIAS,
  validateVideoResolutionForRequest, type VideoResolution,
} from "../../lib/imageModels.js";
import { VIDEO_CLIENT_TIMEOUT_MS } from "../../lib/videoClientTimeouts.js";
import { type ParsedArgs } from "./args.js";
import { resolveHistoryReference, resolveServer, request, fetchServer } from "./client.js";
import { loadCliDefaults } from "./config-store.js";
import { resolveTarget, type ModelCatalog, type ResolveResult } from "./modelResolver.js";
import { color, die, err, exitCodeForError, fail, json, out } from "./output.js";
import { createCliRequestId } from "./recover-output.js";
import { downloadTarget, isResultFileError, placeResultFile } from "./resultFiles.js";
import { streamSse, sseFields } from "./sse.js";

const VALID_RESOLUTIONS = new Set(["480p", "720p", "1080p"]);
const VALID_ASPECT_RATIOS = new Set(["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "auto"]);
// Shared client ceiling (see lib/videoClientTimeouts.ts).
const VIDEO_TIMEOUT_MS = VIDEO_CLIENT_TIMEOUT_MS;

type ResolvedTarget = Extract<ResolveResult, { ok: true }>;
type VideoContext = { server: { base: string }; catalog: ModelCatalog; target: ResolvedTarget; prompt: string };
type CoreOptions = { duration: number; resolution: string; aspectRatio: string };
function parseInteger(value: unknown, fallback: number, label: string): number {
  const raw = value === undefined ? String(fallback) : String(value);
  if (!/^\d+$/.test(raw)) die(2, `${label} must be an integer`);
  return Number(raw);
}

function renderBar(pct: number): string {
  const width = 20;
  const filled = Math.round((pct / 100) * width);
  return color.green("█".repeat(filled)) + color.dim("░".repeat(width - filled));
}

function failServer(jsonMode: boolean, error: unknown): never {
  const code = (error as { code?: string })?.code ?? "SERVER_REQUEST_FAILED";
  const message = (error as Error)?.message || "server unreachable";
  if (code !== "SERVER_UNREACHABLE") fail({ json: jsonMode, code, message, exitCode: exitCodeForError(error) });
  if (jsonMode) err("Hint: start the server with `heituz serve`.");
  fail({ json: jsonMode, code: "SERVER_UNREACHABLE", message: `${message}\nHint: run heituz serve`, exitCode: 3 });
}

async function fetchCatalog(args: ParsedArgs) {
  try {
    const server = await resolveServer({ serverFlag: args.server });
    const catalog = await request(server.base, "/api/models", { timeoutMs: 5000 }) as ModelCatalog;
    return { server, catalog };
  } catch (error) {
    failServer(Boolean(args.json), error);
  }
}

function resolveVideoTarget(args: ParsedArgs, catalog: ModelCatalog): ResolvedTarget {
  const rawModel = args.model ? String(args.model) : undefined;
  const model = rawModel === GROK_VIDEO_MODEL_15_PREVIEW_ALIAS
    ? GROK_VIDEO_MODEL_15
    : rawModel?.endsWith(`/${GROK_VIDEO_MODEL_15_PREVIEW_ALIAS}`)
      ? rawModel.replace(GROK_VIDEO_MODEL_15_PREVIEW_ALIAS, GROK_VIDEO_MODEL_15)
      : rawModel;
  const result = resolveTarget("video", {
    model,
    provider: args.provider ? String(args.provider) : undefined,
  }, catalog, loadCliDefaults());
  if (!result.ok) fail({ json: Boolean(args.json), code: result.code, message: result.message, ...(result.extra ? { extra: result.extra } : {}) });
  return result;
}

function validateCoreOptions(args: ParsedArgs, refs: string[], model: string, lane: string) {
  const duration = parseInteger(args.duration, 5, "--duration");
  if (duration < 1 || duration > 15) die(2, "--duration must be between 1 and 15");
  const resolution = String(args.resolution ?? "480p");
  if (!VALID_RESOLUTIONS.has(resolution)) die(2, "--resolution must be one of: 480p, 720p, 1080p");
  const aspectRatio = String(args["aspect-ratio"] ?? "auto");
  if (!VALID_ASPECT_RATIOS.has(aspectRatio)) die(2, "--aspect-ratio must be one of: 1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3, auto");
  if (refs.length > 7) die(2, "max 7 --ref attachments for video");
  const asReference = Boolean(args["as-reference"]);
  const mode = refs.length === 0
    ? ("text-to-video" as const)
    : refs.length === 1 && !asReference
      ? ("image-to-video" as const)
      : ("reference-to-video" as const);
  // Resolution rules belong to Grok's model roster. A comfy workflow's frame
  // size is whatever its own graph says, so checking it against that table
  // would reject perfectly valid workflows by name alone.
  if (lane === "comfy") return { duration, resolution, aspectRatio };
  const check = validateVideoResolutionForRequest(model, resolution as VideoResolution, mode, { allowTextCanvasShim: true });
  if (!("ok" in check)) die(2, check.error);
  return { duration, resolution, aspectRatio };
}

async function coreReferences(serverBase: string, refs: string[], jsonMode: boolean): Promise<string[]> {
  let latestPromise: Promise<string> | undefined;
  return Promise.all(refs.map(async (path) => {
    if (path === "@last") latestPromise ||= resolveHistoryReference(serverBase, path);
    let resolved = path === "@last" ? await latestPromise! : path;
    if (path === "@last") resolved = join(config.storage.generatedDir, resolved);
    return (await readFile(resolved)).toString("base64");
  })).catch((error: unknown) => {
    const typed = error as { code?: string | undefined; message?: string | undefined };
    return fail({ json: jsonMode, code: typed.code ?? "REFERENCE_FAILED", message: typed.message || String(error),
      exitCode: typed.code === "HISTORY_EMPTY" ? 5 : exitCodeForError(error) });
  });
}

function coreBody(args: ParsedArgs, context: VideoContext, options: CoreOptions, references: string[], requestId: string) {
  const body: Record<string, unknown> = { prompt: context.prompt, provider: context.target.lane,
    duration: options.duration, resolution: options.resolution, aspectRatio: options.aspectRatio,
    requestId, model: context.target.model };
  if (args["planner-model"]) body.plannerModel = args["planner-model"];
  if (args.bg) body.backgroundPreset = String(args.bg);
  if (args.storyboard) body.storyboard = true;
  if (args.session) body.sessionId = args.session;
  if (args.topic) body.topic = args.topic;
  // Voice ids pass through unvalidated on purpose: xAI owns the roster (and custom
  // voices), and its rejection names every accepted value.
  const voices = (Array.isArray(args.voice) ? args.voice : args.voice ? [args.voice] : []) as string[];
  if (voices.length > 0) body.referenceAudios = voices.map((v) => String(v));
  // One `--ref` animates that image by default; `--as-reference` says to treat it as a
  // guide for a new scene instead. Two or more can only be guides. This mirrors the app,
  // where the same choice appears whenever exactly one reference is attached.
  const asReference = Boolean(args["as-reference"]);
  if (references.length === 1 && !asReference) body.sourceImage = references[0];
  else if (references.length > 0) body.referenceImages = references;
  return body;
}

export function failVideoRequest(args: ParsedArgs, requestId: string, error: unknown): never {
  const detail = error instanceof Error ? error.message : String(error);
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "VIDEO_FAILED";
  const server = args.server ? ` --server ${String(args.server)}` : "";
  const hint = `Check jobs: heituz ps --terminal --json${server}; run status: heituz run status ${requestId} --json${server}`;
  return fail({ json: Boolean(args.json), code, message: `${detail}\nrequestId: ${requestId}\n${hint}`,
    extra: { requestId, hint }, exitCode: exitCodeForError(error) });
}

export async function consumeCoreSse(url: string, body: Record<string, unknown>, args: ParsedArgs, requestId: string) {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutMs = parseInteger(args.timeout, VIDEO_TIMEOUT_MS / 1000, "--timeout") * 1000;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const onSignal = () => { controller.abort(); process.exit(130); };
  process.once("SIGINT", onSignal); process.once("SIGTERM", onSignal);
  let done: Record<string, unknown> | null = null; let lastProgress = -1;
  try {
    for await (const event of streamSse(url, { body, signal: controller.signal, headers: { "X-Request-Id": requestId } })) {
      const data = sseFields(event.data);
      if (event.event === "planning" && !args.json) {
        out(color.dim("[planning] preparing video generation..."));
      } else if (event.event === "submitted" && !args.json) {
        out(color.dim(`[submitted] xai request: ${data.xaiVideoRequestId || "..."}`));
      } else if (event.event === "progress") {
        const progress = typeof data.progress === "number" ? Math.round(data.progress * 100) : null;
        if (progress !== null && progress !== lastProgress && !args.json) {
          process.stdout.write(`\r  ${renderBar(progress)} ${progress}%`);
          lastProgress = progress;
        }
      } else if (event.event === "done") {
        if (!args.json && lastProgress >= 0) process.stdout.write("\n");
        done = data;
      } else if (event.event === "error") {
        if (!args.json && lastProgress >= 0) process.stdout.write("\n");
        failVideoRequest(args, requestId, Object.assign(
          new Error(`video error: ${data.error || event.data}${data.guidance ? `\n${data.guidance}` : ""}${data.code ? ` (${data.code})` : ""}`),
          { code: data.code || "VIDEO_FAILED" }));
      }
    }
    if (timedOut) failVideoRequest(args, requestId, Object.assign(new Error("video wait timed out"),
      { name: "TimeoutError", code: "VIDEO_TIMEOUT" }));
  } catch (error) {
    if (!args.json && lastProgress >= 0) process.stdout.write("\n");
    if (!(error instanceof Error)) throw error;
    failVideoRequest(args, requestId, error);
  } finally {
    clearTimeout(timer); process.off("SIGINT", onSignal); process.off("SIGTERM", onSignal);
  }
  return done;
}

async function runCoreVideo(args: ParsedArgs, context: VideoContext): Promise<void> {
  const refs = (Array.isArray(args.ref) ? args.ref : []) as string[];
  const options = validateCoreOptions(args, refs, context.target.model, context.target.lane);
  const references = await coreReferences(context.server.base, refs, Boolean(args.json));
  const requestId = createCliRequestId("req_cli_video");
  const done = await consumeCoreSse(`${context.server.base}/api/video/generate`, coreBody(args, context, options, references, requestId), args, requestId);
  if (!done?.filename) failVideoRequest(args, requestId, new Error("server did not return a video filename"));
  const filename = String(done.filename);
  let target: string;
  try {
    target = downloadTarget({ ...(args.out ? { out: String(args.out) } : {}),
      ...(args["out-dir"] ? { outDir: String(args["out-dir"]) } : {}), fallbackDir: config.storage.generatedDir, filename }) as string;
  } catch (error) {
    if (!isResultFileError(error)) throw error;
    return failVideoRequest(args, requestId, error);
  }
  const response = await fetchServer(context.server.base, String(done.url || `/generated/${encodeURIComponent(filename)}`),
    { signal: AbortSignal.timeout(parseInteger(args.timeout, VIDEO_TIMEOUT_MS / 1000, "--timeout") * 1000) })
    .catch((error: unknown) => failVideoRequest(args, requestId, error));
  if (!response.ok) failVideoRequest(args, requestId, new Error(`failed to download video: HTTP ${response.status}`));
  try {
    await placeResultFile(target, Buffer.from(await response.arrayBuffer()), filename);
  } catch (error) {
    return failVideoRequest(args, requestId, error);
  }
  if (args.json) json({ ok: true, requestId: done.requestId, path: target, filename, elapsed: done.elapsed,
    video: done.video, revisedPrompt: done.revisedPrompt });
  else { out(color.green("✓ ") + target); if (done.elapsed) out(color.dim(`elapsed ${done.elapsed}s`));
    if (done.revisedPrompt) out(color.dim(`revised: ${String(done.revisedPrompt).slice(0, 80)}`)); }
}

export async function runVideoGenerate(args: ParsedArgs, prompt: string): Promise<void> {
  if (parseInteger(args.timeout, VIDEO_TIMEOUT_MS / 1000, "--timeout") < 1) die(2, "--timeout must be at least 1");
  const { server, catalog } = await fetchCatalog(args);
  const target = resolveVideoTarget(args, catalog);
  return runCoreVideo(args, { server, catalog, target, prompt });
}
