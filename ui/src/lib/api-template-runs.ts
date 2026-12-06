import { jsonFetch } from "./api-core";
import type { RunPlanView, RunView } from "./api-runs";
import type { FormBindings } from "./basicImageForm";

/**
 * The form's side of `POST /api/runs`: a built-in template with the user's values, no session. `api-runs.ts` carries the graph
 * form of the same route; this file holds only what a template run adds, so the two stay apart.
 */

export interface TemplateSubmission {
  readonly template: { readonly id: string; readonly version?: number; readonly bindings: FormBindings };
  readonly requestId: string;
  readonly dryRun?: boolean;
  /** The plan the user confirmed; a different plan now is refused (409 PLAN_CHANGED). */
  readonly expectedPlanHash?: string;
  readonly spendCap?: number;
  /** The explicit "generate anew": the one attempt in doubt this call replaces. */
  readonly supersedesAttemptId?: string;
}

/** A plan or an accepted run, with where it came from. `provenance` is absent on older servers, and then the screen leaves it out. */
export type TemplateRunPlanView = RunPlanView & {
  readonly provenance?: {
    readonly workflowHash: string;
    readonly template: { readonly id: string; readonly version: number } | null;
    readonly bindings: Readonly<Record<string, unknown>> | null;
  };
};

const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** What the run would do and cost. Nothing is stored or sent to a provider. */
export function planTemplateRun(submission: TemplateSubmission): Promise<TemplateRunPlanView> {
  return jsonFetch<TemplateRunPlanView>("/api/runs", json({ ...submission, dryRun: true }));
}

/** Starts the run the user confirmed. */
export function submitTemplateRun(submission: TemplateSubmission): Promise<TemplateRunPlanView> {
  return jsonFetch<TemplateRunPlanView>("/api/runs", json(submission));
}

/** The runs in these states, newest first. The form reads the ones not yet over to find its requests in doubt. */
export async function listRunsInStates(states: readonly string[], limit = 50): Promise<RunView[]> {
  return (await jsonFetch<{ runs: RunView[] }>(`/api/runs?state=${encodeURIComponent(states.join(","))}&limit=${limit}`)).runs;
}
