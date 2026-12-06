import { errInfo } from "../../lib/errInfo.js";
import type { RunView } from "../../shared/run/view.js";
import { request, fetchServer } from "./client.js";
import { isResultFileError, placeResultFile, RESULT_FILE_EXIT, resultTargetIn as targetIn, safeResultName as plainName } from "./resultFiles.js";
import { color, die, exitCodeForError, exitFlushed, fail, err as printErr, json, out } from "./output.js";
import { EXIT_OUTCOME_UNKNOWN, outcomeOfRun, outcomeUnknownGuidance, storedFilesOf, whereIs, type RunOutcome } from "./runOutcome.js";

/**
 * What a command tells when its request already exists in the ledger, or just ran: the stored result, "still running", a
 * definite failure that `--new` can retry, or an unknown outcome (exit code 9). Shared by `node generate` and the classic
 * commands (`gen`, `edit`, `multimode`); none of it ever sends anything to a provider.
 */

export interface Report {
  readonly base: string;
  readonly requestId: string;
  readonly json: boolean;
  readonly timeoutMs: number;
  /** `node`: a node result ("✓ node <id>"); `classic`: image files of the library. */
  readonly kind: "node" | "classic";
  /** The first stored file is copied here when given. */
  readonly out?: string;
  /** Further files go into this directory. */
  readonly outDir?: string;
}

/** The run a request id belongs to, or null when there is none. */
export async function runOf(base: string, requestId: string): Promise<RunView | null> {
  try {
    return await request<RunView>(base, `/api/runs/${encodeURIComponent(requestId)}`, { timeoutMs: 15_000 });
  } catch (e) {
    if ((e as { status?: number }).status === 404) return null;
    throw e;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Waits for a run that another process of the same command is still working on, up to the command's timeout. */
async function settledRun(report: Report, view: RunView): Promise<RunView> {
  const deadline = Date.now() + report.timeoutMs;
  let current = view;
  while (outcomeOfRun(current).kind === "in-progress" && Date.now() < deadline) {
    await sleep(1_500);
    current = (await runOf(report.base, report.requestId)) ?? current;
  }
  return current;
}

export function unknownExit(report: Report, detail: string | null): never {
  if (report.json) json({ ok: false, code: "OUTCOME_UNKNOWN", requestId: report.requestId, outcome: "unknown", ...(detail ? { detail } : {}),
    message: outcomeUnknownGuidance(report.requestId)[0] });
  else for (const line of outcomeUnknownGuidance(report.requestId)) printErr(color.yellow("? ") + line);
  return exitFlushed(EXIT_OUTCOME_UNKNOWN);
}

/** Runs a path rule of `resultFiles`; a refusal ends the command with exit code 6, the way every ledger-based command does. */
function refusing<T>(rule: () => T): T {
  try {
    return rule();
  } catch (error) {
    if (isResultFileError(error)) return die(RESULT_FILE_EXIT, error.message);
    throw error;
  }
}

/** The name of a stored result, as the server's ledger says it: a plain file name only (see `resultFiles`). */
export function safeResultName(filename: unknown): string {
  return refusing(() => plainName(filename));
}

/** Where a result goes inside a directory: exactly one level below it, or nowhere. */
export function resultTargetIn(outDir: string, filename: unknown): string {
  return refusing(() => targetIn(outDir, filename));
}

/** Copies the stored result to `target`. An existing file is never overwritten: identical bytes are already what was asked for, anything else is an error. */
async function copyResult(report: Report, filename: string, target: string): Promise<void> {
  const name = safeResultName(filename);
  const response = await fetchServer(report.base, `/generated/${encodeURIComponent(name)}`);
  if (!response.ok) fail({ json: report.json, code: "RESULT_READ_FAILED", message: `could not read the stored result: HTTP ${response.status}`,
    extra: { requestId: report.requestId }, exitCode: 6 });
  const bytes = Buffer.from(await response.arrayBuffer());
  try {
    await placeResultFile(target, bytes, name);
  } catch (error) {
    if (isResultFileError(error)) die(RESULT_FILE_EXIT, error.message);
    throw error;
  }
}

/** Where a result that stays in the library is: the path the server reported, else the address it serves it from (never the CLI's own folder). */
function libraryPlace(report: Report, view: RunView, filename: string): string {
  const file = storedFilesOf(view).find((entry) => entry.filename === filename);
  return file ? whereIs(file, report.base) : `${report.base.replace(/\/+$/, "")}/generated/${encodeURIComponent(filename)}`;
}

/** Where the files of a classic result are put: the first at --out, the others beside it in --out-dir, else they stay in the library. */
async function placeFiles(report: Report, view: RunView, filenames: readonly string[]): Promise<string[]> {
  const paths: string[] = [];
  for (const [index, filename] of filenames.entries()) {
    const target = index === 0 && report.out ? report.out : report.outDir ? resultTargetIn(report.outDir, filename) : null;
    if (target) await copyResult(report, filename, target);
    paths.push(target ?? libraryPlace(report, view, filename));
  }
  return paths;
}

function printSucceeded(report: Report, view: RunView, outcome: Extract<RunOutcome, { kind: "succeeded" }>, repeated: boolean, paths: readonly string[]): void {
  const note = repeated ? "this command was already run; reporting that run (nothing was sent again)" : "";
  if (report.kind === "classic") {
    if (report.json) {
      json({ ok: true, deduplicated: repeated, requestId: report.requestId, runId: view.runId, state: view.state,
        images: outcome.filenames.map((filename, index) => ({ filename, path: paths[index] })) });
      return;
    }
    if (note) out(color.dim(note));
    for (const path of paths) out(color.green("✓ ") + path);
    return;
  }
  if (report.json) {
    json({ ok: true, deduplicated: repeated, requestId: report.requestId, runId: view.runId, state: view.state,
      nodeId: outcome.nodeId, filename: outcome.filename, path: paths[0] });
    return;
  }
  if (note) out(color.dim(note));
  out(color.green("✓ node ") + outcome.nodeId);
  out(color.green("✓ ") + paths[0]);
}

/**
 * Tells what the ledger says about a request that already exists (or just ran): the result, "still running", a
 * definite failure that can be retried with --new, or an unknown outcome - and never sends anything.
 */
export async function reportRun(report: Report, found: RunView, repeated: boolean): Promise<void> {
  const view = await settledRun(report, found);
  const outcome: RunOutcome = outcomeOfRun(view);
  switch (outcome.kind) {
    case "succeeded": {
      const filenames = report.kind === "classic" ? outcome.filenames : [outcome.filename];
      const paths = report.kind === "classic" ? await placeFiles(report, view, filenames)
        : [report.out ? (await copyResult(report, outcome.filename, report.out), report.out) : libraryPlace(report, view, outcome.filename)];
      printSucceeded(report, view, outcome, repeated, paths);
      return;
    }
    case "in-doubt":
      return unknownExit(report, outcome.reason);
    case "in-progress":
      if (report.json) json({ ok: false, code: "STILL_RUNNING", requestId: report.requestId, runId: view.runId, state: view.state });
      else out(color.yellow("… ") + `still running: ${report.requestId} (check with \`heituz run status ${report.requestId}\`)`);
      return exitFlushed(8);
    case "failed": {
      if (outcome.stored.length > 0) {
        // Part of the request did arrive: those images are stored (and were billed). Hand them over, then say what failed.
        const paths = await placeFiles(report, view, outcome.stored);
        const message = `${outcome.stored.length} image(s) were received and stored; the rest failed (${outcome.reason ?? outcome.code ?? "failed"}). Run again with --new to ask for the rest.`;
        if (report.json) json({ ok: false, code: "PARTIAL_RESULT", requestId: report.requestId, runId: view.runId, state: view.state, message,
          images: outcome.stored.map((filename, index) => ({ filename, path: paths[index] })) });
        else { for (const path of paths) out(color.green("✓ ") + path); printErr(color.yellow("! ") + message); }
        return exitFlushed(1);
      }
      return failedOrCanceled(report, view, outcome);
    }
    case "canceled":
      return failedOrCanceled(report, view, outcome);
  }
}

function failedOrCanceled(report: Report, view: RunView, outcome: Extract<RunOutcome, { kind: "failed" | "canceled" }>): never {
  const reason = outcome.reason ?? (outcome.kind === "failed" ? outcome.code : null) ?? outcome.kind;
  const message = `the earlier identical request ${outcome.kind === "failed" ? "failed" : "was canceled"} (${reason}); nothing was billed for it. Run again with --new to try again.`;
  if (report.json) json({ ok: false, code: outcome.kind === "failed" ? "EARLIER_RUN_FAILED" : "EARLIER_RUN_CANCELED", requestId: report.requestId, runId: view.runId, state: view.state, message });
  else die(1, message);
  return exitFlushed(1);
}

interface RefusalDetails {
  attemptIds: string[];
  earlierRequestId: string;
}

/** The attempts in doubt a refusal names: all of them (classic), or the one (node). Both error shapes are read. */
function refusalOf(e: { code?: unknown; body?: unknown }, report: Report): RefusalDetails | null {
  if (e.code !== "RUN_STEP_UNCERTAIN") return null;
  const body = (e.body ?? {}) as { details?: Record<string, unknown>; error?: { details?: Record<string, unknown> } };
  const details = body.error && typeof body.error === "object" ? body.error.details : body.details;
  if (!details) return null;
  const holds = Array.isArray(details.holds) ? details.holds as Array<{ attemptId?: unknown }> : [];
  const ids = holds.map((hold) => hold.attemptId).filter((id): id is string => typeof id === "string");
  if (ids.length === 0 && typeof details.attemptId === "string") ids.push(details.attemptId);
  return { attemptIds: ids, earlierRequestId: typeof details.requestId === "string" ? details.requestId : report.requestId };
}

/**
 * The request did not give a result. Three cases, told apart by the ledger rather than by the error text:
 *  - the server refused to admit it (held by an attempt in doubt, a node already working, a bad request):
 *    no run exists for this request, nothing was sent, and the refusal says what to do;
 *  - a run exists and ended in doubt (the answer was lost, a timeout): it may have been billed - exit 9;
 *  - a run exists and failed for sure: an ordinary error.
 */
export async function sentFailure(report: Report, e: unknown): Promise<void> {
  const err = e as { message?: string; code?: unknown; status?: number; body?: unknown };
  const refusal = refusalOf(err, report);
  if (refusal) {
    const attemptId = refusal.attemptIds[0] ?? "<attemptId>";
    const named = refusal.attemptIds.length > 0 ? refusal.attemptIds.join(",") : "<attemptId>";
    const what = report.kind === "node" ? "generation of this node" : "request";
    const lines = [`an earlier ${what} may have finished and been billed (request ${refusal.earlierRequestId}, attempt ${named}).`,
      `check it: heituz run status ${refusal.earlierRequestId}`,
      `to accept one more billed call anyway: add --new --supersede ${named}`];
    if (report.json) json({ ok: false, code: "RUN_STEP_UNCERTAIN", requestId: report.requestId, attemptId, attemptIds: refusal.attemptIds,
      earlierRequestId: refusal.earlierRequestId, message: lines[0] });
    else for (const line of lines) printErr(color.yellow("? ") + line);
    return exitFlushed(EXIT_OUTCOME_UNKNOWN);
  }
  const known = await runOf(report.base, report.requestId).catch(() => null);
  if (known && outcomeOfRun(known).kind === "in-doubt") return unknownExit(report, err.message ?? null);
  return fail({ json: report.json, code: typeof err.code === "string" ? err.code : "REQUEST_FAILED",
    message: `${err.message}${err.code ? ` (${String(err.code)})` : ""}`, extra: { requestId: report.requestId }, exitCode: exitCodeForError(e) });
}

/**
 * A failure with no HTTP answer to explain it (a dropped connection, a timeout): the request may have reached the
 * provider. Only a refusal the server wrote (it has a status) is known to have sent nothing.
 */
export function sentWithoutAnswer(e: unknown): boolean {
  const err = e as { status?: number };
  return typeof err.status !== "number";
}

/**
 * The call broke without an answer. The ledger decides what that means: a run that exists says how it ended; no run
 * means the request never got as far as being recorded - and nothing reaches a provider before its run is recorded - so
 * it is a plain failure and nothing was sent. Only when the ledger cannot be read either is the outcome unknown.
 */
export async function reportAfterInterruption(report: Report, e: unknown): Promise<void> {
  let known: RunView | null = null;
  let readable = true;
  try {
    known = await runOf(report.base, report.requestId);
  } catch {
    readable = false;
  }
  if (known) {
    const outcome = outcomeOfRun(known);
    if (outcome.kind !== "in-progress") return reportRun(report, known, false);
    return unknownExit(report, errInfo(e).message);
  }
  if (readable) {
    const info = errInfo(e);
    if (report.json) json({ ok: false, error: info.message, message: info.message, code: info.code, requestId: report.requestId });
    return die(exitCodeForError(e), `${info.message}${info.code ? ` (${String(info.code)})` : ""} - nothing was sent`);
  }
  return unknownExit(report, errInfo(e).message);
}

/** The server reported an error event: decide from the ledger whether it is a plain failure or a doubt. */
export async function reportAfterError(report: Report, streamError: { message: string; code: string | null }, label = "node generate"): Promise<void> {
  const known = await runOf(report.base, report.requestId).catch(() => null);
  const outcome = known ? outcomeOfRun(known) : null;
  if (outcome?.kind === "in-doubt") return unknownExit(report, streamError.message);
  const extra = { requestId: report.requestId };
  if (outcome?.kind === "canceled") return fail({ json: report.json, code: streamError.code ?? "GENERATION_CANCELED",
    message: `${label} canceled${streamError.code ? ` (${streamError.code})` : ""}`, extra, exitCode: 1 });
  return fail({ json: report.json, code: streamError.code ?? "GENERATION_FAILED",
    message: `${label} error: ${streamError.message}${streamError.code ? ` (${streamError.code})` : ""}`, extra, exitCode: 1 });
}
