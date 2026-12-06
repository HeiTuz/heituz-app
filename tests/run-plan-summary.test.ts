import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planDialogModel, type PlanDialogContext, type PlanDialogModel } from "../ui/src/lib/runPlanDialogModel.ts";
import { planSummaryParts, planSummaryText } from "../ui/src/lib/runPlanSummary.ts";
import type { RunPlanView } from "../ui/src/lib/api-runs.ts";
import {
  credits, creditsFalExact, creditsProvisional, creditsUnpriced, labelOf, planOf, step, subscriptionOnly, subscriptionWithMpw, withReuse, withReview,
} from "./fixtures/run-plan-dialog-plans.ts";

/**
 * The one-line summary next to the run button: which parts a plan produces (in a fixed order) and the words each part
 * becomes. The numbers are the model's own; the screen test that renders the dialog asserts the same line appears.
 */

const ctx: PlanDialogContext = { labelOf };
const model = (plan: RunPlanView, over: Partial<PlanDialogContext> = {}): PlanDialogModel => planDialogModel(plan, { ...ctx, ...over });
/** Nothing is sent: every step is reused, the rest is left alone. */
const nothingToSend = (): RunPlanView =>
  planOf([step({ stepId: "s1", nodeId: "n1", disposition: "reuse" })], { mode: "dirty", unchanged: [{ nodeId: "n3" }] });

describe("planSummaryParts", () => {
  it("lists images and text for a subscription plan, images first", () => {
    assert.deepEqual(planSummaryParts(model(subscriptionWithMpw())), [
      { key: "runPlan.summaryImages", n: 1 },
      { key: "runPlan.summaryText", n: 1 },
    ]);
    assert.deepEqual(planSummaryParts(model(subscriptionOnly())), [{ key: "runPlan.summaryImages", n: 1 }]);
  });

  it("counts an image step billed in credits as one image call and lists its credits", () => {
    assert.deepEqual(planSummaryParts(model(credits(12))), [{ key: "runPlan.summaryImages", n: 1 }, { key: "runPlan.summaryCredits", n: 12 }]);
    assert.deepEqual(planSummaryParts(model(creditsFalExact(8))), [{ key: "runPlan.summaryImages", n: 1 }, { key: "runPlan.summaryCredits", n: 8 }]);
  });

  it("marks a provisional credit price as an estimate", () => {
    assert.deepEqual(planSummaryParts(model(creditsProvisional(10))), [{ key: "runPlan.summaryImages", n: 1 }, { key: "runPlan.summaryCreditsProvisional", n: 10 }]);
  });

  it("counts an unpriced image step as an image call", () => {
    assert.deepEqual(planSummaryParts(model(creditsUnpriced())), [{ key: "runPlan.summaryImages", n: 1 }]);
  });

  it("counts the review steps that run, after the other parts", () => {
    assert.deepEqual(planSummaryParts(model(withReview())), [
      { key: "runPlan.summaryImages", n: 1 },
      { key: "runPlan.summaryReview", n: 1 },
    ]);
  });

  it("leaves out a kind the plan does not use", () => {
    assert.deepEqual(planSummaryParts(model(withReuse())), [{ key: "runPlan.summaryImages", n: 1 }]);
  });

  it("has nothing for a plan that is left alone entirely", () => {
    assert.deepEqual(planSummaryParts(model(nothingToSend())), []);
  });
});

describe("planSummaryText", () => {
  const t = (key: string, vars?: Record<string, string | number>) =>
    ({ "runPlan.summaryImages": "{n} image calls", "runPlan.summaryText": "{n} text calls",
      "runPlan.summaryCredits": "{n} credits", "runPlan.summaryReview": "{n} review steps",
      "runPlan.summaryNone": "Nothing to send", "runPlan.summarySeparator": ", " }[key] ?? key)
      .replace(/\{n\}/g, String(vars?.n ?? ""));

  it("joins the parts with the locale's separator", () => {
    assert.equal(planSummaryText(t, model(subscriptionWithMpw())), "1 image calls, 1 text calls");
    assert.equal(planSummaryText(t, model(credits(12))), "1 image calls, 12 credits");
  });

  it("says there is nothing to send when no part exists", () => {
    assert.equal(planSummaryText(t, model(nothingToSend())), "Nothing to send");
  });
});
