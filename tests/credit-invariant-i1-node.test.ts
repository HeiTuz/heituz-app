import assert from "node:assert/strict";
import { test } from "node:test";
import type { PlanDialogModel } from "../ui/src/lib/runPlanDialogModel.ts";
import { credits, creditsProvisional, subscriptionOnly } from "./fixtures/run-plan-dialog-plans.ts";
import { createFlow, type Ask } from "./_creditInvariantUi.ts";
import { createNodeFlow } from "./_creditInvariantNodeUi.ts";

/**
 * I1 on the two paths the form test (credit-invariant-i1-confirm.test.ts) does not walk: a workflow node's run (storeNodeRunPlan.ts) and the
 * form's "generate anew" rule that skips the dialog. A run that spends credits asks for the server's plan first, shows it, and is sent only
 * with the plan hash and the ceiling the user confirmed; "do not ask again" is never honoured for credits.
 */

test("a node run that spends credits is planned first, shown, and sent with the plan hash and the ceiling", async (t) => {
  const { flow, restore } = await createNodeFlow();
  t.after(restore);
  const plan = credits(12);
  const shown: PlanDialogModel[] = [];
  const ok = await flow.run(plan, async (model) => { shown.push(model); return { spendCap: model.spendCapDefault, dontAsk: false }; });
  assert.equal(ok, true);
  assert.deepEqual(flow.posts.map((post) => post.dryRun), [true, false], "the plan comes first and the send second, nothing else is posted");
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.spendsCredits, true);
  assert.equal(shown[0]!.allowDontAsk, false);
  const sent = flow.posts[1]!.body;
  assert.equal(sent.expectedPlanHash, plan.planHash, "the send names the plan the user saw");
  assert.equal(sent.spendCap, 12);
  assert.equal(sent.dryRun, undefined);
});

test("a node credit run the user declines sends nothing", async (t) => {
  const { flow, restore } = await createNodeFlow();
  t.after(restore);
  assert.equal(await flow.run(credits(12), async () => null), false);
  assert.deepEqual(flow.posts.map((post) => post.dryRun), [true], "only the dry run left; no run was created");
});

test("'do not ask again' on a node credit plan is ignored: every credit run asks", async (t) => {
  const { flow, restore } = await createNodeFlow();
  t.after(restore);
  flow.forgetDontAsk();
  let asked = 0;
  const ask: Ask = async (model) => { asked += 1; return { spendCap: model.spendCapDefault, dontAsk: true }; };
  await flow.run(credits(12), ask);
  await flow.run(credits(12), ask);
  await flow.run(creditsProvisional(10), ask);
  await flow.run(creditsProvisional(10), ask);
  assert.equal(asked, 4);
  assert.equal(flow.posts.filter((post) => !post.dryRun).every((post) => typeof post.body.spendCap === "number" || post.body.spendCap === undefined), true);
});

test("a node run on one subscription image can be remembered, and still goes out with the plan hash and no ceiling", async (t) => {
  const { flow, restore } = await createNodeFlow();
  t.after(restore);
  flow.forgetDontAsk();
  const plan = subscriptionOnly();
  let asked = 0;
  await flow.run(plan, async (model) => { asked += 1; assert.equal(model.allowDontAsk, true); return { spendCap: null, dontAsk: true }; });
  assert.equal(await flow.run(plan, async () => { asked += 1; return null; }), true, "the remembered plan goes ahead without the dialog");
  assert.equal(asked, 1);
  const sent = flow.posts.find((post) => !post.dryRun)!.body;
  assert.equal(sent.expectedPlanHash, plan.planHash);
  assert.equal("spendCap" in sent, false);
  // A per-cell retry (forceConfirm) is always asked, remembered or not.
  assert.equal(await flow.run(plan, async () => { asked += 1; return null; }, { forceConfirm: true }), false);
  assert.equal(asked, 2);
});

test("the form's caller may not skip the dialog for a credit plan, whatever rule it passes", async (t) => {
  const { flow, restore } = await createFlow();
  t.after(restore);
  flow.forgetDontAsk();
  const plan = credits(9);
  let asked = 0;
  const ok = await flow.run([plan], async (model) => { asked += 1; return { spendCap: model.spendCapDefault, dontAsk: false }; }, { skipDialog: () => true });
  assert.equal(ok, true);
  assert.equal(asked, 1, "a skip rule that says yes to a credit plan is not followed");
  const sent = flow.posts.find((post) => !post.dryRun)!.body;
  assert.equal(sent.expectedPlanHash, plan.planHash);
  assert.equal(sent.spendCap, 9, "and the send carries the ceiling the user confirmed");
});
