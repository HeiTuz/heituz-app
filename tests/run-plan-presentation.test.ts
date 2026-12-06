import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planDialogModel } from "../ui/src/lib/runPlanDialogModel.ts";
import { presentationOf } from "../ui/src/lib/runPlanPresentation.ts";
import { creditsFalExact, credits, creditsProvisional, creditsUnpriced, dirtyWithUnchanged, labelOf, planOf, step, subscriptionOnly, subscriptionWithMpw, withReuse, withReview } from "./fixtures/run-plan-dialog-plans.ts";

/**
 * Which drawing the plan dialog gets (lib/runPlanPresentation.ts, plan v2 section 3, "the short confirmation's range"): the short one only for a plan
 * that is not a graph run, has exactly one step billed in credits, nothing else but the user's own prompt-refining step, a firm price, and nothing
 * reused, left alone, held, in review or without a price. A property of the plan alone, so the two drawings can never answer differently.
 */

const ctx = { labelOf };
const presentation = (plan: Parameters<typeof planDialogModel>[0], over: Parameters<typeof planDialogModel>[1] = ctx) => planDialogModel(plan, over).presentation;
const textStep = () => step({ stepId: "t", nodeId: "n1", nodeType: "mpw.enhance", estimate: { unit: "text", amount: 1, source: "mpw-subscription-text-call" },
  lane: { provider: "codex", model: "gpt-6.1-sol", billing: "subscription" } });
const creditStep = (id: string, node: string) => ({ ...creditsFalExact(8).steps[0]!, stepId: id, nodeId: node });

test("one firm credit step is short, alone or after the user's prompt-refining step", () => {
  assert.equal(presentation(creditsFalExact(8)), "compact");
  assert.equal(presentation(credits(12)), "compact");
  assert.equal(presentation(planOf([textStep(), creditStep("s2", "n2")])), "compact");
});

test("everything else lists its steps: a start, a graph run, a plan on the user's own account, a mixed plan, two credit steps", () => {
  assert.equal(presentation(creditsProvisional(10)), "full", "a start is never one short line");
  assert.equal(presentation(creditsFalExact(8), { ...ctx, lead: "upstream" }), "full");
  assert.equal(presentation(creditsFalExact(8), { ...ctx, lead: "dirty" }), "full");
  for (const plan of [subscriptionOnly(), subscriptionWithMpw()]) assert.equal(presentation(plan), "full", "no credit step at all");
  assert.equal(presentation(planOf([step({ stepId: "a", nodeId: "n1" }), creditStep("b", "n2")])), "full", "an image of the user's own account is a second thing to read");
  assert.equal(presentation(planOf([creditStep("a", "n1"), creditStep("b", "n2")])), "full");
});

test("a reused, left-alone, held, reviewed or unpriced step is a plan to read", () => {
  assert.equal(presentation(withReuse()), "full");
  assert.equal(presentation(dirtyWithUnchanged()), "full");
  assert.equal(presentation(withReview()), "full");
  assert.equal(presentation(creditsUnpriced()), "full");
  assert.equal(presentation(creditsFalExact(8), { ...ctx, heldNodeIds: ["n2"] }), "full");
  assert.equal(presentation(planOf([{ ...creditStep("a", "n1"), disposition: "reuse" }])), "full", "nothing left to run");
});

test("the drawing does not depend on whether the credits are there: a plan that is blocked keeps its drawing, so the dialog does not change shape under the person", () => {
  const short = { available: 3, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: null } };
  for (const over of [{}, { signedIn: false }, { signedIn: true, balance: short }, { signedIn: true, balance: { ...short, available: 500 }, runCap: 1 }]) {
    assert.equal(presentation(creditsFalExact(8), { ...ctx, ...over }), "compact", JSON.stringify(over));
  }
});

test("it is a pure function of the plan's own rows, counts and totals: it reads no store, no React and no network", () => {
  const model = planDialogModel(creditsFalExact(8), ctx);
  assert.equal(presentationOf(model), model.presentation);
  assert.equal(presentationOf({ ...model, provisional: true }), "full");
  const source = readFileSync("ui/src/lib/runPlanPresentation.ts", "utf8");
  assert.doesNotMatch(source.replace(/^import type .*$/gm, ""), /from "react"|useAppStore|fetch\(|\bimport\b/);
});
