import type { PlannedStepView, RunPlanView } from "../../ui/src/lib/api-runs.ts";

/** Server plans (dry runs) of the shapes the plan dialog has to tell apart. Plain data; the numbers are what the server would say. */

type Estimate = PlannedStepView["estimate"];

export function step(over: Partial<PlannedStepView> & { stepId: string; nodeId: string }): PlannedStepView {
  return {
    ordinal: 0, nodeType: "image.generate", requestId: `req-${over.stepId}`, attemptId: null, disposition: "run", dependsOn: [], inputsFinal: true,
    inputHash: "h", estimate: { unit: "images", amount: 1, source: "subscription-image-count" },
    lane: { provider: "oauth", model: "gpt-6-luna", billing: "subscription" }, reuse: { policy: "never", candidate: null, applied: false }, inputs: [], ...over,
  } as PlannedStepView;
}

export function planOf(steps: PlannedStepView[], over: Partial<RunPlanView> = {}): RunPlanView {
  const byUnit: Record<string, number> = {};
  let unavailable = 0;
  for (const entry of steps.filter((s) => s.disposition === "run")) {
    const { unit, amount } = entry.estimate;
    if (unit === null || amount === null) { unavailable += 1; continue; }
    byUnit[unit] = (byUnit[unit] ?? 0) + amount;
  }
  const spend = Object.entries(byUnit).filter(([unit]) => unit !== "text").reduce((sum, [, n]) => sum + n, 0);
  const provisional = steps.filter((s) => s.disposition === "run" && s.estimate.amount !== null && s.estimate.basis === "provisional").length;
  return {
    requestId: "req-plan", mode: "upstream", planHash: "0123456789abcdef0123456789abcdef", spendCap: null, unchanged: [], steps,
    summary: {
      run: steps.filter((s) => s.disposition === "run").length, reuse: steps.filter((s) => s.disposition === "reuse").length, unchanged: 0,
      estimate: { byUnit, spend, unavailableSteps: unavailable, ...(provisional > 0 ? { provisionalSteps: provisional } : {}) },
    },
    ...over,
  };
}

const MPW_ESTIMATE: Estimate = { unit: "text", amount: 1, source: "mpw-subscription-text-call" };
const mpwStep = (): PlannedStepView => step({
  stepId: "s1", nodeId: "n1", nodeType: "mpw.enhance", estimate: MPW_ESTIMATE, lane: { provider: "codex", model: "gpt-6.1-sol", billing: "subscription" },
});
const imageStep = (over: Partial<PlannedStepView> = {}): PlannedStepView => step({ stepId: "s2", nodeId: "n2", dependsOn: ["s1"], ...over });
const creditsLane = { provider: "kie", model: "gpt-image-2-text-to-image", billing: "credits" };

export const labels: Record<string, string> = { n1: "Prompt", n2: "Image", n3: "Second image" };
export const labelOf = (nodeId: string): string => labels[nodeId] ?? nodeId;

export const subscriptionOnly = (): RunPlanView => planOf([imageStep({ stepId: "s2" })]);
export const subscriptionWithMpw = (): RunPlanView => planOf([mpwStep(), imageStep()]);
export const credits = (amount = 12): RunPlanView => planOf([imageStep({
  lane: creditsLane, estimate: { unit: "credits", amount, source: "development-policy:3" },
})]);
const falLane = (model: string) => ({ provider: "fal", model, billing: "credits" });
/** fal's GPT image: billed by tokens, so the price is the provider's own example for that size and quality (a provisional basis). */
export const creditsProvisional = (amount = 10): RunPlanView => planOf([imageStep({
  lane: falLane("gpt-image-2-5-flare"), estimate: { unit: "credits", amount, source: "fal-price:1", basis: "provisional" },
})]);
/** fal's Nano Banana 2: a fixed price per image. */
export const creditsFalExact = (amount = 8): RunPlanView => planOf([imageStep({
  lane: falLane("nano-banana-2"), estimate: { unit: "credits", amount, source: "fal-price:1", basis: "exact" },
})]);
/** The same fixed price through the cloud: the app's amount is a limit the cloud port holds the server's quote to. */
export const creditsFalUpperBound = (amount = 8): RunPlanView => planOf([imageStep({
  lane: falLane("nano-banana-2"), estimate: { unit: "credits", amount, source: "fal-price:1", basis: "upper-bound" },
})]);
export const creditsUnpriced = (): RunPlanView => planOf([imageStep({
  lane: creditsLane, estimate: { unit: null, amount: null, source: "unavailable:no-price-for-model-or-size" },
})]);
export const withReuse = (): RunPlanView => planOf([
  imageStep({ stepId: "s1", nodeId: "n1", dependsOn: [], disposition: "reuse" }),
  imageStep({ stepId: "s2", nodeId: "n2", dependsOn: ["s1"] }),
]);
export const withReview = (): RunPlanView => planOf([
  step({ stepId: "s1", nodeId: "n1", nodeType: "review.gate", estimate: { unit: null, amount: null, source: "review" }, lane: { provider: "app", model: "review", billing: "subscription" } }),
  imageStep({ dependsOn: ["s1"] }),
]);
export const dirtyWithUnchanged = (): RunPlanView => planOf([imageStep({ nodeId: "n2" })], {
  mode: "dirty", unchanged: [{ nodeId: "n1" }],
});
