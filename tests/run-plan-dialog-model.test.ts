import assert from "node:assert/strict";
import { test } from "node:test";
import { anewDialogModel, planDialogModel, planOutcome, type PlanDialogContext } from "../ui/src/lib/runPlanDialogModel.ts";
import {
  credits, creditsFalExact, creditsFalUpperBound, creditsProvisional, creditsUnpriced, dirtyWithUnchanged, labelOf, planOf, step, subscriptionOnly, subscriptionWithMpw, withReuse, withReview,
} from "./fixtures/run-plan-dialog-plans.ts";

/**
 * The plan dialog's model (P5b S2): a server plan sorted into rows, totals and the few decisions the screen needs (can it run,
 * what ceiling, may it stop asking). Plain data in and out, so each case reads the numbers back.
 */

const ctx: PlanDialogContext = { labelOf };

test("a subscription-only plan: one image row, one image of the user's own subscription, nothing to spend or block", () => {
  const model = planDialogModel(subscriptionOnly(), ctx);
  assert.equal(model.variant, "plan");
  assert.deepEqual(model.counts, { run: 1, reuse: 0, unchanged: 0, held: 0 });
  assert.deepEqual(model.rows.map((row) => [row.label, row.kind, row.action, row.estimate]), [["Image", "image", "run", { kind: "images", n: 1 }]]);
  assert.deepEqual(model.totals, { images: 1, text: 0, credits: 0, creditsDevQuote: false, creditsUpperBound: false, unavailable: 0 });
  assert.equal(model.needsSpendCap, false);
  assert.equal(model.blocked, null);
  assert.deepEqual(planOutcome(model, false), { spendCap: null, dontAsk: false });
});

test("subscription plus a prompt-writing step: the text call is counted in its own unit and the rows keep dependency order", () => {
  const model = planDialogModel(subscriptionWithMpw(), ctx);
  assert.deepEqual(model.rows.map((row) => [row.label, row.kind, row.estimate]), [
    ["Prompt", "mpw", { kind: "text", n: 1 }], ["Image", "image", { kind: "images", n: 1 }],
  ]);
  assert.deepEqual(model.totals, { images: 1, text: 1, credits: 0, creditsDevQuote: false, creditsUpperBound: false, unavailable: 0 });
  assert.equal(model.spendCapMin, 1, "the text call is not part of what the server compares with a ceiling");
  assert.equal(model.rows[0]!.lane?.provider, "codex");
});

test("a firm credit plan sends its own ceiling (the quote); there is no field to type another", () => {
  const model = planDialogModel(credits(12), ctx);
  assert.equal(model.needsSpendCap, true);
  assert.equal(model.spendCapMin, 12);
  assert.equal(model.spendCapDefault, 12);
  assert.equal(model.totals.credits, 12);
  assert.equal(model.totals.creditsDevQuote, true, "a quote read from the development price table says so");
  assert.equal(model.blocked, null);
  assert.deepEqual(planOutcome(model, false), { spendCap: 12, dontAsk: false });
  assert.deepEqual(planOutcome(model, true), { spendCap: 12, dontAsk: false }, "the box does not exist for credits, so a stray true is dropped");
});

test("a provisional credit price takes no ceiling: the user acknowledges the estimate, and no ceiling is ever sent", () => {
  const model = planDialogModel(creditsProvisional(10), ctx);
  assert.equal(model.provisional, true);
  assert.equal(model.needsSpendCap, false, "the server refuses a ceiling against a provisional price, so none is asked for");
  assert.equal(model.spendsCredits, true, "and the policy line still goes with a credit step");
  assert.equal(model.totals.creditsDevQuote, true, "a price read from fal's development table says so");
  assert.deepEqual(model.rows[0]!.estimate, { kind: "credits", n: 10, provisional: true });
  assert.equal(planOutcome(model, false), null, "not acknowledged: the run stays disabled");
  assert.deepEqual(planOutcome(model, false, true), { spendCap: null, dontAsk: false });
  assert.deepEqual(planOutcome(model, true, true), { spendCap: null, dontAsk: false }, "no ceiling is sent for a provisional price, and the stray box is dropped");
});

test("a firm fal price keeps the ceiling and asks no acknowledgement; a plan that is blocked stays blocked whatever is acknowledged", () => {
  const firm = planDialogModel(creditsFalExact(8), ctx);
  assert.equal(firm.provisional, false);
  assert.equal(firm.needsSpendCap, true);
  assert.equal(firm.totals.creditsDevQuote, true);
  assert.deepEqual(firm.rows[0]!.estimate, { kind: "credits", n: 8 });
  assert.deepEqual(planOutcome(firm, false, true), { spendCap: 8, dontAsk: false }, "an acknowledgement changes nothing for a firm price");
  assert.deepEqual(planOutcome(firm, false), { spendCap: 8, dontAsk: false });
  const mixed = planOf([...creditsProvisional(10).steps, step({ stepId: "s9", nodeId: "n3", lane: { provider: "fal", model: "gpt-image-2-5-flare", billing: "credits" },
    estimate: { unit: null, amount: null, source: "unavailable:no-price-for-model-size-or-quality" } })]);
  const blocked = planDialogModel(mixed, ctx);
  assert.equal(blocked.blocked, "credits-unpriced");
  assert.equal(planOutcome(blocked, false, true), null);
});

test("a credit step with no price cannot run, and is not treated as free", () => {
  const model = planDialogModel(creditsUnpriced(), ctx);
  assert.equal(model.blocked, "credits-unpriced");
  assert.deepEqual(model.rows[0]!.estimate, { kind: "unavailable", n: 1 });
  assert.equal(model.totals.unavailable, 1);
  assert.equal(model.totals.credits, 0);
  assert.equal(planOutcome(model, false), null, "an unpriced plan has no confirmation");
});

test("an unpriced step on a subscription lane warns but does not block", () => {
  const plan = planOf([step({ stepId: "s1", nodeId: "n2", estimate: { unit: null, amount: null, source: "unavailable:no-price-source-for-lane" }, lane: { provider: "x", model: "m", billing: "dev" } })]);
  const model = planDialogModel(plan, ctx);
  assert.equal(model.blocked, null);
  assert.equal(model.totals.unavailable, 1);
  assert.equal(model.allowDontAsk, false);
});

test("a reused step is a row of its own with no estimate and is not counted as run", () => {
  const model = planDialogModel(withReuse(), ctx);
  assert.deepEqual(model.counts, { run: 1, reuse: 1, unchanged: 0, held: 0 });
  assert.deepEqual(model.rows.map((row) => [row.action, row.estimate]), [["reuse", null], ["run", { kind: "images", n: 1 }]]);
});

test("a step that reads a request in doubt is held: the plan cannot be confirmed, it points at what needs a check", () => {
  const model = planDialogModel(withReuse(), { ...ctx, heldNodeIds: ["n2"] });
  assert.equal(model.blocked, "held");
  assert.deepEqual(model.counts, { run: 0, reuse: 1, unchanged: 0, held: 1 });
  const held = model.rows.find((row) => row.action === "held");
  assert.equal(held?.nodeId, "n2");
  assert.equal(held?.estimate, null);
  assert.equal(planOutcome(model, false), null);
  assert.equal(model.allowDontAsk, false);
});

test("a review step says it costs nothing and stops the run there; a plan with one is never silenced", () => {
  const model = planDialogModel(withReview(), ctx);
  assert.deepEqual(model.rows.map((row) => [row.kind, row.estimate]), [["review", { kind: "review", n: 0 }], ["image", { kind: "images", n: 1 }]]);
  assert.equal(model.totals.unavailable, 0, "a review step is not a step without a price");
  assert.equal(model.allowDontAsk, false);
});

test("steps a dirty run leaves alone are listed after the steps that run, with the kind the caller knows", () => {
  const model = planDialogModel(dirtyWithUnchanged(), { ...ctx, kindOf: (id) => (id === "n1" ? "mpw" : null) });
  assert.deepEqual(model.rows.map((row) => [row.nodeId, row.action, row.kind]), [["n2", "run", "image"], ["n1", "unchanged", "mpw"]]);
  assert.equal(model.counts.unchanged, 1);
  assert.equal(model.rows[1]!.lane, null);
});

test("'don't ask again' is offered only for one priced subscription image, and never for credits, doubt, review or anew", () => {
  const offered = planDialogModel(subscriptionWithMpw(), ctx);
  assert.equal(offered.allowDontAsk, true);
  assert.match(offered.dontAskKey ?? "", /image:oauth:gpt-6-luna:subscription/);
  assert.match(offered.dontAskKey ?? "", /mpw:codex:gpt-6\.1-sol:subscription/, "turning the prompt step on or off is a different setup");
  assert.notEqual(planDialogModel(subscriptionOnly(), ctx).dontAskKey, offered.dontAskKey);
  assert.deepEqual(planOutcome(offered, true), { spendCap: null, dontAsk: true });

  const two = planOf([step({ stepId: "a", nodeId: "n2" }), step({ stepId: "b", nodeId: "n3" })]);
  const refused = {
    "two images": planDialogModel(two, ctx), "credits": planDialogModel(credits(), ctx), "unpriced": planDialogModel(creditsUnpriced(), ctx),
    "held": planDialogModel(subscriptionOnly(), { ...ctx, heldNodeIds: ["n2"] }), "review": planDialogModel(withReview(), ctx),
    "nothing to send": planDialogModel(planOf([]), ctx),
  };
  for (const [name, model] of Object.entries(refused)) {
    assert.equal(model.allowDontAsk, false, name);
    assert.equal(model.dontAskKey, null, name);
  }
  assert.equal("allowDontAsk" in anewDialogModel([{ attemptId: "att_1", createdAt: 1, provider: "oauth", model: "m" } as never], "p"), false, "the anew dialog has no such choice");
});

test("plan details are for development builds only, and the hash is cut to 12 characters", () => {
  const plan = subscriptionOnly();
  assert.equal(planDialogModel(plan, ctx).info, null);
  const dev = planDialogModel(plan, { ...ctx, showPlanInfo: true, template: { id: "basic-image", version: 1 } });
  assert.deepEqual(dev.info, { planHash: "0123456789ab", template: "basic-image@1" });
  assert.deepEqual(planDialogModel(plan, { ...ctx, showPlanInfo: true }).info, { planHash: "0123456789ab", template: null });
});

test("the same plan and context give the same model, and the plan is not touched", () => {
  const plan = subscriptionWithMpw();
  const before = JSON.stringify(plan);
  const settings = [{ label: "Prompt", value: "a harbour" }];
  assert.deepEqual(planDialogModel(plan, { ...ctx, settings, warnings: ["w"] }), planDialogModel(plan, { ...ctx, settings, warnings: ["w"] }));
  assert.equal(JSON.stringify(plan), before);
  const model = planDialogModel(plan, { ...ctx, settings, warnings: ["w"] });
  assert.deepEqual(model.settings, settings);
  assert.deepEqual(model.warnings, ["w"]);
});

/** The user's credits as the plan answer will give them from P6a; before that the dialog is given none. */
const balanceOf = (available: number, over: Partial<NonNullable<PlanDialogContext["balance"]>> = {}): NonNullable<PlanDialogContext["balance"]> => ({
  available, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: null }, ...over,
});

test("credits: a balance that covers the quote adds the 'balance after this run' line and blocks nothing", () => {
  const model = planDialogModel(credits(12), { ...ctx, signedIn: true, balance: balanceOf(50) });
  assert.deepEqual(model.balance, { have: 50, after: 38 });
  assert.equal(model.shortfall, null);
  assert.equal(model.blocked, null);
  assert.deepEqual(planOutcome(model, false), { spendCap: 12, dontAsk: false });
  assert.equal(planDialogModel(credits(12), { ...ctx, signedIn: true, balance: balanceOf(12) }).blocked, null, "a balance equal to the quote is enough");
});

test("credits: a balance below the quote blocks the run with what is needed and what is held, and no outcome can be confirmed", () => {
  const nextExpiry = { at: 1_800_000_000_000, amount: 5 };
  const model = planDialogModel(credits(12), { ...ctx, signedIn: true, balance: balanceOf(7, { nextExpiry, plan: { active: true, everGranted: true, nextGrantAt: 1_810_000_000_000 } }) });
  assert.equal(model.blocked, "insufficientCredits");
  assert.equal(model.balance, null, "no 'after' line for a run that cannot start");
  assert.equal(model.shortfall?.need, 12);
  assert.equal(model.shortfall?.have, 7);
  assert.deepEqual(model.shortfall?.balance.nextExpiry, nextExpiry);
  assert.equal(planOutcome(model, false), null, "planOutcome is null while blocked");
  assert.equal(planOutcome(model, false), null, "no ceiling the user types changes that");
});

test("credits: nothing left and no plan ever paid out is 'no plan', not a zero balance", () => {
  const noPlan = planDialogModel(credits(12), { ...ctx, signedIn: true, balance: balanceOf(0, { plan: null }) });
  assert.equal(noPlan.blocked, "noPlan");
  assert.equal(planOutcome(noPlan, false), null);
  assert.equal(noPlan.balance, null);
  const paidBefore = planDialogModel(credits(12), { ...ctx, signedIn: true, balance: balanceOf(0, { plan: { active: false, everGranted: true, nextGrantAt: null } }) });
  assert.equal(paidBefore.blocked, "insufficientCredits", "a plan that paid out before is a shortfall, not 'no plan'");
  const active = planDialogModel(credits(12), { ...ctx, signedIn: true, balance: balanceOf(0, { plan: { active: true, everGranted: false, nextGrantAt: null } }) });
  assert.equal(active.blocked, "insufficientCredits", "an active plan that has not paid out yet is a shortfall too");
});

test("credits: not signed in to HeiTuz blocks a credit plan with the sign-in prompt and no balance at all", () => {
  const model = planDialogModel(credits(12), { ...ctx, signedIn: false });
  assert.equal(model.blocked, "signInRequired");
  assert.equal(model.balance, null);
  assert.equal(model.shortfall, null);
  assert.equal(planOutcome(model, false), null);
  const withStaleBalance = planDialogModel(credits(12), { ...ctx, signedIn: false, balance: balanceOf(500) });
  assert.equal(withStaleBalance.blocked, "signInRequired", "a balance of someone signed out is not shown");
  assert.equal(withStaleBalance.balance, null);
});

test("credits: no balance source (every build before the credit plans) changes nothing, and is never read as zero", () => {
  for (const context of [ctx, { ...ctx, balance: null }, { ...ctx, signedIn: true, balance: null }] as PlanDialogContext[]) {
    const model = planDialogModel(credits(12), context);
    assert.equal(model.blocked, null);
    assert.equal(model.balance, null);
    assert.equal(model.shortfall, null);
    assert.equal(model.spendsCredits, true);
    assert.deepEqual(planOutcome(model, false), { spendCap: 12, dontAsk: false });
  }
});

test("credits: a plan that spends none ignores the balance and the sign-in, and the policy notice is for credit steps only", () => {
  for (const plan of [subscriptionOnly(), subscriptionWithMpw()]) {
    const model = planDialogModel(plan, { ...ctx, signedIn: false, balance: balanceOf(0, { plan: null }) });
    assert.equal(model.blocked, null);
    assert.equal(model.balance, null);
    assert.equal(model.spendsCredits, false);
  }
  assert.equal(planDialogModel(credits(12), ctx).spendsCredits, true);
  assert.equal(planDialogModel(creditsUnpriced(), ctx).spendsCredits, true, "an unpriced credit step still carries the notice");
});

test("credits: a plan held by a request in doubt or with an unpriced step keeps that reason first", () => {
  assert.equal(planDialogModel(credits(12), { ...ctx, heldNodeIds: ["n2"], signedIn: false }).blocked, "held");
  assert.equal(planDialogModel(creditsUnpriced(), { ...ctx, signedIn: true, balance: balanceOf(0, { plan: null }) }).blocked, "credits-unpriced");
});

test("credits: a plan stopped for being held or unpriced shows no balance and no shortfall, whatever the balance is", () => {
  for (const available of [0, 50]) {
    const known = { ...ctx, signedIn: true, balance: balanceOf(available, { plan: null }) } as PlanDialogContext;
    for (const model of [planDialogModel(creditsUnpriced(), known), planDialogModel(credits(12), { ...known, heldNodeIds: ["n2"] })]) {
      assert.notEqual(model.blocked, null);
      assert.equal(model.balance, null, "no 'balance N, after N' next to a quote that leaves a step out");
      assert.equal(model.shortfall, null);
    }
  }
});

test("a fal price that is a limit (through the cloud) is marked as one, keeps the ceiling and asks no acknowledgement; an exact one is not marked", () => {
  const limit = planDialogModel(creditsFalUpperBound(8), ctx);
  assert.equal(limit.totals.creditsUpperBound, true);
  assert.equal(limit.provisional, false);
  assert.equal(limit.needsSpendCap, true);
  assert.deepEqual(limit.rows[0]!.estimate, { kind: "credits", n: 8 });
  assert.deepEqual(planOutcome(limit, false), { spendCap: 8, dontAsk: false });
  assert.equal(planDialogModel(creditsFalExact(8), ctx).totals.creditsUpperBound, false);
});

test("a plan with a provisional step and a limit step is a start, never a ceiling", () => {
  const mixed = planOf([...creditsProvisional(10).steps, { ...creditsFalUpperBound(8).steps[0]!, stepId: "s3", nodeId: "n3" }]);
  const model = planDialogModel(mixed, ctx);
  assert.equal(model.provisional, true);
  assert.equal(model.totals.creditsUpperBound, false);
});
