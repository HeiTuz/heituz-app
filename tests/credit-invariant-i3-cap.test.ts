import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { checkSpendCap, summarizeEstimates } from "../lib/engine/estimate.ts";
import { defaultRunCreditCap } from "../shared/cloud/runCap.ts";
import { readFileSync } from "node:fs";
import { planDialogModel, planOutcome, withCreditContext } from "../ui/src/lib/runPlanDialogModel.ts";
import { runCapOf } from "../ui/src/lib/creditPlanModel.ts";
import { credits, creditsFalExact, labelOf, planOf, step, subscriptionOnly } from "./fixtures/run-plan-dialog-plans.ts";
import { startRunServer, type RunServer } from "./_creditRunServer.ts";
import { buttonsOf, dialogRenderer } from "./_runPlanRender.ts";

/**
 * I3: the one-run ceiling counts credits only, and the number the server
 * gets as `spendCap` is what the server compares (credits plus a subscription image each). What the user sees as the ceiling and what is
 * sent are therefore two numbers on a mixed plan; this file pins both, on the server and in the dialog. The screen says one read-only "up to N
 * credits" (credits only) and has no field to type another; the confirm button is the approval of the number the server is sent.
 */

const ctx = { labelOf };
const subscriptionImage = () => step({ stepId: "a", nodeId: "n1" });
const falSix = () => step({ stepId: "b", nodeId: "n2", lane: { provider: "fal", model: "nano-banana-2", billing: "credits" },
  estimate: { unit: "credits", amount: 6, source: "fal-price:1", basis: "exact" } });
const mixed = () => planOf([subscriptionImage(), falSix()]);
const SIGNED_IN = { signedIn: true, balance: { available: 500, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: null } } } as const;

test("a firm credit plan: the answer sends exactly the quote as the server ceiling, with nothing for the user to type", () => {
  const model = planDialogModel(creditsFalExact(8), { ...ctx, ...SIGNED_IN });
  assert.equal(model.needsSpendCap, true);
  assert.equal(model.provisional, false);
  assert.equal(model.spendCapDefault, 8);
  assert.equal(planOutcome(model, false)?.spendCap, 8);
  assert.equal(planOutcome(model, false)?.spendCap, model.spendCapDefault, "the ceiling is the plan's own: spendCapDefault is what `spend` of the server's summary says");
});

test("the ceiling the user sees counts credits only; what the server compares also counts the subscription image", () => {
  const model = planDialogModel(mixed(), { ...ctx, ...SIGNED_IN });
  assert.equal(model.totals.credits, 6, "the screen's number is the credits");
  assert.equal(model.totals.images, 1);
  assert.equal(model.spendCapDefault, 7, "the server's number is images plus credits");
  assert.equal(planOutcome(model, false)?.spendCap, 7);
});

test("the dialog has no field for a ceiling: it says 'up to N credits' (credits only), and a mixed plan says 6 while the button approves 7", async () => {
  const render = await dialogRenderer();
  for (const plan of [creditsFalExact(8), mixed()]) {
    const model = planDialogModel(plan, { ...ctx, ...SIGNED_IN });
    for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
      const html = render(locale, model);
      assert.doesNotMatch(html, /id="run-plan-cap"|<input[^>]*type="(text|number)"|inputMode|aria-invalid/, `${locale}: nothing to type`);
      assert.doesNotMatch(html, /run-plan__cap/, `${locale}: no ceiling field left in the markup`);
    }
  }
  const compact = render("ko", planDialogModel(creditsFalExact(8), { ...ctx, ...SIGNED_IN }));
  assert.match(compact, /이번 실행 최대 8 크레딧/);
  const confirm = (html: string) => buttonsOf(html).find((button) => /data-run-cap/.test(button.tag))!;
  assert.match(confirm(compact).tag, /data-run-cap="8"/);
  const mixedHtml = render("ko", planDialogModel(mixed(), { ...ctx, ...SIGNED_IN }));
  assert.match(mixedHtml, /이번 실행 최대 6 크레딧/, "the screen says credits only: 6");
  assert.match(confirm(mixedHtml).tag, /data-run-cap="7"/, "and the server is sent what it compares: 7");
  assert.doesNotMatch(mixedHtml, /최대 7/);
});

test("a per-run ceiling is compared with the credits only: a subscription image never counts against it", () => {
  const atCap = planDialogModel(mixed(), { ...ctx, ...SIGNED_IN, runCap: 6 });
  assert.equal(atCap.overRunCap, null, "6 credits fit a ceiling of 6 though the server's spend is 7");
  assert.equal(atCap.blocked, null);
  const over = planDialogModel(mixed(), { ...ctx, ...SIGNED_IN, runCap: 5 });
  assert.deepEqual(over.overRunCap, { cap: 5, need: 6 });
  assert.equal(over.blocked, "overRunCap");
  assert.equal(planOutcome(over, false), null);
  const subscription = planDialogModel(subscriptionOnly(), { ...ctx, runCap: 1 });
  assert.equal(subscription.overRunCap, null, "a plan on the user's own account has no ceiling to be over");
  assert.equal(subscription.needsSpendCap, false);
  assert.equal(planOutcome(subscription, false)?.spendCap, null);
});

test("raising the ceiling re-reads the same plan: the second look uses the new credits ceiling and the quote stays", () => {
  const over = planDialogModel(credits(12), { ...ctx, ...SIGNED_IN, runCap: 10 });
  assert.equal(over.blocked, "overRunCap");
  const raised = withCreditContext(over, { ...SIGNED_IN, runCap: 12 });
  assert.equal(raised.blocked, null);
  assert.equal(raised.overRunCap, null);
  assert.equal(raised.spendCapDefault, 12);
});

test("over the one-run limit the dialog offers to raise it to what this run needs, and that is what is stored on this device", async () => {
  const render = await dialogRenderer();
  const over = planDialogModel(credits(12), { ...ctx, ...SIGNED_IN, runCap: 10 });
  assert.equal(over.blocked, "overRunCap");
  assert.equal(planOutcome(over, false), null, "no confirm while the run is over the limit");
  const html = render("ko", over);
  const raise = buttonsOf(html).find((button) => /data-credit-exit="raise-cap"/.test(button.tag));
  assert.equal(raise?.text, "이번 실행 상한을 12 크레딧으로 올리기");
  assert.equal(buttonsOf(html).some((button) => /data-run-cap/.test(button.tag)), false, "and no button approves a ceiling meanwhile");
  // The button stores the need under the one key of the device setting, reads the credits again and puts the same plan to the new limit (O7).
  const source = readFileSync("ui/src/components/run-plan/CreditsBlocked.tsx", "utf8");
  const handler = source.match(/const raise = \(\) => \{([\s\S]*?)\n  \};/)?.[1] ?? "";
  assert.match(handler, /useRunCap\.getState\(\)\.set\(need\)/);
  assert.match(handler, /readCreditContext\(\)\.then\(\(context\) => onChange\(withCreditContext\(model, context\)\)\)/);
  assert.match(readFileSync("ui/src/lib/runCreditCap.ts", "utf8"), /const KEY = "imggen2\.runCreditCap\.v1"/);
  const raised = withCreditContext(over, { ...SIGNED_IN, runCap: 12 });
  assert.equal(raised.blocked, null, "with the limit raised the same plan can go ahead");
  assert.equal(planOutcome(raised, false)?.spendCap, 12);
});

test("the default ceiling is a tenth of the plan's monthly grant (credits), at least 1, and a stored choice wins", () => {
  assert.equal(defaultRunCreditCap(1000), 100);
  assert.equal(defaultRunCreditCap(5), 1);
  const answer = { state: "ready-beta", view: { enrollment: null, plans: [], balance: { granted: 300, available: 300 } }, beta: true } as never;
  const byDefault = runCapOf(null, answer);
  assert.deepEqual([byDefault.cap, byDefault.source], [30, "default"]);
  const stored = runCapOf(80, answer);
  assert.deepEqual([stored.cap, stored.source], [80, "user"]);
  assert.equal(runCapOf(null, null).cap, null);
});

test("the server's summary: spend is every unit but text, and a ceiling is exceeded only above it", () => {
  const summary = summarizeEstimates([
    { unit: "images", amount: 1, source: "subscription-image-count" },
    { unit: "credits", amount: 6, source: "fal-price:1", basis: "exact" },
    { unit: "text", amount: 1, source: "mpw-subscription-text-call" },
  ]);
  assert.equal(summary.byUnit.credits, 6);
  assert.equal(summary.spend, 7, "the prompt-writing call is not spend; the subscription image counts one");
  assert.equal(checkSpendCap(null, summary), null, "no ceiling: nothing to check");
  assert.equal(checkSpendCap(7, summary), null);
  assert.equal(checkSpendCap(6, summary)?.code, "SPEND_CAP_EXCEEDED", "6 is the credits; the server's total is 7");
  assert.equal(checkSpendCap(0, summarizeEstimates([{ unit: null, amount: null, source: "unavailable:x" }]))?.code, "SPEND_ESTIMATE_UNAVAILABLE");
});

let server: RunServer;
before(async () => { server = await startRunServer(); });
after(async () => { await server.close(); });

test("over HTTP: the ceiling equal to the quote plans, a ceiling under it is refused (422 SPEND_CAP_EXCEEDED), and neither sends anything", async () => {
  const graph = server.graphOf("seedream-5-5", "fal:1:1:1K");
  const sent = server.fake.posts.length;
  const shown = await server.post(graph("cap-plan", { dryRun: true }));
  assert.equal(shown.status, 200, JSON.stringify(shown.body));
  const quote = shown.body.summary.estimate.spend as number;
  assert.ok(quote > 0);
  assert.equal(shown.body.summary.estimate.byUnit.credits, quote, "a credit-only plan: the credits are the spend");
  const fits = await server.post(graph("cap-fits", { dryRun: true, spendCap: quote }));
  assert.equal(fits.status, 200, JSON.stringify(fits.body));
  const under = await server.post(graph("cap-under", { dryRun: true, spendCap: quote - 1 }));
  assert.equal(under.status, 422);
  assert.equal(under.body.error.code, "SPEND_CAP_EXCEEDED");
  assert.equal(server.fake.posts.length, sent, "a dry run, with or without a ceiling, sends nothing to fal");
});

test("over HTTP, at the send: a ceiling under the quote is refused before anything reaches fal, the quote itself is accepted", async () => {
  // The dry run only shows the plan; a real send is planned again and checked against the ceiling (lib/engine/planning/plan.ts) before anything
  // is created, and the executor re-checks every step at today's price right before it goes out (tests/run-executor.test.ts).
  const graph = server.graphOf("seedream-5-5", "fal:1:1:1K");
  const shown = await server.post(graph("cap-send-plan", { dryRun: true }));
  assert.equal(shown.status, 200, JSON.stringify(shown.body));
  const quote = shown.body.summary.estimate.spend as number;
  const planHash = shown.body.planHash as string;
  const sent = server.fake.posts.length;
  const under = await server.post(graph("cap-send-under", { expectedPlanHash: planHash, spendCap: quote - 1 }));
  assert.equal(under.status, 422, JSON.stringify(under.body));
  assert.equal(under.body.error.code, "SPEND_CAP_EXCEEDED");
  assert.equal(server.fake.posts.length, sent, "a refused send leaves nothing at fal");
  const fits = await server.post(graph("cap-send-fits", { expectedPlanHash: planHash, spendCap: quote }));
  assert.ok(fits.status === 200 || fits.status === 202, `the quote as the ceiling is accepted: ${fits.status} ${JSON.stringify(fits.body).slice(0, 300)}`);
});
