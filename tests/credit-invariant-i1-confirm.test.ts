import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { planDialogModel, planOutcome, type PlanDialogModel } from "../ui/src/lib/runPlanDialogModel.ts";
import { credits, creditsFalExact, creditsProvisional, creditsUnpriced, labelOf, planOf, step, subscriptionOnly, subscriptionWithMpw, withReuse, withReview } from "./fixtures/run-plan-dialog-plans.ts";
import { presentationOf } from "../ui/src/lib/runPlanPresentation.ts";
import { createFlow, type Ask } from "./_creditInvariantUi.ts";
import { buttonsOf, dialogRenderer } from "./_runPlanRender.ts";

/**
 * I1: a run that spends credits always goes through the server's dry-run plan and the
 * user's confirmation, and "do not ask again" exists only for one subscription image. These run the form's real confirmation flow with a
 * recording fetch, so a screen rewrite that sends a credit run without the plan, drops the plan hash, or offers the box for credits fails here.
 */

const ctx = { labelOf };
const root = fileURLToPath(new URL("../", import.meta.url));

test("a credit plan is asked for first (dry run), shown, and only then sent with the plan hash and the ceiling", async (t) => {
  const { flow, restore } = await createFlow();
  t.after(restore);
  const plan = credits(12);
  const shown: PlanDialogModel[] = [];
  const ok = await flow.run([plan], async (model) => { shown.push(model); return { spendCap: model.spendCapDefault, dontAsk: false }; });
  assert.equal(ok, true);
  assert.deepEqual(flow.posts.map((post) => post.dryRun), [true, false], "the plan comes first and the send second, nothing else is posted");
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.spendsCredits, true);
  assert.equal(shown[0]!.dontAskKey, null);
  assert.equal(shown[0]!.allowDontAsk, false);
  const sent = flow.posts[1]!.body;
  assert.equal(sent.expectedPlanHash, plan.planHash, "the send names the plan the user saw");
  assert.equal(sent.spendCap, 12);
  assert.equal(sent.dryRun, undefined);
});

test("a credit plan the user declines sends nothing", async (t) => {
  const { flow, restore } = await createFlow();
  t.after(restore);
  assert.equal(await flow.run([credits(12)], async () => null), false);
  assert.deepEqual(flow.posts.map((post) => post.dryRun), [true], "only the dry run left; no run was created");
});

test("saying 'do not ask again' on a credit plan is ignored: the next credit run is asked again", async (t) => {
  const { flow, restore } = await createFlow();
  t.after(restore);
  flow.forgetDontAsk();
  let asked = 0;
  const ask: Ask = async (model) => { asked += 1; return { spendCap: model.spendCapDefault, dontAsk: true }; };
  await flow.run([credits(12)], ask);
  await flow.run([credits(12)], ask);
  assert.equal(asked, 2);
  await flow.run([creditsProvisional(10)], async (model) => { asked += 1; return model.provisional ? { spendCap: null, dontAsk: true } : null; });
  await flow.run([creditsProvisional(10)], async () => { asked += 1; return { spendCap: null, dontAsk: true }; });
  assert.equal(asked, 4, "a provisional credit price is asked every time too");
});

test("a single subscription image can be remembered, and the run it skips still carries the plan hash and no ceiling", async (t) => {
  const { flow, restore } = await createFlow();
  t.after(restore);
  flow.forgetDontAsk();
  const plan = subscriptionOnly();
  let asked = 0;
  await flow.run([plan], async (model) => { asked += 1; assert.equal(model.allowDontAsk, true); return { spendCap: null, dontAsk: true }; });
  assert.equal(await flow.run([plan], async () => { asked += 1; return null; }), true, "the remembered plan goes ahead without the dialog");
  assert.equal(asked, 1);
  const sent = flow.posts.find((post) => !post.dryRun)!.body;
  assert.equal(sent.expectedPlanHash, plan.planHash);
  assert.equal("spendCap" in sent, false);
});

test("a plan the server refuses as changed (it grew a credit step) is shown again even when it was skipped or remembered", async (t) => {
  const { flow, restore } = await createFlow();
  t.after(restore);
  flow.forgetDontAsk();
  const first = subscriptionOnly();
  const grown = credits(9);
  const shown: PlanDialogModel[] = [];
  const ok = await flow.run([first, grown], async (model) => { shown.push(model); return { spendCap: model.spendCapDefault, dontAsk: false }; }, {
    skipDialog: (plan) => !plan.steps.some((s) => s.lane.billing === "credits"),
    sends: [{ status: 409, body: { error: { code: "PLAN_CHANGED", message: "changed" } } }, { status: 200, body: grown }],
  });
  assert.equal(ok, true);
  assert.equal(shown.length, 1, "the first plan went ahead by the caller's rule, the changed one was shown");
  assert.equal(shown[0]!.notice, "changed");
  assert.equal(shown[0]!.spendsCredits, true);
  const sends = flow.posts.filter((post) => !post.dryRun);
  assert.equal(sends[0]!.body.expectedPlanHash, first.planHash);
  assert.equal(sends[1]!.body.expectedPlanHash, grown.planHash);
  assert.equal(sends[1]!.body.spendCap, 9);
});

test("the box is offered only for one priced subscription image (plus its prompt call)", () => {
  const offered = (plan: Parameters<typeof planDialogModel>[0]) => planDialogModel(plan, ctx);
  assert.equal(offered(subscriptionOnly()).allowDontAsk, true);
  assert.equal(offered(subscriptionWithMpw()).allowDontAsk, true);
  assert.equal(offered(credits(12)).allowDontAsk, false);
  assert.equal(offered(creditsProvisional()).allowDontAsk, false);
  assert.equal(offered(withReview()).allowDontAsk, false, "a review step is a decision, not a repeat");
  const twoImages = planOf([step({ stepId: "a", nodeId: "n1" }), step({ stepId: "b", nodeId: "n2" })]);
  assert.equal(offered(twoImages).allowDontAsk, false);
  const mixed = planOf([step({ stepId: "a", nodeId: "n1" }), step({ stepId: "b", nodeId: "n2", lane: { provider: "fal", model: "nano-banana-2", billing: "credits" },
    estimate: { unit: "credits", amount: 6, source: "fal-price:1", basis: "exact" } })]);
  assert.equal(offered(mixed).allowDontAsk, false, "one subscription image next to a credit step is a credit plan");
  // The answer cannot smuggle it in either: planOutcome keeps the flag only where it is offered.
  assert.equal(planOutcome(offered(credits(12)), true)?.dontAsk, false);
  assert.equal(planOutcome(offered(subscriptionOnly()), true)?.dontAsk, true);
});

test("a blocked credit plan has no outcome: nothing can be confirmed while the plan is stopped", () => {
  const model = (signedIn: boolean | undefined) => planDialogModel(credits(12), { ...ctx, ...(signedIn === undefined ? {} : { signedIn }) });
  assert.equal(model(false).blocked, "signInRequired");
  assert.equal(planOutcome(model(false), false), null);
  const short = planDialogModel(credits(12), { ...ctx, signedIn: true, balance: { available: 3, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: null } } });
  assert.equal(short.blocked, "insufficientCredits");
  assert.equal(planOutcome(short, false), null);
});

test("every UI call that starts a run from a plan names the plan it showed", () => {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path); else if (/\.(ts|tsx)$/.test(entry.name)) files.push(path);
    }
  };
  walk("ui/src");
  const callers = files.filter((file) => !/ui\/src\/lib\/api-(runs|template-runs)\.ts$/.test(file) && /\b(submitTemplateRun|submitNodeRun)\(/.test(readFileSync(join(root, file), "utf8")));
  assert.deepEqual(callers.sort(), ["ui/src/components/styles/styleWorkflow.ts", "ui/src/store/storeFormPlan.ts", "ui/src/store/storeNodeRunPlan.ts"]);
  for (const file of callers) {
    const source = readFileSync(join(root, file), "utf8");
    for (const call of source.match(/\b(?:submitTemplateRun|submitNodeRun)\([^\n]*/g) ?? []) assert.match(call, /expectedPlanHash: plan\.planHash/, file);
    // And the plan is planned and confirmed before the send (the behaviour is run by credit-invariant-i1-node.test.ts and the tests above).
    const body = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    const send = body.search(/\bawait (?:submitTemplateRun|submitNodeRun)\(/);
    assert.ok(send > 0, `${file} has no send`);
    const planned = body.search(/\bawait (?:planTemplateRun|planNodeRun)\(/);
    assert.ok(planned >= 0 && planned < send, `${file} sends before it plans`);
    const asked = body.search(/\bawait (?:confirmPlan|askPlanConfirm)\(/);
    assert.ok(asked >= 0 && asked < send, `${file} sends before it asks the user`);
  }
});

test("the short and the full drawing of one plan send the same answer: the outcome belongs to the plan, not to how it is drawn", async () => {
  const render = await dialogRenderer();
  const signedIn = { signedIn: true, balance: { available: 500, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: null } } } as const;
  const mixed = planOf([step({ stepId: "a", nodeId: "n1" }), step({ stepId: "b", nodeId: "n2", lane: { provider: "fal", model: "nano-banana-2", billing: "credits" },
    estimate: { unit: "credits", amount: 6, source: "fal-price:1", basis: "exact" } })]);
  const plans = [credits(12), creditsFalExact(8), creditsProvisional(10), mixed, subscriptionOnly(), subscriptionWithMpw()];
  for (const plan of plans) {
    const model = planDialogModel(plan, { ...ctx, ...signedIn });
    const compact = { ...model, presentation: "compact" as const }, full = { ...model, presentation: "full" as const };
    for (const [dontAsk, ack] of [[false, false], [true, false], [false, true], [true, true]] as const) {
      assert.deepEqual(planOutcome(compact, dontAsk, ack), planOutcome(full, dontAsk, ack), `outcome does not depend on the drawing (${model.dontAskKey ?? "-"} ${dontAsk} ${ack})`);
    }
    // What the screen gives to a yes: the same confirm button, with the same ceiling and the same wait for the check, in either drawing.
    const confirmOf = (m: PlanDialogModel) => buttonsOf(render("en", m)).find((button) => /data-variant="primary"/.test(button.tag) && !/aria-expanded/.test(button.tag));
    const [a, b] = [confirmOf(compact), confirmOf(full)];
    assert.equal(/data-run-cap="(\d+)"/.exec(a?.tag ?? "")?.[1], /data-run-cap="(\d+)"/.exec(b?.tag ?? "")?.[1], "the same ceiling goes with the yes");
    assert.equal(/aria-disabled="true"/.test(a?.tag ?? ""), /aria-disabled="true"/.test(b?.tag ?? ""), "the same wait before it is live");
  }
  // And which drawing a plan gets is decided in one place, from the plan alone.
  assert.equal(presentationOf(planDialogModel(creditsFalExact(8), ctx)), "compact");
  assert.equal(presentationOf(planDialogModel(credits(12), ctx)), "compact");
  for (const plan of [creditsProvisional(10), mixed, subscriptionOnly(), subscriptionWithMpw(), withReuse(), withReview()]) assert.equal(presentationOf(planDialogModel(plan, ctx)), "full");
});

test("the short confirmation is only for one firm credit step (a refining text step may go with it), never a graph run, a start, or anything held, reused or unpriced", () => {
  const withText = planOf([step({ stepId: "t", nodeId: "n1", nodeType: "mpw.enhance", estimate: { unit: "text", amount: 1, source: "mpw-subscription-text-call" },
    lane: { provider: "codex", model: "gpt-6.1-sol", billing: "subscription" } }), ...creditsFalExact(8).steps]);
  assert.equal(planDialogModel(withText, ctx).presentation, "compact", "the prompt-refining step is the user's own account and has no price: it may go with the credit step");
  assert.equal(planDialogModel(creditsFalExact(8), { ...ctx, lead: "upstream" }).presentation, "full", "a run on the canvas graph lists its steps");
  assert.equal(planDialogModel(creditsUnpriced(), ctx).presentation, "full", "a step without a price is not confirmed in one line");
  assert.equal(planDialogModel(creditsFalExact(8), { ...ctx, heldNodeIds: ["n2"] }).presentation, "full", "a held step is not");
  const two = planOf([...creditsFalExact(8).steps, { ...creditsFalExact(8).steps[0]!, stepId: "s3", nodeId: "n3" }]);
  assert.equal(planDialogModel(two, ctx).presentation, "full", "two credit steps are a plan to read");
});

test("before the work defaults are seen 'don't ask again' is not honoured, even for one subscription image that was remembered", async (t) => {
  const { flow, restore } = await createFlow();
  t.after(restore);
  flow.forgetDontAsk();
  const plan = subscriptionOnly();
  let asked = 0;
  const ask: Ask = async (model) => { asked += 1; return { spendCap: null, dontAsk: model.allowDontAsk }; };
  await flow.run([plan], ask);
  assert.equal(asked, 1);
  assert.equal(await flow.run([plan], async () => { asked += 1; return null; }), true, "once seen and remembered, the same plan goes ahead without the dialog");
  assert.equal(asked, 1);
  // The defaults are not seen (a device that lost the record): the remembered plan is asked again.
  globalThis.localStorage.removeItem("imggen2.workSettingsSeen.v1");
  assert.equal(await flow.run([plan], async () => { asked += 1; return { spendCap: null, dontAsk: false }; }), true);
  assert.equal(asked, 2, "unseen: dontAsk is ignored and the dialog is shown");
});
