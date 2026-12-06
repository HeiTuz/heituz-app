import { jsonFetch } from "./api-core";
import type { RunView } from "../../../shared/run/view";
import type { RunAccountReadiness } from "../../../shared/run/accounts";
import type { HoldDismissOrigin, HoldDismissPreview, HoldDismissResult, HoldRestoreResult } from "../../../shared/run/holdDismissal";
import type { NodeInputBody, RunSettingsBody } from "./nodeApi";

export type { RunView };

export function offlineRunAccounts(error: unknown): RunAccountReadiness[] {
  if (!(error instanceof Error) || !("code" in error) || error.code !== "ACCOUNT_OFFLINE" || !("details" in error)) return [];
  const details = error.details;
  if (!details || typeof details !== "object" || !("accounts" in details) || !Array.isArray(details.accounts)) return [];
  return details.accounts.flatMap((entry: unknown): RunAccountReadiness[] => {
    if (!entry || typeof entry !== "object" || !("account" in entry) || !("ready" in entry) || entry.ready !== false) return [];
    return entry.account === "chatgpt" || entry.account === "grok" ? [{ account: entry.account, ready: false, reason: "login_required" }] : [];
  });
}

/** The ledger's record of a run by the request id the app submitted it with (null when none exists). */
export async function getRunByRequestId(requestId: string): Promise<RunView | null> {
  const { runs } = await jsonFetch<{ runs: RunView[] }>(`/api/runs?requestId=${encodeURIComponent(requestId)}`);
  return runs[0] ?? null;
}

export type ReconcileAnswer = {
  action: "settled-from-files" | "settled-orphan" | "needs-lookup" | "still-unknown" | "owner-running" | "already-final";
  /** The provider's task is being asked about in the background; the run view changes when the answer arrives. */
  lookupStarted: boolean;
  detail?: string;
  run: RunView | null;
};

/**
 * "Check again" for a run that is in doubt. The server only reads: the staged files, and (for an
 * accepted task) a GET to the provider. It never submits anything, so this is safe to repeat.
 */
export function postRunReconcile(requestId: string): Promise<ReconcileAnswer> {
  return jsonFetch<ReconcileAnswer>(`/api/runs/${encodeURIComponent(requestId)}/reconcile`, { method: "POST" });
}

/** One step of a planned run, as the server answers a plan or a submission. */
export type PlannedStepView = {
  stepId: string;
  ordinal: number;
  nodeId: string;
  nodeType: string;
  /** The id of the job events (and the ledger key) of this step. */
  requestId: string;
  attemptId: string | null;
  disposition: "run" | "reuse";
  dependsOn: string[];
  inputsFinal: boolean;
  inputHash: string;
  /** `basis` provisional: a token-billed price that is the provider's own example, so the real bill can be higher. Absent means exact. */
  estimate: { unit: "images" | "credits" | "text" | null; amount: number | null; source: string; basis?: "exact" | "upper-bound" | "provisional" };
  lane: { provider: string; model: string; billing: string };
  reuse: RunView["steps"][number]["reuse"];
  /** sha256 of the bytes (image) or text (text) this input carries; null for an image an earlier step of the run will make. */
  inputs: Array<{ port: string; index: number; type: string; fromNode: string | null; fromPort: string | null; sha256: string | null }>;
};

export type RunPlanView = {
  requestId: string;
  mode: "upstream" | "dirty";
  /** What the user confirms; the submission carries it back and a different plan is refused. */
  planHash: string;
  summary: {
    run: number; reuse: number; unchanged: number;
    estimate: { byUnit: Record<string, number>; spend: number; unavailableSteps: number; provisionalSteps?: number };
  };
  unchanged: Array<{ nodeId: string }>;
  /** Whether the accounts the plan sends through are signed in; only ready:false blocks. Absent on older answers. */
  accounts?: readonly RunAccountReadiness[];
  spendCap: number | null;
  steps: PlannedStepView[];
  runId?: string;
  state?: string;
  dryRun?: boolean;
  reused?: boolean;
};

/** A run of several nodes: the target and what it depends on. Same envelope as a single-node run. */
export type PlanSubmission = {
  sessionId: string;
  graphVersion: number;
  targets: string[];
  mode: "upstream" | "dirty";
  requestId: string;
  /** Images the target makes this run, at most the graph's `n`: what "run the failed cells again" asks for. */
  count?: number;
  /** Which images those are, by their 0-based place in the node's batch (the failed cells). */
  slots?: number[];
  settings?: RunSettingsBody;
  nodeInputs?: Record<string, NodeInputBody>;
  supersedesAttemptId?: string;
  spendCap?: number;
  reuse?: "never" | "if-same-input";
  upstreamReuse?: "never" | "if-same-input";
  dryRun?: boolean;
  expectedPlanHash?: string;
};

const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Asks the server what the run would do: the steps, what is reused, what it costs. Nothing is stored or sent. */
export function planNodeRun(submission: PlanSubmission): Promise<RunPlanView> {
  return jsonFetch<RunPlanView>("/api/runs", json({ ...submission, dryRun: true }));
}

/** Starts the run the user confirmed. `expectedPlanHash` makes the server refuse it if the plan is no longer the one shown. */
export function submitNodeRun(submission: PlanSubmission): Promise<RunPlanView> {
  return jsonFetch<RunPlanView>("/api/runs", json(submission));
}

/** Stops a run: what has not been sent is canceled, what is in flight is asked to stop. */
export function postRunCancel(requestId: string): Promise<{ run: RunView | null; alreadyFinal: boolean }> {
  return jsonFetch(`/api/runs/${encodeURIComponent(requestId)}/cancel`, json({}));
}

/** The user's answer to a step that waits for it. The server takes the first answer only (a second gets 409 STEP_NOT_AWAITING_USER). */
export type StepDecision = "approve" | "reject";

/** Answers the review step of a run: `approve` lets the run go on, `reject` fails that step (the steps that read it are skipped). */
export function postStepRespond(runId: string, stepId: string, decision: StepDecision): Promise<{ decision: "approved" | "rejected"; run: RunView | null }> {
  return jsonFetch(`/api/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepId)}/respond`, json({ decision }));
}

/** A classic request that may have been billed and is not known to have ended (see lib/engine/classic/holds.ts). */
export type ClassicHoldView = {
  runId: string;
  /** The id "check again" is asked with. */
  requestId: string;
  attemptId: string;
  state: string;
  stage: string | null;
  reconcilable: boolean;
  reasonCode: string | null;
  reason: string | null;
  surface: "generate" | "edit" | "multimode" | null;
  intentKey: string;
  sessionId: string | null;
  prompt: string | null;
  provider: string;
  model: string;
  /** What the request is paid with ("subscription", "credits", "dev"): what a request that is ignored may have cost. Absent on a list from an older server. */
  billing?: string;
  createdAt: number;
  /** The attempt this one was a "generate anew" over, if any. */
  supersedes?: string | null;
};

/** The classic requests in doubt, from the ledger: what a reloaded classic screen shows. Read only. */
export function getClassicHolds(): Promise<{ holds: ClassicHoldView[] }> {
  return jsonFetch<{ holds: ClassicHoldView[] }>("/api/runs/holds");
}

/**
 * "Remove from the list of things to check". The first call only asks what a dismissal would cover (nothing is written); the second
 * names the set the user was shown, and the server refuses (409 HOLD_CHANGED) when more than that would be dismissed.
 */
export function previewHoldDismissal(attemptIds: readonly string[]): Promise<HoldDismissPreview> {
  return jsonFetch<HoldDismissPreview>("/api/runs/holds/dismiss", json({ attemptIds, dryRun: true }));
}

export function dismissHolds(attemptIds: readonly string[], expectedAttemptIds: readonly string[], origin: HoldDismissOrigin): Promise<HoldDismissResult> {
  return jsonFetch<HoldDismissResult>("/api/runs/holds/dismiss", json({ attemptIds, expectedAttemptIds, origin }));
}

/** Undoes one dismissal by its decision id. Refused (409 HOLD_RESTORE_SUPERSEDED) once newer work about the same request exists. */
export function restoreHoldDismissal(decisionId: string): Promise<HoldRestoreResult> {
  return jsonFetch<HoldRestoreResult>("/api/runs/holds/restore", json({ decisionId }));
}
