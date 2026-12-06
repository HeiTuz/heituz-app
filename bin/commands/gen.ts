import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { config } from "../../config.js";
import { parsePngInfo } from "../../lib/pngInfo.js";
import { sizeDrifted } from "../../lib/sizeNudge.js";
import { errInfo } from "../../lib/errInfo.js";
import { parseArgs, type ParsedArgs } from "../lib/args.js";
import { resolveServer, request, normalizeGenerate } from "../lib/client.js";
import { fileToDataUri, dataUriToFile, defaultOutName, readStdin } from "../lib/files.js";
import { loadCliDefaults } from "../lib/config-store.js";
import { resolveTarget, type ModelCatalog, type ResolveResult } from "../lib/modelResolver.js";
import { out, color, err, exitCodeForError, fail, json } from "../lib/output.js";
import { recoverGeneratedOutputs, formatRecoveryHint } from "../lib/recover-output.js";
import { CLASSIC_IDENTITY_FLAGS, CLASSIC_IDENTITY_HELP, classicIdentity } from "../lib/classicCli.js";
import { reportRun, runOf, sentFailure, sentWithoutAnswer, reportAfterInterruption, type Report } from "../lib/runReport.js";
import { serverFilesOf, serverPathOf } from "../lib/serverResultPaths.js";
import { deriveProviderIds } from "../../lib/providers/derive.js";
import { laneBilling } from "../../lib/laneBilling.js";
import { checkDirectSpendCap } from "../lib/workflowSpend.js";
import { BACKGROUND_PRESETS } from "../../lib/backgroundPresets.js";
import { NAI_CLI_FLAGS, NAI_CLI_HELP, finalizeNaiCliTarget, parseNaiCliOptions,
  unwrapNaiCliResult, type NaiCliPreflight } from "../lib/nai-options.js";
const VALID_MODES = new Set(["auto", "direct"]);
const VALID_MODERATION = new Set(["auto", "low"]);
const MAX_GENERATION_COUNT = Math.max(1, Math.trunc(Number(config.limits.maxGeneratedImages) || 24));
const MAX_REFERENCE_COUNT = Math.max(1, Math.trunc(Number(config.limits.maxRefCount) || 16));
const PROVIDER_VALUES = deriveProviderIds();

const SPEC = {
  flags: {
    "image-tool-model": { type: "string" },
    quality: { short: "q", type: "string", default: "low" },
    size: { short: "s", type: "string", default: "1024x1024" },
    "no-size-nudge": { type: "boolean" },
    count: { short: "n", type: "string", default: "1" },
    ref: { type: "string", repeatable: true },
    out: { short: "o", type: "string" },
    "out-dir": { short: "d", type: "string" },
    json: { type: "boolean" }, "no-save": { type: "boolean" }, force: { type: "boolean" },
    detach: { type: "boolean" }, "spend-cap": { type: "string" },
    // No parser default: args.timeout is undefined unless the user passed --timeout. The
    // classic lane falls back to 180 s where it reads it.
    stdin: { type: "boolean" }, timeout: { type: "string" }, server: { type: "string" },
    model: { type: "string" }, provider: { type: "string" }, mode: { type: "string", default: "auto" },
    moderation: { type: "string", default: "low" }, bg: { type: "string" }, session: { type: "string" },
    "reasoning-effort": { type: "string" }, "web-search": { type: "boolean" },
    "no-web-search": { type: "boolean" }, help: { short: "h", type: "boolean" },
    ...CLASSIC_IDENTITY_FLAGS,
    ...NAI_CLI_FLAGS,
  },
};

const HELP = `
  heituz gen <prompt...> [options]

  Generate image(s) via a configured lane.
  Set a default with 'heituz defaults set image <lane>/<model>' or inspect lanes with 'heituz models'.

  Batch/async note:
    Use -n <N> for multiple core-lane candidates. Independent CLI commands can
    run concurrently; monitor requestIds with 'heituz ps --json' and cancel with
    'heituz cancel <requestId>'.

  Options:
    -q, --quality <low|medium|high|xhigh|max>         Core lanes only. Default: low
    -s, --size <WxH | auto>                 Core lanes only. Default: 1024x1024
        --no-size-nudge                     Do not restate --size in the prompt
    -n, --count <1..${MAX_GENERATION_COUNT}>
        --ref <file>                        Reference image file (repeatable)
    -o, --out <file>                        Single-image output path
    -d, --out-dir <dir>                     Output directory
        --json                              Print one JSON result to stdout
        --detach                            Return requestId after acceptance; poll run status or ps
        --no-save                           Core lanes only
        --stdin                              Read prompt from stdin (core lanes only)
        --spend-cap <credits>               Required on a credit lane (fal, kie): the user's approved ceiling; refused before
                                            anything is sent if missing or below the image count (consent gate, not metered)
        --timeout <sec>                     Default: 180
        --server <url>                      Override server URL
        --model <model|lane/model>          Bare IDs must be unique across lanes
                                            Core aliases: luna, astra, sol
        --image-tool-model <id>             API only: gpt-image-2.5-sunburst|gpt-image-2.5-flare
        --provider <${PROVIDER_VALUES.join("|")}>
                                            'auto' was removed; choose a lane explicitly
        --mode <auto|direct>                Core lanes only. Default: auto
        --moderation <auto|low>             Core lanes only. Default: low
        --bg <chroma-green|white|black|transparent>
                                            Core lanes only. 'transparent' asks GPT Image 2
                                            for a real alpha channel (saved as PNG)
        --session <id>                      Core lanes only
        --reasoning-effort <none|low|medium|high|xhigh|max>
                                            Core lanes only
        --web-search / --no-web-search      Core lanes only
${NAI_CLI_HELP}
${CLASSIC_IDENTITY_HELP}
  Examples:
    heituz defaults set image oauth/gpt-6-luna
    heituz gen "a shiba in space"
    heituz gen "poster" --model oauth/luna --mode direct
    heituz gen "fox logo mark" --bg transparent -o logo.png
    heituz gen "campaign still" --model oauth/luna --ref product.png
    heituz gen "transparent character cutout" --provider nai --model nai-diffusion-5-full --nai-straight-alpha --nai-negative-prompt "watermark"
`;

type ResolvedTarget = Extract<ResolveResult, { ok: true }>;
type ImageContext = {
  server: { base: string };
  catalog: ModelCatalog;
  target: ResolvedTarget;
  prompt: string;
  refs: string[];
  explicitOut: string | null;
  outDir: string | null;
  naiOptions: NaiCliPreflight["payload"];
};

/**
 * Resolves --out against --out-dir.
 *
 * These two used to be mutually exclusive by accident: a ternary took --out and
 * never looked at --out-dir, so a relative name landed in the process cwd and a
 * caller who named a directory got their file somewhere else entirely, under a
 * success line that showed only the bare filename (#170).
 *
 * An absolute --out still wins, because someone who typed a full path means it.
 */
function resolveOutTarget(out: string, outDir: string | null): string {
  if (!outDir || isAbsolute(out)) return out;
  return join(outDir, out);
}

/** Absolute path for the success line, so "where did it go" is never a question. */
function displayPath(target: string): string {
  return isAbsolute(target) ? target : resolve(target);
}

/**
 * Reads the delivered pixel size back off disk.
 *
 * The requested size is a hint on some lanes, and the CLI used to print a bare
 * checkmark either way, so a rotated or resampled image looked identical to a
 * correct one until someone ran `sips` (#173).
 */
async function measureSaved(path: string): Promise<{ width: number; height: number } | null> {
  try {
    const info = parsePngInfo(await readFile(path));
    if ("error" in info || typeof info.width !== "number") return null;
    return { width: info.width, height: info.height };
  } catch {
    return null;
  }
}

/** "✓ /abs/path.png  (1254x1254)" plus a drift line when it is not what was asked. */
function savedLine(path: string, actual: { width: number; height: number } | null, requested: unknown): string[] {
  const head = color.green("✓ ") + displayPath(path) + (actual ? `  (${actual.width}x${actual.height})` : "");
  if (!actual || !sizeDrifted(requested, actual)) return [head];
  return [head, color.dim(`  ! requested ${String(requested)}; the provider returned a different size`)];
}

function failServer(jsonMode: boolean, error: unknown): never {
  const code = (error as { code?: string })?.code ?? "SERVER_REQUEST_FAILED";
  const message = (error as Error)?.message || "server unreachable";
  if (code !== "SERVER_UNREACHABLE") fail({ json: jsonMode, code, message, exitCode: exitCodeForError(error) });
  if (jsonMode) err("Hint: start the server with `heituz serve`.");
  fail({ json: jsonMode, code: "SERVER_UNREACHABLE", message: `${message}\nHint: run heituz serve`, exitCode: 3 });
}

async function fetchCatalog(serverFlag: unknown, jsonMode: boolean) {
  try {
    const server = await resolveServer({ serverFlag });
    const catalog = await request(server.base, "/api/models", { timeoutMs: 5000 }) as ModelCatalog;
    return { server, catalog };
  } catch (error) {
    failServer(jsonMode, error);
  }
}

function resolveImageTarget(args: ParsedArgs, catalog: ModelCatalog): ResolvedTarget {
  const result = resolveTarget("image", {
    ...(args.model ? { model: String(args.model) } : {}),
    ...(args.provider ? { provider: String(args.provider) } : {}),
  }, catalog, loadCliDefaults());
  if (result.ok === false) {
    fail({ json: Boolean(args.json), code: result.code, message: result.message, ...(result.extra ? { extra: result.extra } : {}) });
  }
  return result;
}

function validateCoreFlags(args: ParsedArgs): void {
  if (!VALID_MODES.has(String(args.mode))) fail({ json: Boolean(args.json), code: "INVALID_ARGUMENT", message: "--mode must be one of: auto, direct" });
  if (!VALID_MODERATION.has(String(args.moderation))) fail({ json: Boolean(args.json), code: "INVALID_ARGUMENT", message: "--moderation must be one of: auto, low" });
  // Fail locally on a typo instead of spending a round trip to learn the
  // server rejected it.
  if (args.bg && !BACKGROUND_PRESETS.includes(String(args.bg) as (typeof BACKGROUND_PRESETS)[number])) {
    fail({ json: Boolean(args.json), code: "INVALID_ARGUMENT", message: `--bg must be one of: ${BACKGROUND_PRESETS.join(", ")}` });
  }
  const validReasoning = new Set(["none", "low", "medium", "high", "xhigh", "max"]);
  if (args["reasoning-effort"] && !validReasoning.has(String(args["reasoning-effort"]))) fail({ json: Boolean(args.json), code: "INVALID_ARGUMENT", message: "--reasoning-effort must be one of: none, low, medium, high, xhigh, max" });
  if (args["web-search"] && args["no-web-search"]) fail({ json: Boolean(args.json), code: "INVALID_ARGUMENT", message: "--web-search and --no-web-search are mutually exclusive" });
}

async function buildCoreBody(args: ParsedArgs, context: ImageContext, n: number): Promise<Record<string, unknown>> {
  const references = await Promise.all(context.refs.map((path: string) => fileToDataUri(path)));
  const body: Record<string, unknown> = { prompt: context.prompt, quality: args.quality, size: args.size, n, references,
    ...(args["no-size-nudge"] ? { sizeNudge: false } : {}),
    model: context.target.model, mode: args.mode, moderation: args.moderation, sessionId: args.session,
    provider: context.target.lane, ...context.naiOptions };
  if (args.bg) body.backgroundPreset = String(args.bg);
  if (args["image-tool-model"]) body.imageToolModel = args["image-tool-model"];
  if (args["reasoning-effort"]) body.reasoningEffort = args["reasoning-effort"];
  if (args["no-web-search"]) body.webSearchEnabled = false;
  else if (args["web-search"]) body.webSearchEnabled = true;
  return body;
}

function requestCoreImage(args: ParsedArgs, context: ImageContext, body: Record<string, unknown>, requestId: string): Promise<Parameters<typeof normalizeGenerate>[0]> {
  return request(context.server.base, "/api/generate", { method: "POST", body,
    timeoutMs: (parseInt(String(args.timeout)) || 180) * 1000, headers: { "X-Request-Id": requestId } });
}

async function recoverCoreTimeout(args: ParsedArgs, context: ImageContext, requestId: string, n: number): Promise<boolean> {
  if (!context.explicitOut && !context.outDir) return false;
  const result = await recoverGeneratedOutputs(context.server.base, requestId, { explicitOut: context.explicitOut,
    outDir: context.outDir, expectedCount: n, json: Boolean(args.json) });
  if (!result.recovered) { if (!args.json) out(formatRecoveryHint(result)); return false; }
  if (args.json) json({ ok: true, requestId, recovered: true, images: result.paths.map((path) => ({ path })) });
  else for (const path of result.paths) out(color.green("✓ ") + path + color.dim(" (recovered)"));
  return true;
}

async function runCoreImage(args: ParsedArgs, context: ImageContext): Promise<void> {
  validateCoreFlags(args);
  const n = Math.max(1, Math.min(MAX_GENERATION_COUNT, parseInt(String(args.count)) || 1));
  // The same command is the same request (see lib/classicCli.ts): a repeat finds the earlier run instead of paying again.
  const body = await buildCoreBody(args, context, n);
  const identity = classicIdentity("generate", body, n, { new: args.new, supersede: args.supersede });
  const { requestId } = identity;
  body.requestId = requestId;
  if (identity.supersedes.length > 0) body.supersedesAttemptIds = identity.supersedes;
  if (args.detach) body.async = true;
  const report: Report = { base: context.server.base, requestId, json: Boolean(args.json), kind: "classic",
    timeoutMs: (parseInt(String(args.timeout)) || 180) * 1000, ...(context.explicitOut ? { out: resolveOutTarget(context.explicitOut, context.outDir) } : {}),
    ...(context.outDir ? { outDir: context.outDir } : {}) };
  if (!args.detach && !identity.fresh && !args["no-save"]) {
    const earlier = await runOf(report.base, requestId);
    if (earlier) return reportRun(report, earlier, true);
  }
  let response;
  try { response = await requestCoreImage(args, context, body, requestId); }
  catch (error) {
    const info = errInfo(error);
    const timedOut = info.name === "TimeoutError" || info.name === "AbortError";
    if (!sentWithoutAnswer(error)) return sentFailure(report, error);
    if (timedOut && await recoverCoreTimeout(args, context, requestId, n)) return;
    return reportAfterInterruption(report, error);
  }
  if (args.detach) {
    if (args.json) json({ ok: true, requestId, detached: true });
    else out(`accepted ${requestId}; poll with heituz run status ${requestId}`);
    return;
  }
  const norm = normalizeGenerate(response);
  if (norm.images.length === 0) fail({ json: Boolean(args.json), code: "GENERATION_FAILED", message: "server returned no images", exitCode: 1 });
  if (args["no-save"]) {
    const bytes = norm.images.reduce((sum: number, image) => sum + (image.image?.length ?? 0), 0);
    if (process.stdout.isTTY && bytes > 2 * 1024 * 1024 && !args.force) fail({ json: Boolean(args.json), code: "INVALID_ARGUMENT", message: "refusing to print >2MB of b64 to TTY; use --force or drop --no-save" });
    if (args.json) { json({ ok: true, requestId: norm.requestId, elapsed: norm.elapsed, images: norm.images }); return; }
    for (const image of norm.images) out(image.image);
    return;
  }
  return saveCoreImages(args, context, norm, requestId);
}

async function saveCoreImages(args: ParsedArgs, context: ImageContext, norm: ReturnType<typeof normalizeGenerate>, requestId: string): Promise<void> {
  if (context.explicitOut && norm.images.length > 1) fail({ json: Boolean(args.json), code: "INVALID_ARGUMENT", message: "--out only supports a single image; use --out-dir for n>1" });
  const paths: string[] = [];
  // Without --out/--out-dir the image is already in the server's library: report where the server has it.
  const stored = context.explicitOut || context.outDir ? [] : await serverFilesOf(context.server.base, requestId);
  for (let i = 0; i < norm.images.length; i += 1) {
    let target: string;
    const image = norm.images[i];
    if (!image) continue;
    const inLibrary = context.explicitOut || context.outDir ? null : serverPathOf(stored, image.filename, i);
    if (inLibrary) { paths.push(inLibrary); continue; }
    if (context.explicitOut) target = resolveOutTarget(context.explicitOut, context.outDir);
    else if (context.outDir) target = `${context.outDir}/${defaultOutName(i, norm.images.length)}`;
    else target = `${config.storage.generatedDir}/${defaultOutName(i, norm.images.length)}`;
    await dataUriToFile(String(image.image), target);
    paths.push(target);
  }
  const measured = await Promise.all(paths.map((path) => measureSaved(path)));
  if (args.json) json({ ok: true, requestId: norm.requestId, elapsed: norm.elapsed,
    images: paths.map((path, index) => ({
      path,
      filename: norm.images[index]?.filename,
      // Split so an agent can spot drift without opening the file (#173).
      requestedSize: args.size ? String(args.size) : null,
      actualSize: measured[index] ? `${measured[index]!.width}x${measured[index]!.height}` : null,
    })) });
  else {
    paths.forEach((path, index) => { for (const line of savedLine(path, measured[index] ?? null, args.size)) out(line); });
    if (norm.elapsed) out(color.dim(`elapsed ${norm.elapsed}s`));
  }
}

export default async function genCmd(argv: string[]): Promise<void> {
  try { await generate(argv); }
  catch (error) {
    if (!(error instanceof Error)) throw error; // Preserve the output owner's exit marker.
    fail({ json: Boolean(parseArgs(argv, SPEC).json), code: (error as { code?: string }).code ?? "GENERATION_FAILED",
      message: error.message, exitCode: exitCodeForError(error) });
  }
}

async function generate(argv: string[]): Promise<void> {
  const args = parseArgs(argv, SPEC);
  if (args.help) { out(HELP); return; }
  if (args._unknown.length) fail({ json: Boolean(args.json), code: "UNKNOWN_OPTION", message: `unknown option: ${args._unknown[0]}` });
  const naiPreflight = unwrapNaiCliResult(parseNaiCliOptions(args, "allow-unknown"), Boolean(args.json));
  let prompt = args.positional.join(" ");
  if (!prompt && !args.stdin) fail({ json: Boolean(args.json), code: "INVALID_ARGUMENT", message: "prompt is required (positional or via --stdin)" });
  const refs = (Array.isArray(args.ref) ? args.ref : []) as string[];
  if (refs.length > MAX_REFERENCE_COUNT) fail({ json: Boolean(args.json), code: "INVALID_ARGUMENT", message: `max ${MAX_REFERENCE_COUNT} --ref attachments` });
  const { server, catalog } = await fetchCatalog(args.server, Boolean(args.json));
  const target = resolveImageTarget(args, catalog);
  const count = Math.max(1, Math.min(MAX_GENERATION_COUNT, parseInt(String(args.count)) || 1));
  const spend = checkDirectSpendCap(laneBilling(target.lane), count, typeof args["spend-cap"] === "string" ? args["spend-cap"] : undefined);
  if (spend.ok === false) fail({ json: Boolean(args.json), code: spend.code, message: spend.message, extra: spend.extra, exitCode: 5 });
  const naiFinal = unwrapNaiCliResult(finalizeNaiCliTarget(naiPreflight, target), Boolean(args.json));
  let context = { server, catalog, target, prompt, refs, explicitOut: args.out ? String(args.out) : null,
    outDir: args["out-dir"] ? String(args["out-dir"]) : null, naiOptions: naiFinal.payload };
  if (args.stdin) { const piped = await readStdin(); if (piped) prompt = prompt ? `${prompt} ${piped}` : piped; }
  if (!prompt) fail({ json: Boolean(args.json), code: "INVALID_ARGUMENT", message: "prompt is required (positional or via --stdin)" });
  context = { ...context, prompt };
  return runCoreImage(args, context);
}
