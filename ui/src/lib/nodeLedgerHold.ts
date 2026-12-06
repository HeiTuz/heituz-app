import type { AttemptView, RunView } from "../../../shared/run/view";

/**
 * What the execution ledger says is stopping a node from being generated again: an attempt that
 * may have been billed and whose outcome is not known. The server is the authority; this is the
 * copy the node card shows, rebuilt from the ledger whenever the graph is opened.
 *
 *   unknown   nobody knows whether the provider finished: "result needs checking"
 *   open      the provider accepted it (or its result was received) and it is waiting to be looked
 *             up or stored: "checking the result"
 *
 * Neither state offers a retry. "Check again" only reads (GET toward the provider, files on disk);
 * "generate anew" is a separate, confirmed decision that names this attempt.
 */
export type NodeLedgerHold = {
  /** The request id of the run that holds the node; where "check again" looks. */
  readonly requestId: string;
  readonly runId: string | null;
  readonly attemptId: string;
  readonly state: AttemptView["state"];
  readonly stage: string | null;
  readonly reasonCode: string | null;
  /** "Check again" can still change what is known. */
  readonly reconcilable: boolean;
  /** What the attempt is paid with ("subscription", "credits", "dev"), when the ledger said. Decides what the row tells the user to check. */
  readonly billing?: string;
  /** A look the user asked for is under way. Never saved. */
  readonly checking?: boolean;
};

const PARKED_STAGES: readonly string[] = ["resume-pending", "commit-failed"];

export function holdFromRun(run: RunView): NodeLedgerHold | null {
  const attempt = run.steps[0]?.attempts.at(-1);
  if (!attempt) return null;
  // The user dismissed it from the list: the ledger no longer holds the node for it, so neither does the card.
  if (typeof attempt.dismissedAt === "number") return null;
  const parked = attempt.stage !== null && PARKED_STAGES.includes(attempt.stage);
  if (attempt.state !== "unknown" && !(parked && (attempt.state === "accepted" || attempt.state === "submitting"))) return null;
  return {
    requestId: run.requestId, runId: run.runId, attemptId: attempt.attemptId, state: attempt.state, stage: attempt.stage ?? null,
    reasonCode: attempt.reasonCode ?? null, reconcilable: attempt.reconcilable === true, ...(attempt.billing ? { billing: attempt.billing } : {}),
  };
}

/** The details of a `RUN_STEP_UNCERTAIN` refusal, which names the attempt that holds the node. */
export function holdFromRefusal(details: unknown): NodeLedgerHold | null {
  if (!details || typeof details !== "object") return null;
  const d = details as Record<string, unknown>;
  if (typeof d.attemptId !== "string" || typeof d.requestId !== "string") return null;
  return {
    requestId: d.requestId, runId: typeof d.runId === "string" ? d.runId : null, attemptId: d.attemptId,
    state: (typeof d.state === "string" ? d.state : "unknown") as AttemptView["state"],
    stage: typeof d.stage === "string" ? d.stage : null, reasonCode: null, reconcilable: d.reconcilable === true,
  };
}

/** True while a result may still turn up for this attempt (as opposed to a flat "unknown"). */
export const isCheckingHold = (hold: NodeLedgerHold): boolean => hold.state !== "unknown";

/** The shape saved with the graph: the server's facts, without the transient "checking" flag. */
export function savedHold(hold: NodeLedgerHold | null | undefined): NodeLedgerHold | null {
  if (!hold) return null;
  const { checking: _checking, ...rest } = hold;
  return rest;
}
