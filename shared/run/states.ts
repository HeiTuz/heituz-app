/**
 * Execution ledger states.
 *
 * An attempt is one submission to a provider. Its state only moves forward, and every
 * move is listed in ATTEMPT_TRANSITIONS; the ledger refuses anything else.
 *
 *   planned     recorded, nothing sent
 *   submitting  committed BEFORE the first byte leaves the process. From here on the
 *               provider may have started work, whatever happens next.
 *   accepted    the provider confirmed the work and gave an id we can look it up by
 *   succeeded   the result file is published and verified
 *   failed      the provider definitively did not produce a result (or nothing was sent)
 *   unknown     we cannot tell whether the provider produced (or billed) a result
 *   canceled    the user stopped it BEFORE the request was submitted (nothing was sent). A cancel after
 *               submission ends the attempt `unknown` (CANCELED_AFTER_SUBMIT): the provider may have done the work.
 *               The one exception is a prompt call (an `mpw:` lane on the user's own subscription): it can be canceled
 *               while in flight (submitting -> canceled) because it leaves nothing that could have been billed.
 *   awaiting_user  the engine stopped at a point that needs the user's decision (an optional
 *               review step). Nothing is in flight; the user answers approve or reject, or
 *               cancels the run. A step of this kind never reaches a provider.
 *
 * `unknown` is final for every purpose except one: if the result later turns up and is
 * verified (a sha256-checked file that was staged for this attempt, or the provider's task
 * answering a GET), the attempt may move to `succeeded`, because a paid result is never
 * discarded for having arrived late. Nothing else leaves `unknown`, and nothing resubmits
 * it: trying again means a new attempt with a new id that names this one as `supersedes`,
 * and only after the user explicitly chose to generate again.
 */
export const ATTEMPT_STATES = ["planned", "submitting", "accepted", "awaiting_user", "succeeded", "failed", "unknown", "canceled"] as const;
export type AttemptState = (typeof ATTEMPT_STATES)[number];

export const TERMINAL_ATTEMPT_STATES: ReadonlySet<AttemptState> = new Set<AttemptState>(["succeeded", "failed", "unknown", "canceled"]);

export const ATTEMPT_TRANSITIONS: Readonly<Record<AttemptState, readonly AttemptState[]>> = {
  planned: ["submitting", "awaiting_user", "failed", "canceled"],
  submitting: ["accepted", "succeeded", "failed", "unknown", "canceled"],
  accepted: ["succeeded", "failed", "unknown", "canceled"],
  awaiting_user: ["succeeded", "failed", "canceled"],
  succeeded: [],
  failed: [],
  unknown: ["succeeded"],
  canceled: [],
};

export function isAttemptState(value: unknown): value is AttemptState {
  return typeof value === "string" && (ATTEMPT_STATES as readonly string[]).includes(value);
}

export function canTransition(from: AttemptState, to: AttemptState): boolean {
  return ATTEMPT_TRANSITIONS[from].includes(to);
}

export function isTerminalAttemptState(state: AttemptState): boolean {
  return TERMINAL_ATTEMPT_STATES.has(state);
}

/** States in which the provider may be working or may have worked. */
export function mayHaveReachedProvider(state: AttemptState): boolean {
  return state === "submitting" || state === "accepted" || state === "unknown";
}

/**
 * What a step can be besides an attempt's state. `skipped` is a step that was never submitted
 * because something it needs did not produce a result (see SKIP_REASONS); it has no attempt state
 * of its own - its planned attempt is canceled and the step records why.
 */
export const STEP_STATES = [...ATTEMPT_STATES, "skipped"] as const;
export type StepState = (typeof STEP_STATES)[number];

export const SKIP_REASONS = {
  /** A step this one needs failed; nothing was sent for this one. */
  upstreamFailed: "UPSTREAM_FAILED",
  /** A step this one needs ended in doubt (unknown, or waiting to be looked up); nothing is sent beside paid work that may exist. */
  upstreamUnknown: "UPSTREAM_UNKNOWN",
  /** A step this one needs was canceled. */
  upstreamCanceled: "UPSTREAM_CANCELED",
  /** Not downstream of the step in doubt, but the run stopped submitting once something was unknown. */
  runBlockedUnknown: "RUN_BLOCKED_UNKNOWN",
} as const;
export type SkipReason = (typeof SKIP_REASONS)[keyof typeof SKIP_REASONS];

/** Skip reasons that make a run `blocked_unknown`. */
export const UNKNOWN_BLOCK_REASONS: ReadonlySet<string> = new Set([SKIP_REASONS.upstreamUnknown, SKIP_REASONS.runBlockedUnknown]);

/**
 * planned          nothing started
 * running          a step is in flight, or steps are waiting for their turn between two steps
 * awaiting_user    nothing is in flight and a step waits for the user's decision
 * succeeded        every step produced or reused its result
 * failed / canceled / unknown   the worst settled outcome (unknown over failed over canceled)
 * blocked_unknown  something was in doubt and the run stopped submitting: later steps were skipped
 *                  because of it. It does not resume by itself; looking again at the attempt and
 *                  running again (earlier results are reused by hash) is the way on.
 */
export const RUN_STATES = ["planned", "running", "awaiting_user", "succeeded", "failed", "unknown", "blocked_unknown", "canceled"] as const;
export type RunState = (typeof RUN_STATES)[number];

export function isRunState(value: unknown): value is RunState {
  return typeof value === "string" && (RUN_STATES as readonly string[]).includes(value);
}

export function isTerminalRunState(state: RunState): boolean {
  return state !== "planned" && state !== "running" && state !== "awaiting_user";
}

/**
 * A run's state from the states of its steps. Anything still moving makes the run
 * `running` (or `planned` if nothing has started); with nothing in flight a step that waits
 * for the user makes it `awaiting_user`; once all have settled the worst outcome wins: unknown
 * over failed over canceled over succeeded. `blockedByUnknown` is true when a step was skipped
 * because of something in doubt.
 */
export function runStateFromSteps(steps: readonly StepState[], blockedByUnknown = false): RunState {
  if (steps.length === 0) return "planned";
  if (steps.some((state) => state === "submitting" || state === "accepted")) return "running";
  if (steps.some((state) => state === "awaiting_user")) return "awaiting_user";
  if (steps.every((state) => state === "planned")) return "planned";
  if (steps.some((state) => state === "planned")) return "running";
  if (blockedByUnknown) return "blocked_unknown";
  if (steps.includes("unknown")) return "unknown";
  if (steps.includes("failed")) return "failed";
  if (steps.includes("canceled") || steps.includes("skipped")) return "canceled";
  return "succeeded";
}
