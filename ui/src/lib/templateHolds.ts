import type { ClassicHold } from "./classicHold";
import { FORM_NODES } from "./basicImageForm";
import { stepOutcome } from "./nodeRunPlan";
import type { RunView } from "../../../shared/run/view";

/**
 * The form's requests whose outcome is in doubt, read from the ledger's runs. The server's hold list (`GET /api/runs/holds`)
 * only knows the classic screens' requests, so a form run is found the other way: the runs that are not over, filtered here.
 * A form run is a template run, its image step is the one that can have been billed, and that step is in doubt when its latest
 * attempt is unknown, or accepted and only waiting for a lookup (`stepOutcome` says "doubt" for both). A request that a later
 * attempt of its supersede chain settled with a result no longer needs a decision.
 *
 * Rows have the shape of a classic hold, so the same row, badge and sheet show them. What the shape lacks (how to send the
 * request again) is kept apart in `TemplateHoldContext`.
 */

export interface TemplateHoldContext {
  readonly runId: string;
  readonly template: { readonly id: string; readonly version: number } | null;
  /** The values the request was made with. Uploaded images are digests here, never bytes. */
  readonly bindings: Readonly<Record<string, unknown>> | null;
}

export interface TemplateHold {
  readonly hold: ClassicHold;
  readonly context: TemplateHoldContext;
  /** A "generate anew" over this request is under way (a later attempt names it and is still working). */
  readonly anewRunning: boolean;
}

const imageStepOf = (run: RunView) => run.steps.find((step) => step.nodeId === FORM_NODES.image && step.nodeType === "image.generate");

const promptOf = (bindings: Readonly<Record<string, unknown>> | null): string | null => {
  const prompt = bindings?.prompt;
  return typeof prompt === "string" ? prompt.slice(0, 500) : null;
};

/** Uploaded references in a run's bindings: a digest, not bytes, so the request cannot be sent again from here. */
export function digestReferenceCount(bindings: Readonly<Record<string, unknown>> | null): number {
  const refs = bindings?.references;
  return Array.isArray(refs) ? refs.filter((ref) => typeof ref === "object" && ref !== null && "sha256" in ref).length : 0;
}

/** Whether some attempt after this one in its supersede chain produced a result. */
function settledLater(attemptId: string, byParent: ReadonlyMap<string, readonly { id: string; succeeded: boolean }[]>): boolean {
  const seen = new Set<string>([attemptId]);
  let frontier = [attemptId];
  while (frontier.length > 0) {
    const next = frontier.flatMap((id) => byParent.get(id) ?? []);
    if (next.some((entry) => entry.succeeded)) return true;
    frontier = next.map((entry) => entry.id).filter((id) => !seen.has(id));
    for (const id of frontier) seen.add(id);
  }
  return false;
}

export function templateHoldsOf(runs: readonly RunView[]): TemplateHold[] {
  const templateRuns = runs.filter((run) => run.source === "template");
  const byParent = new Map<string, Array<{ id: string; succeeded: boolean; working: boolean }>>();
  for (const run of templateRuns) {
    for (const attempt of imageStepOf(run)?.attempts ?? []) {
      if (!attempt.supersedes) continue;
      const list = byParent.get(attempt.supersedes) ?? [];
      list.push({ id: attempt.attemptId, succeeded: attempt.state === "succeeded",
        working: attempt.state === "planned" || attempt.state === "submitting" || (attempt.state === "accepted" && attempt.stage !== "resume-pending") });
      byParent.set(attempt.supersedes, list);
    }
  }
  const holds: TemplateHold[] = [];
  for (const run of templateRuns) {
    const step = imageStepOf(run);
    const attempt = step?.attempts.at(-1);
    if (!step || !attempt || stepOutcome(step) !== "doubt" || settledLater(attempt.attemptId, byParent)) continue;
    const bindings = run.provenance?.bindings ?? null;
    holds.push({
      context: { runId: run.runId, template: run.provenance?.template ?? null, bindings },
      anewRunning: (byParent.get(attempt.attemptId) ?? []).some((entry) => entry.working),
      hold: {
        runId: run.runId, requestId: step.requestId ?? run.requestId, attemptId: attempt.attemptId, state: attempt.state, stage: attempt.stage,
        reconcilable: attempt.reconcilable, reasonCode: attempt.reasonCode, reason: attempt.reason, surface: null,
        intentKey: `template:${run.provenance?.workflowHash ?? run.runId}`, sessionId: null, prompt: promptOf(bindings),
        provider: attempt.provider, model: attempt.model, ...(attempt.billing ? { billing: attempt.billing } : {}), createdAt: attempt.createdAt, supersedes: attempt.supersedes,
      },
    });
  }
  return holds.sort((a, b) => b.hold.createdAt - a.hold.createdAt);
}

/** The runs still working or waiting for the user's answer, which this window did not start and so is not following (after a reload, or another window). */
export function templateRunsToFollow(runs: readonly RunView[], following: ReadonlySet<string>): RunView[] {
  return runs.filter((run) => run.source === "template" && !following.has(run.requestId)
    && (run.state === "running" || run.state === "planned" || run.state === "awaiting_user") && imageStepOf(run) !== undefined);
}
