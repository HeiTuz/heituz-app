import { parseArgs } from "../lib/args.js";
import { resolveServer, request } from "../lib/client.js";
import { out, die, color, json, exitCodeForError, exitFlushed, fail } from "../lib/output.js";
import { hintForErrorCode } from "../lib/error-hints.js";
import { EXIT_OUTCOME_UNKNOWN, outcomeOfRun, outcomeUnknownGuidance, storedFilesOf, whereIs } from "../lib/runOutcome.js";
import type { RunView } from "../../shared/run/view.js";
import { errInfo } from "../../lib/errInfo.js";

const HELP = `
  heituz run status <requestId|runId> [--json] [--server <url>]

  Shows how a generation request ended, as the execution ledger recorded it: the state of the run, each attempt
  (state, stage, reason) and the stored result. Reading never sends anything to a provider.

  Exit code: 0 when the result is stored or the run is still in progress, ${EXIT_OUTCOME_UNKNOWN} when the outcome is
  unknown (the request may have been billed; running the same command again does not bill again), 1 when the run
  failed or was canceled, 5 when no such run exists.
`;

const SPEC = {
  flags: {
    json: { type: "boolean" },
    server: { type: "string" },
    help: { short: "h", type: "boolean" },
  },
};

async function statusSub(argv: string[]) {
  const args = parseArgs(argv, SPEC);
  if (args.help) { out(HELP); return; }
  if (args._unknown.length) fail({ json: Boolean(args.json), code: "UNKNOWN_OPTION",
    message: `unknown option: ${args._unknown[0]}. Run heituz run --help for supported options.`, exitCode: 2 });
  const id = args.positional[0];
  if (!id) die(2, "requestId required");
  let server;
  try { server = await resolveServer({ serverFlag: args.server }); }
  catch (e) {
    const err = errInfo(e);
    fail({ json: Boolean(args.json), code: err.code ?? "REQUEST_FAILED", message: err.message,
      extra: { hint: hintForErrorCode(err.code) }, exitCode: exitCodeForError(e) });
  }
  const view = await request<RunView>(server.base, `/api/runs/${encodeURIComponent(id)}`).catch((e: unknown): never => {
    const err = e as { status?: number; message?: string };
    if (args.json) fail({ json: true, code: errInfo(e).code ?? "REQUEST_FAILED",
      message: err.status === 404 ? `no such run: ${id}` : String(err.message),
      extra: { hint: hintForErrorCode(errInfo(e).code) }, exitCode: err.status === 404 ? 5 : exitCodeForError(e) });
    return die(err.status === 404 ? 5 : exitCodeForError(e), err.status === 404 ? `no such run: ${id}` : String(err.message));
  });
  const outcome = outcomeOfRun(view);
  const exitCode = outcome.kind === "in-doubt" ? EXIT_OUTCOME_UNKNOWN : outcome.kind === "failed" || outcome.kind === "canceled" ? 1 : 0;
  // The path is the one the server reported for the file; this process's own generated folder says nothing about where the server stored it.
  const stored = outcome.kind === "succeeded" ? storedFilesOf(view).find((file) => file.filename === outcome.filename) : undefined;
  if (args.json) {
    json({ ok: outcome.kind === "succeeded" || outcome.kind === "in-progress", outcome: outcome.kind, requestId: view.requestId, run: view,
      ...(stored ? { url: stored.url, ...(stored.path ? { path: stored.path } : {}) } : {}) });
    return exitFlushed(exitCode);
  }
  out(`${color.bold(view.requestId)}  ${view.state}  (run ${view.runId})`);
  for (const step of view.steps) {
    for (const attempt of step.attempts) {
      const detail = [attempt.stage, attempt.reasonCode, attempt.reason].filter(Boolean).join(" · ");
      out(`  attempt ${attempt.attemptId}  ${attempt.state}${detail ? `  ${color.dim(detail)}` : ""}`);
    }
  }
  if (stored) out(color.green("✓ ") + whereIs(stored, server.base));
  else if (outcome.kind === "in-doubt") for (const line of outcomeUnknownGuidance(view.requestId)) out(color.yellow("? ") + line);
  else if (outcome.kind === "in-progress") out(color.yellow("… ") + "still in progress");
  return exitFlushed(exitCode);
}

export default async function runCmd(argv: string[]) {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h") { out(HELP); return; }
  const args = parseArgs(argv.slice(1), SPEC);
  if (args.help) { out(HELP); return; }
  if (sub.startsWith("-")) fail({ json: Boolean(args.json), code: "UNKNOWN_OPTION",
    message: `unknown option: ${sub}. Run heituz run --help for supported options.`, exitCode: 2 });
  if (sub !== "status") die(2, `unknown subcommand: ${sub}\n${HELP}`);
  return statusSub(argv.slice(1));
}
