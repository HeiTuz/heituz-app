import assert from "node:assert/strict";
import { test } from "node:test";
import type { StepEstimate } from "../shared/index.ts";
import type { PlannedRun } from "../lib/engine/runPlanner.ts";
import { quoteOf } from "../lib/engine/runQuote.ts";

/**
 * What a plan's price is (P3-S): credits are the sum over the steps that would be sent, and a sum with a hole in it is no number. The
 * route test (run-quote-route.test.ts) reaches this through the planner, which refuses a credit step without a price before it gets here,
 * so the rule is pinned on the plan shapes directly: a later planner that lets such a step through must not turn a partial sum into a price.
 */

type Billing = "subscription" | "credits" | "dev";
const step = (billing: Billing, estimate: StepEstimate, disposition: "run" | "skip" = "run") => ({ planStep: { disposition, estimate, lane: { billing } } });
const plan = (...steps: ReturnType<typeof step>[]) => ({ steps }) as unknown as PlannedRun;
const credits = (amount: number, basis?: StepEstimate["basis"]): StepEstimate => ({ unit: "credits", amount, source: "t", ...(basis ? { basis } : {}) });
const unknown: StepEstimate = { unit: null, amount: null, source: "t" };

test("a sum with a step that has no number is no number: credits is null and the quote says unavailable, never the partial sum", () => {
  const quote = quoteOf(plan(step("credits", credits(12)), step("credits", unknown)));
  assert.deepEqual(quote, { credits: null, basis: "exact", billing: "credits", unavailable: true });
  assert.notEqual(quote.credits, 12, "the 12 of the priced step is not the price of the run");
});

test("every step priced: credits is their sum, the weakest basis wins, and the lane that charges names the billing", () => {
  assert.deepEqual(quoteOf(plan(step("credits", credits(5)), step("credits", credits(7)))), { credits: 12, basis: "exact", billing: "credits", unavailable: false });
  assert.equal(quoteOf(plan(step("credits", credits(5, "upper-bound")), step("credits", credits(7, "provisional")))).basis, "provisional");
  assert.equal(quoteOf(plan(step("credits", credits(5, "upper-bound")), step("credits", credits(7)))).basis, "upper-bound");
});

test("a step that is not sent is not priced, and a run on the user's own account has no credits", () => {
  assert.deepEqual(quoteOf(plan(step("credits", credits(12)), step("credits", unknown, "skip"))), { credits: 12, basis: "exact", billing: "credits", unavailable: false });
  assert.deepEqual(quoteOf(plan(step("subscription", { unit: "images", amount: 1, source: "t" }))), { credits: null, basis: "exact", billing: "subscription", unavailable: false });
});
