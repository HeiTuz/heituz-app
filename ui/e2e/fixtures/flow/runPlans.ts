import type { Page } from "@playwright/test";
import type { PlannedStepView, RunPlanView } from "../../../src/lib/api-runs";

/**
 * The answers POST /api/runs gives to a dry run, one per kind of plan the confirmation dialog has to read. Only the dry run is answered;
 * a real submission is refused and recorded (`submits`), so a spec can say "no generation request was sent" and never starts a run.
 *   firm          one credit image at an exact price
 *   provisional   one credit image at a token-billed price: the provider's example, not a limit
 *   mixed         one image on the user's own account and one on credits ("my account 1 + credits")
 *   account       one image on the user's own account, no credits
 */
export const PLAN_KINDS = ["firm", "provisional", "mixed", "account"] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];

export interface PlanOptions {
  /** Credits one credit step costs. Default 6. */
  readonly credits?: number;
  /** The ceiling the server was asked for, when the plan is firm. */
  readonly spendCap?: number | null;
}

const CREDIT_LANE = { provider: "fal", model: "flux-fixture", billing: "credits" };
const ACCOUNT_LANE = { provider: "grok", model: "grok-imagine-image-2.0", billing: "subscription" };

function step(ordinal: number, nodeId: string, lane: typeof CREDIT_LANE, estimate: PlannedStepView["estimate"]): PlannedStepView {
  return {
    stepId: `step_${ordinal}`, ordinal, nodeId, nodeType: "image.generate", requestId: `flow-plan.${ordinal}`, attemptId: null,
    disposition: "run", dependsOn: [], inputsFinal: true, inputHash: `hash_${nodeId}`, estimate, lane,
    reuse: { policy: "never", candidate: null, applied: false }, inputs: [],
  } as PlannedStepView;
}

const creditEstimate = (amount: number, basis: "exact" | "provisional"): PlannedStepView["estimate"] =>
  ({ unit: "credits", amount, source: "credit-quote:flow-fixture", ...(basis === "provisional" ? { basis } : {}) });
const accountEstimate: PlannedStepView["estimate"] = { unit: "images", amount: 1, source: "subscription-image-count" };

/** The plan body for a kind, as the server would answer a dry run for the targets the app sent. */
export function planBodyOf(kind: PlanKind, request: { requestId?: unknown; mode?: unknown; targets?: unknown } = {}, options: PlanOptions = {}): RunPlanView {
  const { credits = 6, spendCap = null } = options;
  const targets = Array.isArray(request.targets) ? request.targets.filter((id): id is string => typeof id === "string") : ["node_a"];
  const first = targets[0] ?? "node_a", second = targets[1] ?? "node_b";
  const basis = kind === "provisional" ? "provisional" : "exact";
  const steps = kind === "mixed"
    ? [step(0, first, ACCOUNT_LANE, accountEstimate), step(1, second, CREDIT_LANE, creditEstimate(credits, basis))]
    : kind === "account" ? [step(0, first, ACCOUNT_LANE, accountEstimate)] : [step(0, first, CREDIT_LANE, creditEstimate(credits, basis))];
  const spendsCredits = kind !== "account";
  const images = steps.filter((entry) => entry.estimate.unit === "images").length;
  return {
    requestId: String(request.requestId ?? "flow-plan"), mode: request.mode === "dirty" ? "dirty" : "upstream", planHash: `flow-plan-${kind}`,
    summary: { run: steps.length, reuse: 0, unchanged: 0, estimate: {
      byUnit: { ...(images > 0 ? { images } : {}), ...(spendsCredits ? { credits } : {}) },
      spend: images + (spendsCredits ? credits : 0), unavailableSteps: 0, ...(basis === "provisional" ? { provisionalSteps: 1 } : {}),
    } },
    unchanged: [], spendCap: kind === "firm" || kind === "mixed" ? spendCap : null, steps,
  };
}

export interface RunPlanServer {
  /** Change the kind the next dry run answers. */
  use(kind: PlanKind, options?: PlanOptions): void;
  /** Every real submission the page tried (they are refused with 400). Empty means no generation request was sent. */
  submits: string[];
  /** The bodies of the dry runs the page asked for. */
  dryRuns: Array<Record<string, unknown>>;
}

/** Answer POST /api/runs: a dry run gets the plan, a submission is refused and recorded. */
export async function serveRunPlans(page: Page, kind: PlanKind, options: PlanOptions = {}): Promise<RunPlanServer> {
  let current = { kind, options };
  const server: RunPlanServer = { use(next, nextOptions = {}) { current = { kind: next, options: nextOptions }; }, submits: [], dryRuns: [] };
  await page.route("**/api/runs", (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    const body = request.postDataJSON() as Record<string, unknown> | null;
    if (body?.dryRun === true) {
      server.dryRuns.push(body);
      return route.fulfill({ json: planBodyOf(current.kind, body, current.options) });
    }
    server.submits.push(request.url());
    return route.fulfill({ status: 400, json: { error: "The flow fixture does not start runs", code: "FLOW_FIXTURE_REFUSED" } });
  });
  return server;
}
