import { parseArgs } from "../lib/args.js";
import { resolveServer, request, resolveHistoryReference, type JsonRecord } from "../lib/client.js";
import { fileToDataUri, dataUriToFile, defaultOutName } from "../lib/files.js";
import { out, die, fail, exitCodeForError, color, json } from "../lib/output.js";
import { formatErrorWithHint } from "../lib/error-hints.js";
import { config } from "../../config.js";
import { recoverGeneratedOutputs, formatRecoveryHint } from "../lib/recover-output.js";
import { CLASSIC_IDENTITY_FLAGS, CLASSIC_IDENTITY_HELP, classicIdentity } from "../lib/classicCli.js";
import { reportAfterInterruption, reportRun, runOf, sentFailure, sentWithoutAnswer, type Report } from "../lib/runReport.js";
import { serverFilesOf, serverPathOf } from "../lib/serverResultPaths.js";
import { canonicalizeImageModel } from "../lib/model-aliases.js";
import { deriveCliImageModelSet, deriveProviderIds } from "../../lib/providers/derive.js";
import { FALLBACK_IMAGE_MODEL } from "../../lib/imageModels.js";
import { laneBilling } from "../../lib/laneBilling.js";
import { checkDirectSpendCap } from "../lib/workflowSpend.js";
import { join } from "node:path";

import { errInfo } from "../../lib/errInfo.js";
const VALID_MODES = new Set(["auto", "direct"]);
const VALID_MODERATION = new Set(["auto", "low"]);
const PROVIDER_VALUES = ["auto", ...deriveProviderIds()];
const VALID_PROVIDERS = new Set(PROVIDER_VALUES);
const KNOWN_IMAGE_MODELS = deriveCliImageModelSet();

const SPEC = {
  flags: {
    prompt:  { short: "p", type: "string" },
    "image-tool-model": { type: "string" },
    quality: { short: "q", type: "string", default: "low" },
    size:    { short: "s", type: "string", default: "1024x1024" },
    out:     { short: "o", type: "string" },
    json:    {              type: "boolean" },
    timeout: {              type: "string", default: "180" },
    server:  {              type: "string" },
    model:   {              type: "string" },
    provider: {             type: "string" },
    "spend-cap": {          type: "string" },
    mode:    {              type: "string", default: "auto" },
    moderation: {            type: "string", default: "low" },
    session: {              type: "string" },
    "reasoning-effort": {  type: "string" },
    "web-search":      {  type: "boolean" },
    "no-web-search":   {  type: "boolean" },
    help:    { short: "h", type: "boolean" },
    ...CLASSIC_IDENTITY_FLAGS,
  },
};

const HELP = `
  heituz edit <file> --prompt "<text>" [options]

  Edit an existing image (inpainting-style).

  Options:
    -p, --prompt <text>        Edit instruction (required)
    -q, --quality <low|medium|high|xhigh|max>
    -s, --size <WxH>
    -o, --out <file>
        --json
        --model <${[...KNOWN_IMAGE_MODELS].join("|")}>  Default: ${FALLBACK_IMAGE_MODEL}
                                      Aliases: luna, sol, astra
        --image-tool-model <id>       API only: gpt-image-2.5-sunburst|gpt-image-2.5-flare
        --provider <${PROVIDER_VALUES.join("|")}>
                                      Provider (oauth = GPT OAuth; grok = xAI Grok; agy/gemini-api = Gemini)
        --mode <auto|direct>       Prompt handling mode. Default: auto
        --moderation <auto|low>    Default: low
        --session <id>             Apply session style sheet if enabled
        --reasoning-effort <none|low|medium|high|xhigh|max>
        --web-search / --no-web-search    Override default web-search toggle
        --spend-cap <credits>     Required on a credit lane (fal, kie): the user's approved ceiling (consent gate, not metered); must be at least 1
        --timeout <sec>           Default: 180
        --server <url>            Override server URL
${CLASSIC_IDENTITY_HELP}`;

export default async function editCmd(argv: string[]) {
  const args = parseArgs(argv, SPEC);
  if (args.help) { out(HELP); return; }
  const input = args.positional[0];
  if (!input) die(2, "input image path required");
  if (!args.prompt) die(2, "--prompt is required");
  if (!VALID_MODES.has(String(args.mode))) die(2, "--mode must be one of: auto, direct");
  if (!VALID_MODERATION.has(String(args.moderation))) die(2, "--moderation must be one of: auto, low");
  if (args.provider && !VALID_PROVIDERS.has(String(args.provider))) {
    die(2, `--provider must be one of: ${PROVIDER_VALUES.join(", ")}`);
  }
  const model = canonicalizeImageModel(args.model);
  if (model && !KNOWN_IMAGE_MODELS.has(model)) {
    die(2, `--model must be one of: ${[...KNOWN_IMAGE_MODELS].join(", ")}`);
  }
  const VALID_REASONING = new Set(["none", "low", "medium", "high", "xhigh", "max"]);
  if (args["reasoning-effort"] && !VALID_REASONING.has(String(args["reasoning-effort"]))) {
    die(2, "--reasoning-effort must be one of: none, low, medium, high, xhigh, max");
  }
  if (args["web-search"] && args["no-web-search"]) {
    die(2, "--web-search and --no-web-search are mutually exclusive");
  }

  // An edit with no provider (or auto) runs on the ChatGPT subscription lane; only a named credit lane needs a cap.
  const spend = checkDirectSpendCap(args.provider ? laneBilling(String(args.provider)) : null, 1, typeof args["spend-cap"] === "string" ? args["spend-cap"] : undefined);
  if (spend.ok === false) fail({ json: Boolean(args.json), code: spend.code, message: spend.message, extra: spend.extra, exitCode: 5 });

  try {
    const server = await resolveServer({ serverFlag: args.server });
    const filename = await resolveHistoryReference(server.base, input);
    const resolvedInput = input === "@last" ? join(config.storage.generatedDir, filename) : filename;
    const imageDataUri = await fileToDataUri(resolvedInput);
    const imageB64 = imageDataUri.split(",")[1];

    const timeoutMs = (parseInt(String(args.timeout)) || 180) * 1000;
    const explicitOut = args.out ? String(args.out) : null;

    const editBody: JsonRecord = {
      prompt: args.prompt,
      image: imageB64,
      quality: args.quality,
      size: args.size,
      model,
      mode: args.mode,
      moderation: args.moderation,
      sessionId: args.session,
    };
    if (args["image-tool-model"]) editBody.imageToolModel = args["image-tool-model"];
    if (args["reasoning-effort"]) editBody.reasoningEffort = args["reasoning-effort"];
    if (args.provider) editBody.provider = args.provider;
    if (args["no-web-search"]) editBody.webSearchEnabled = false;
    else if (args["web-search"]) editBody.webSearchEnabled = true;
    // The same command is the same request (see lib/classicCli.ts): a repeat finds the earlier run instead of paying again.
    const identity = classicIdentity("edit", editBody, 1, { new: args.new, supersede: args.supersede });
    const { requestId } = identity;
    editBody.requestId = requestId;
    if (identity.supersedes.length > 0) editBody.supersedesAttemptIds = identity.supersedes;
    const report: Report = { base: server.base, requestId, json: Boolean(args.json), timeoutMs, kind: "classic", ...(explicitOut ? { out: explicitOut } : {}) };
    if (!identity.fresh) {
      const earlier = await runOf(server.base, requestId);
      if (earlier) return reportRun(report, earlier, true);
    }

    let resp: { image?: string; requestId?: unknown; elapsed?: unknown };
    try {
      resp = await request<typeof resp>(server.base, "/api/edit", {
        method: "POST",
        body: editBody,
        timeoutMs,
        headers: { "X-Request-Id": requestId },
      });
    } catch (e) {
      if (!sentWithoutAnswer(e)) return sentFailure(report, e);
      const err = errInfo(e);
      const isTimeout = err.name === "TimeoutError" || err.name === "AbortError";
      if (isTimeout && explicitOut) {
        const result = await recoverGeneratedOutputs(server.base, requestId, {
          explicitOut,
          expectedCount: 1,
          json: Boolean(args.json),
        });
        if (result.recovered) {
          if (args.json) {
            json({ ok: true, requestId, recovered: true, path: result.paths[0] });
          } else {
            out(formatRecoveryHint(result));
            out(color.green("✓ ") + result.paths[0] + color.dim(" (recovered)"));
          }
          return;
        }
        if (!args.json) out(formatRecoveryHint(result));
      }
      return reportAfterInterruption(report, e);
    }

    const image = resp.image;
    if (!image) die(1, "server returned no image");
    // Without --out the edited image is already in the server's library: report where the server has it.
    const inLibrary = explicitOut ? null : serverPathOf(await serverFilesOf(server.base, requestId), null, 0);
    const target = explicitOut || inLibrary || `${config.storage.generatedDir}/${defaultOutName(0, 1)}`;
    if (!inLibrary) await dataUriToFile(image, String(target));

    if (args.json) {
      json({ ok: true, path: target, requestId: resp.requestId, elapsed: resp.elapsed });
    } else {
      out(color.green("✓ ") + target);
      if (resp.elapsed) out(color.dim(`elapsed ${resp.elapsed}s`));
    }
  } catch (e) {
    if (!(e instanceof Error)) throw e; // Preserve the output owner's exit marker.
    const err = errInfo(e);
    fail({ json: Boolean(args.json), code: err.code ?? "EDIT_FAILED",
      message: formatErrorWithHint(err.message, err.code),
      ...(err.status === undefined ? {} : { extra: { status: err.status } }),
      exitCode: err.code === "HISTORY_EMPTY" ? 5 : exitCodeForError(e) });
  }
}
