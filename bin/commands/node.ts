import { parseArgs, type ParsedArgs } from "../lib/args.js";
import { resolveServer, request } from "../lib/client.js";
import { streamSse, sseFields } from "../lib/sse.js";
import { fileToDataUri, dataUriToFile, defaultOutName } from "../lib/files.js";
import { out, die, color, json, exitCodeForError, fail } from "../lib/output.js";
import { hintForErrorCode } from "../lib/error-hints.js";
import { directRequestId, generationIntentKey, intentOfBody, newRequestNonce } from "../../lib/engine/requestIdentity.js";
import { EXIT_OUTCOME_UNKNOWN } from "../lib/runOutcome.js";
import { reportAfterError, reportAfterInterruption, reportRun, runOf, sentFailure, sentWithoutAnswer, type Report } from "../lib/runReport.js";
import { serverFilesOf, serverPathOf } from "../lib/serverResultPaths.js";
import type { RunView } from "../../shared/run/view.js";
import { errInfo } from "../../lib/errInfo.js";
import { canonicalizeImageModel } from "../lib/model-aliases.js";
import { config } from "../../config.js";
import { deriveProviderIds } from "../../lib/providers/derive.js";
import { NAI_CLI_FLAGS, NAI_CLI_HELP, parseNaiCliOptions,
  unwrapNaiCliResult } from "../lib/nai-options.js";

const MAX_GENERATION_COUNT = Math.max(1, Math.trunc(Number(config.limits.maxGeneratedImages) || 24));
const PROVIDER_VALUES = ["auto", ...deriveProviderIds()];

const HELP = `
  heituz node <subcommand> [options]

  Subcommands:
    generate <prompt...> [--parent <nodeId>] [--ref <file>...] [--provider <${PROVIDER_VALUES.join("|")}>] [--no-stream] [...gen-style flags]
    show <nodeId> [--json]

  Running the same generate command again is the same request: it reports the earlier run (and its
  result) and never bills again. Use --new to generate again; if the earlier attempt's outcome is unknown,
  --new is refused unless --supersede names that attempt (one more billed call is then accepted).
  When the outcome of a sent request is unknown the exit code is ${EXIT_OUTCOME_UNKNOWN}; check it with
  "heituz run status <request id>".

  Generate options:
    --new                   Generate again as a new request instead of reporting the earlier identical one
    --supersede <attemptId> With --new: accept one more billed call although that earlier attempt may have been billed
    --image-tool-model <id> API only: gpt-image-2.5-sunburst|gpt-image-2.5-flare
    --quality <low|medium|high|xhigh|max> Extended quality requires an API 2.5 model
    --provider <${PROVIDER_VALUES.join("|")}>  Provider for this request
${NAI_CLI_HELP}
`;

const GEN_FLAGS = {
  "image-tool-model": { type: "string" },
  quality: { short: "q", type: "string", default: "low" },
  size:    { short: "s", type: "string", default: "1024x1024" },
  count:   { short: "n", type: "string", default: "1" },
  ref:     { type: "string", repeatable: true },
  out:     { short: "o", type: "string" },
  json:    { type: "boolean" },
  timeout: { type: "string", default: "600" },
  server:  { type: "string" },
  model:   { type: "string" },
  provider: { type: "string" },
  parent:  { type: "string" },
  "reasoning-effort": { type: "string" },
  "web-search":    { type: "boolean" },
  "no-web-search": { type: "boolean" },
  moderation: { type: "string", default: "low" },
  session: { type: "string" },
  "no-stream": { type: "boolean" },
  new: { type: "boolean" },
  supersede: { type: "string" },
  help: { short: "h", type: "boolean" },
  ...NAI_CLI_FLAGS,
};

const SHOW_FLAGS = {
  json: { type: "boolean" },
  server: { type: "string" },
  help: { short: "h", type: "boolean" },
};

async function getServer(args: ParsedArgs) {
  try { return await resolveServer({ serverFlag: args.server }); }
  catch (e) { nodeFailure(args, e); }
}

function nodeFailure(args: ParsedArgs, e: unknown): never {
  const err = errInfo(e);
  return fail({ json: Boolean(args.json), code: err.code ?? "REQUEST_FAILED", message: err.message,
    extra: { hint: hintForErrorCode(err.code) }, exitCode: exitCodeForError(e) });
}

async function generateSub(argv: string[]) {
  const args = parseArgs(argv, { flags: GEN_FLAGS });
  if (args.help) { out(HELP); return; }
  const naiPreflight = unwrapNaiCliResult(parseNaiCliOptions(args, "require-explicit"), Boolean(args.json));
  const prompt = args.positional.join(" ");
  if (!prompt) die(2, "prompt required");
  const refs = (Array.isArray(args.ref) ? args.ref : []) as string[];
  const VALID_PROVIDERS = new Set(PROVIDER_VALUES);
  const VALID_REASONING = new Set(["none", "low", "medium", "high", "xhigh", "max"]);
  if (args.provider && !VALID_PROVIDERS.has(String(args.provider))) {
    die(2, `--provider must be one of: ${PROVIDER_VALUES.join(", ")}`);
  }
  if (args["reasoning-effort"] && !VALID_REASONING.has(String(args["reasoning-effort"]))) {
    die(2, "--reasoning-effort must be one of: none, low, medium, high, xhigh, max");
  }
  if (args["web-search"] && args["no-web-search"]) {
    die(2, "--web-search and --no-web-search are mutually exclusive");
  }
  const references = await Promise.all(refs.map((p: string) => fileToDataUri(p))).catch((e: unknown) => nodeFailure(args, e));
  const server = await getServer(args);
  const body: Record<string, unknown> = {
    prompt,
    quality: args.quality,
    size: args.size,
    n: Math.max(1, Math.min(MAX_GENERATION_COUNT, parseInt(String(args.count)) || 1)),
    references,
    moderation: args.moderation,
    sessionId: args.session,
    ...naiPreflight.payload,
  };
  const model = canonicalizeImageModel(args.model);
  if (model) body.model = model;
  if (args.provider) body.provider = args.provider;
  if (args.parent) body.parentNodeId = args.parent;
  if (args["image-tool-model"]) body.imageToolModel = args["image-tool-model"];
  if (args["reasoning-effort"]) body.reasoningEffort = args["reasoning-effort"];
  if (args["no-web-search"]) body.webSearchEnabled = false;
  else if (args["web-search"]) body.webSearchEnabled = true;
  if (args.supersede && !args.new) die(2, "--supersede needs --new: an identical repeat of the command never sends anything new");

  // The same command is the same request. Its id comes from what was asked for, so a repeat finds the earlier run
  // instead of making (and billing) another, and every run of this intent is one node to the server's lock.
  const intentKey = generationIntentKey(intentOfBody(body));
  const requestId = directRequestId(intentKey, args.new ? newRequestNonce() : undefined);
  body.requestId = requestId;
  body.clientNodeId = intentKey;
  if (args.supersede) body.supersedesAttemptId = String(args.supersede);
  const timeoutMs = (parseInt(String(args.timeout)) || 600) * 1000;
  const report: Report = { base: server.base, requestId, json: Boolean(args.json), timeoutMs, kind: "node", ...(args.out ? { out: String(args.out) } : {}) };

  if (!args.new) {
    const earlier = await runOf(server.base, requestId).catch((e: unknown) => nodeFailure(args, e));
    if (earlier) return reportRun(report, earlier, true);
  }

  if (args["no-stream"]) {
    let resp: { nodeId?: string; node?: { id?: string }; deduplicated?: boolean; run?: RunView } | null;
    try {
      resp = await request<typeof resp>(server.base, "/api/node/generate", { method: "POST", body, timeoutMs });
    } catch (e) {
      return sentFailure(report, e);
    }
    if (resp?.deduplicated && resp.run) return reportRun(report, resp.run, true);
    if (args.json) { json({ ...(resp ?? {}), requestId }); return; }
    out(color.green("✓ node ") + (resp?.nodeId || resp?.node?.id || "(no id)"));
    return;
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const onSig = () => { ac.abort(); process.exit(130); };
  process.once("SIGINT", onSig); process.once("SIGTERM", onSig);

  const url = `${server.base}/api/node/generate`;
  const images: Record<string, unknown>[] = [];
  let doneInfo: Record<string, unknown> | null = null;
  let streamError: { message: string; code: string | null } | null = null;
  try {
    for await (const ev of streamSse(url, { body, signal: ac.signal })) {
      const data = sseFields(ev.data);
      switch (ev.event) {
        case "phase":
          if (!args.json) out(color.dim(`[phase] ${data.phase || ev.data}`));
          break;
        case "partial":
          if (!args.json) out(color.dim(`[partial #${data.index ?? "?"}]`));
          break;
        case "image":
          images.push(data);
          if (!args.json) out(color.green(`✓ image ${images.length}`));
          break;
        case "done":
          doneInfo = data;
          break;
        case "error": {
          const detail = data.error && typeof data.error === "object" ? data.error as Record<string, unknown> : {};
          streamError = { message: String(typeof data.error === "string" ? data.error : detail.message ?? ev.data), code: String(detail.code ?? data.code ?? "") || null };
          break;
        }
      }
    }
  } catch (e: unknown) {
    // The request was refused before it was admitted (HTTP error): the server says why and nothing was sent.
    if (!sentWithoutAnswer(e)) return sentFailure(report, e);
    return reportAfterInterruption(report, e);
  } finally {
    clearTimeout(timer);
    process.removeListener("SIGINT", onSig); process.removeListener("SIGTERM", onSig);
  }
  if (ac.signal.aborted) return reportAfterInterruption(report, ac.signal.reason);
  if (streamError) return reportAfterError(report, streamError);
  if (!doneInfo && images.length === 0) {
    // The server answered with a plain JSON body (an identical request that already exists) or nothing at all: the ledger knows.
    const known = await runOf(server.base, requestId).catch(() => null);
    if (known) return reportRun(report, known, true);
    return reportAfterInterruption(report, new Error("The server ended the stream without a result"));
  }

  const savedPaths: string[] = [];
  // Where the server has the stored images; a result not copied to --out is reported there, not under the CLI's own folder.
  const stored = await serverFilesOf(server.base, requestId);
  for (let i = 0; i < images.length; i++) {
    const image = images[i]?.image;
    if (!image) continue;
    const explicit = args.out && i === 0 ? String(args.out) : null;
    const inLibrary = explicit ? null : serverPathOf(stored, images[i]?.filename, i);
    if (inLibrary) { savedPaths.push(inLibrary); continue; }
    const target: string = explicit ?? `${config.storage.generatedDir}/${defaultOutName(i, images.length)}`;
    await dataUriToFile(String(image), target);
    savedPaths.push(target);
  }
  if (args.json) {
    json({ ok: true, requestId, paths: savedPaths, doneInfo });
  } else {
    for (const p of savedPaths) out(color.green("✓ ") + p);
    const stored = doneInfo as { nodeId?: unknown; filename?: unknown } | null;
    const storedFiles = savedPaths.length === 0 ? await serverFilesOf(server.base, requestId) : [];
    if (savedPaths.length === 0 && typeof stored?.filename === "string") {
      out(color.green("✓ node ") + String(stored.nodeId ?? "(no id)"));
      out(color.green("✓ ") + (serverPathOf(storedFiles, stored.filename, 0) ?? `${server.base}/generated/${encodeURIComponent(stored.filename)}`));
    }
    out(color.dim(`request: ${requestId}`));
  }
}

async function showSub(argv: string[]) {
  const args = parseArgs(argv, { flags: SHOW_FLAGS });
  const id = args.positional[0];
  if (!id) die(2, "nodeId required");
  const server = await getServer(args);
  const resp = await request(server.base, `/api/node/${encodeURIComponent(id)}`).catch((e: unknown) => nodeFailure(args, e));
  json(resp);
}

const SUB: Record<string, (argv: string[]) => Promise<void>> = {
  generate: generateSub,
  show: showSub,
};

export default async function nodeCmd(argv: string[]) {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h") { out(HELP); return; }
  const args = parseArgs(argv.slice(1), { flags: sub === "generate" ? GEN_FLAGS : SHOW_FLAGS });
  if (args.help) { out(HELP); return; }
  if (sub.startsWith("-") || args._unknown.length) fail({ json: Boolean(args.json), code: "UNKNOWN_OPTION",
    message: `unknown option: ${sub.startsWith("-") ? sub : args._unknown[0]}. Run heituz node --help for supported options.`, exitCode: 2 });
  const handler = SUB[sub];
  if (!handler) die(2, `unknown subcommand: ${sub}\n${HELP}`);
  return handler(argv.slice(1));
}
