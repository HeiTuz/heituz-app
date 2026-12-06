import type { RunView } from "../../shared/run/view.js";

/**
 * How a run ended, read from the ledger's view of it. The CLI tells three things apart that a plain "error" would
 * blur: the result is there; it definitely was not produced (nothing was billed, trying again is safe); and
 * nobody knows (it may have been produced and billed, and the same command will not bill again).
 */

/** The exit code of a command whose request was sent but whose outcome is unknown. */
export const EXIT_OUTCOME_UNKNOWN = 9;

export type RunOutcome =
  | { readonly kind: "succeeded"; readonly nodeId: string; readonly filename: string; readonly filenames: readonly string[] }
  | { readonly kind: "in-progress" }
  | { readonly kind: "in-doubt"; readonly attemptId: string | null; readonly reason: string | null }
  | { readonly kind: "failed"; readonly code: string | null; readonly reason: string | null; readonly stored: readonly string[] }
  | { readonly kind: "canceled"; readonly reason: string | null };

const PARKED_STAGES = new Set(["resume-pending", "commit-failed"]);

/** Steps that make a prompt text, not an image. Their attempts succeed without a result file. */
const PROMPT_STEP_TYPES: ReadonlySet<string> = new Set(["mpw.enhance", "text.input"]);

/**
 * How a run ended. The result steps (the images; every step of a classic request) decide it; the prompt steps (MPW, text)
 * are read only as a reference. A prompt step's attempt succeeds without an image, so reading it as the result would call a
 * finished run failed; and when a prompt step is what failed, it says why the image steps never ran.
 * `heituz run status` and `heituz workflow status` both read the ledger through this one function.
 */
export function outcomeOfRun(view: RunView): RunOutcome {
  const resultSteps = view.steps.filter((step) => !PROMPT_STEP_TYPES.has(step.nodeType));
  const steps = resultSteps.length > 0 ? resultSteps : view.steps;
  const referenceSteps = resultSteps.length > 0 ? view.steps.filter((step) => PROMPT_STEP_TYPES.has(step.nodeType)) : [];
  const attempts = steps.flatMap((step) => step.attempts);
  const referenceAttempts = referenceSteps.flatMap((step) => step.attempts);
  const last = attempts.at(-1);
  const result = attempts.find((attempt) => attempt.state === "succeeded")?.result;
  // Every stored image of the run, in step order: one for a node, one per image of a classic request.
  const filenames = attempts.filter((attempt) => attempt.state === "succeeded").flatMap((attempt) => (attempt.results ?? []).map((entry) => entry.filename));
  if (view.state === "succeeded" && result) return { kind: "succeeded", nodeId: result.nodeId, filename: result.filename, filenames: filenames.length > 0 ? filenames : [result.filename] };
  const isDoubtful = (attempt: (typeof attempts)[number]) => attempt.state === "unknown"
    || ((attempt.state === "accepted" || attempt.state === "submitting") && attempt.stage !== null && PARKED_STAGES.has(attempt.stage));
  const doubtful = attempts.find(isDoubtful) ?? referenceAttempts.find(isDoubtful);
  if (doubtful || view.state === "unknown" || view.state === "blocked_unknown") {
    return { kind: "in-doubt", attemptId: doubtful?.attemptId ?? last?.attemptId ?? null, reason: doubtful?.reason ?? last?.reason ?? null };
  }
  if (view.state === "planned" || view.state === "running" || view.state === "awaiting_user") return { kind: "in-progress" };
  // With no image attempt, the cause is on a prompt step that ended badly, or on the image step skipped because of it.
  const ended = (attempt: (typeof attempts)[number]) => attempt.state === "failed" || attempt.state === "canceled";
  const cause = attempts.filter(ended).at(-1) ?? last ?? referenceAttempts.filter(ended).at(-1);
  const skipped = steps.find((step) => step.state === "skipped" && (step.reasonCode !== null || step.reason !== null));
  if (view.state === "canceled") return { kind: "canceled", reason: cause?.reason ?? skipped?.reason ?? null };
  // Some images of a batch may have arrived before the run as a whole failed: they are stored, and they were billed.
  return { kind: "failed", code: cause?.reasonCode ?? skipped?.reasonCode ?? null, reason: cause?.reason ?? skipped?.reason ?? null, stored: filenames };
}

/** A stored image of a run as the CLI tells it. */
export interface StoredFile {
  readonly filename: string;
  /** Where the server that answered found the file on its disk; null when it did not say. Never made up from the CLI's own settings. */
  readonly path: string | null;
  /** Where the server serves the file, relative to its address. */
  readonly url: string;
}

/**
 * Every image the run stored, once each, in step order. The path is the one the server reported: the CLI may run with another
 * config or generated folder than the server it talks to (or on another machine), so a path put together from its own folder can
 * name a file that is not there. Without a reported path only the URL is given.
 */
export function storedFilesOf(view: RunView): StoredFile[] {
  const paths = new Map<string, string | null>();
  for (const attempt of view.steps.flatMap((step) => step.attempts)) {
    if (attempt.state !== "succeeded") continue;
    for (const result of attempt.results?.length ? attempt.results : attempt.result ? [attempt.result] : []) {
      if (!paths.get(result.filename)) paths.set(result.filename, result.path ?? null);
    }
  }
  return [...paths].map(([filename, path]) => ({ filename, path, url: `/generated/${encodeURIComponent(filename)}` }));
}

/** What a person is told for a stored file: the server's path, else the address it is served from. */
export const whereIs = (file: StoredFile, serverBase: string): string => file.path ?? `${serverBase.replace(/\/+$/, "")}${file.url}`;

/** A request made with --new carries a nonce: the same command run again is a different request. */
const MADE_WITH_NEW = /-n[0-9a-f]{8}$/;

/**
 * What the CLI says when the outcome is unknown: where to look, and what running the command again does. The same command
 * is the same request and does not bill again; a command with --new is a new request each time, so it is told to look first.
 */
export function outcomeUnknownGuidance(requestId: string): string[] {
  if (MADE_WITH_NEW.test(requestId)) {
    return [
      `결과 불명 — \`heituz run status ${requestId}\`로 확인. --new 명령은 실행할 때마다 새 요청이라 다시 실행하면 새로 과금될 수 있음`,
      `Outcome unknown - check with \`heituz run status ${requestId}\`. A command with --new is a new request each time, so running it again may bill again.`,
    ];
  }
  return [
    `결과 불명 — \`heituz run status ${requestId}\`로 확인, 재실행해도 새로 과금되지 않음`,
    `Outcome unknown - check with \`heituz run status ${requestId}\`; running the same command again does not bill again.`,
  ];
}
