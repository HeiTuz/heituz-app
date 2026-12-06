import assert from "node:assert/strict";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import type { RunView } from "../shared/run/view.ts";
import { BETA_CONTACT_URL } from "../ui/src/lib/betaContact.ts";
import { accountIdOf } from "../ui/src/lib/creditPlanModel.ts";
import { runCreditOutcome } from "../ui/src/lib/runStepsModel.ts";
import { planDialogModel } from "../ui/src/lib/runPlanDialogModel.ts";
import { credits, labelOf } from "./fixtures/run-plan-dialog-plans.ts";
import { loadUiModule } from "./_renderUi.ts";
import { buttonsOf } from "./_runPlanRender.ts";

/**
 * The smaller parts of the credit surfaces (plan v2 P4 BC): what a finished run says about credits, the one local date the plan block and the plan dialog
 * share, how many images a plan's grant makes on a sample model, the beta exit with no address named, and the balance being read again at once when a run ends.
 */

type Json = Record<string, unknown>;
const attempt = (state: string): Json => ({ attemptId: `att_${state}`, number: 1, state, supersedes: null, provider: "fal", model: "m", renderer: null, providerTaskId: null, stage: null,
  reasonCode: null, reason: null, requestHash: "h", reconcilable: false, result: null, resultText: null, results: [], createdAt: 1, submittedAt: 2, finishedAt: null });
const imageStep = (state: string, estimate: Json | null, over: Json = {}): Json => ({ stepId: "stp_image", ordinal: 0, nodeId: "image", nodeType: "image.generate", requestId: "req", disposition: "run",
  dependsOn: [], estimate, reasonCode: null, reason: null, state, inputHash: "i", reuse: { policy: "never", candidate: null, applied: false }, resultText: null, reusedFromAttemptId: null,
  clientSnapshot: null, attempts: [attempt(state)], ...over });
const run = (steps: Json[]): RunView => ({ schema: "imggen2.run/1", runId: "r", requestId: "req", sessionId: null, graphVersion: null, mode: "upstream", source: "template", surface: null,
  state: "running", createdAt: 1, updatedAt: 1, finishedAt: null, planHash: "p", provenance: { workflowHash: "w", template: { id: "basic-image", version: 1 }, bindings: {} }, summary: null,
  unchanged: [], spendCap: null, steps }) as unknown as RunView;
const priced = (amount: number | null, unit: string | null = "credits") => ({ unit, amount, source: "test" });
const done = (over: Json = {}) => imageStep("succeeded", priced(6), { attempts: [{ ...attempt("succeeded"), result: { filename: "a.png" }, results: [{ filename: "a.png" }], finishedAt: 3 }], ...over });

test("what a finished run says about credits: an estimate of what a finished credit step used, 'held' for one in doubt, and nothing for failure, reuse or the user's own account", () => {
  assert.deepEqual(runCreditOutcome(run([done()])), { kind: "used", n: 6 });
  assert.deepEqual(runCreditOutcome(run([imageStep("unknown", priced(6))])), { kind: "held" }, "a step in doubt may still have credits on temporary hold: no amount is claimed");
  assert.equal(runCreditOutcome(run([imageStep("failed", priced(6))])), null, "a failed step says nothing about cost");
  assert.equal(runCreditOutcome(run([imageStep("skipped", priced(6), { attempts: [] })])), null);
  assert.equal(runCreditOutcome(run([imageStep("canceled", priced(6))])), null);
  assert.equal(runCreditOutcome(run([done({ estimate: priced(1, "images") })])), null, "a run of the user's own account used no credits");
  assert.equal(runCreditOutcome(run([done({ estimate: priced(null) })])), null, "no price is not a price of zero");
  assert.equal(runCreditOutcome(run([done({ reusedFromAttemptId: "att_old" })])), null, "a reused result cost nothing this time");
  assert.equal(runCreditOutcome(run([])), null);
});

test("the beta exit with no address named: nothing to open, the account id to copy, and no notice sign-up", async () => {
  assert.equal(BETA_CONTACT_URL, null, "no address is named until the business decision (plan v2 O5) is made");
  assert.equal(accountIdOf({ state: "ready-beta", accountId: "acct-9" } as never), "acct-9");
  assert.equal(accountIdOf({ state: "signedOut" }), null);
  assert.equal(accountIdOf(null), null);
  const PLAN: Plugin = { name: "plan-stand-in", setup(b) {
    b.onResolve({ filter: /hooks\/useCreditPlan$/ }, () => ({ path: "plan-hook", namespace: "plan-stand-in" }));
    b.onResolve({ filter: /lib\/creditPlan$/ }, () => ({ path: "plan-api", namespace: "plan-stand-in" }));
    b.onLoad({ filter: /^plan-hook$/, namespace: "plan-stand-in" }, () => ({ loader: "js", contents: "export const useCreditPlan = () => globalThis.__plan; export const readCreditContext = async () => ({}); export const refreshCreditPlan = async () => {}; export const cloudLogin = async () => {}; export const cloudLogout = async () => {};" }));
    b.onLoad({ filter: /^plan-api$/, namespace: "plan-stand-in" }, () => ({ loader: "js", contents: "export const openPlanPage = async () => ({ kind: 'opened' }); export const localDateOf = () => 'd'; export const localMomentOf = () => 'm';" }));
  } };
  const screen = await loadUiModule<{ dialog(model: unknown, plan: unknown): string; setLocale(locale: string): void }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { PlanContent } from "./ui/src/components/run-plan/PlanContent.tsx";
    export const setLocale = (locale) => { Object.assign(useAppStore.getState(), { locale }); };
    export const dialog = (model, plan) => { globalThis.__plan = plan; return renderToStaticMarkup(createElement(PlanContent, { model, onSettle() {} })); };`, [PLAN]);
  const model = planDialogModel(credits(12), { labelOf, signedIn: true, balance: { available: 0, nextExpiry: null, plan: null, creditAccess: false } });
  assert.equal(model.blocked, "creditBetaRequired");
  const html = screen.dialog(model, { state: "ready-beta", accountId: "acct-9", creditAccess: false });
  assert.match(html, /data-credit-block="creditBetaRequired"/);
  assert.ok(buttonsOf(html).some((button) => /data-account-copy/.test(button.tag) && button.text === "계정 ID 복사"), "the account id can be copied");
  assert.equal(buttonsOf(html).some((button) => /data-beta-apply/.test(button.tag)), false, "no address, no link");
  assert.doesNotMatch(html, /알림|notify/i, "and no sign-up for a notice is made");
  assert.equal(buttonsOf(html).some((button) => /^(실행|\d+ 크레딧으로 만들기)/.test(button.text)), false, "nothing to confirm");
  const noAccount = screen.dialog(model, { state: "ready-beta", creditAccess: false });
  assert.equal(buttonsOf(noAccount).some((button) => /data-account-copy/.test(button.tag)), false, "a session that names no account has none to copy");
});

test("the balance is read again at once when a run ends, from the form's run or from the requests in flight, and only then", async () => {
  const hook = await loadUiModule<{ watchCreditCompletions(): () => void; stores(): { form: { setState(state: unknown): void } } }>(`
    export { watchCreditCompletions } from "./ui/src/hooks/useCreditPlan.ts";
    import { useFormRunStore } from "./ui/src/store/formRunState.ts";
    export const stores = () => ({ form: useFormRunStore });`);
  const reads: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => { reads.push(String(input)); return Response.json({ state: "unavailable" }); }) as typeof fetch;
  try {
    const { form } = hook.stores();
    const moving = run([imageStep("accepted", priced(6))]);
    const ended = { ...run([done()]), state: "succeeded" } as RunView;
    form.setState({ run: moving });
    const stop = hook.watchCreditCompletions();
    const count = () => reads.filter((url) => url.includes("/api/credit-plan")).length;
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
    form.setState({ run: moving });
    await settle();
    assert.equal(count(), 0, "a run that is still going reads nothing");
    form.setState({ run: ended });
    await settle();
    assert.equal(count(), 1, "the run ended: the balance is read at once");
    form.setState({ run: ended });
    await settle();
    assert.equal(count(), 1, "an ended run that is shown again reads nothing more");
    form.setState({ run: null });
    await settle();
    assert.equal(count(), 1, "nor does putting it away");
    stop();
    form.setState({ run: moving });
    form.setState({ run: ended });
    await settle();
    assert.equal(count(), 1, "stopped: nothing listens");
  } finally { globalThis.fetch = realFetch; }
});

test("each plan says what its credits make on a sample model, in the plan list and on the plan the person is on; a start says 'up to'; no price, no line", async () => {
  const hinted = (hints: unknown) => ({ name: "lane-stand-in", setup(b: Parameters<Plugin["setup"]>[0]) {
    b.onResolve({ filter: /hooks\/useLaneCatalog$/ }, () => ({ path: "lane-hook", namespace: "lane-stand-in" }));
    b.onLoad({ filter: /^lane-hook$/, namespace: "lane-stand-in" }, () => ({ loader: "js", contents: `export const useLaneCatalog = () => ({ catalog: { fal: { creditHints: ${JSON.stringify(hints)} } } });` }));
  } }) as Plugin;
  const PLAN: Plugin = { name: "plan-stand-in", setup(b) {
    b.onResolve({ filter: /hooks\/useCreditPlan$/ }, () => ({ path: "plan-hook", namespace: "plan-stand-in" }));
    b.onResolve({ filter: /lib\/creditPlan$/ }, () => ({ path: "plan-api", namespace: "plan-stand-in" }));
    b.onLoad({ filter: /^plan-hook$/, namespace: "plan-stand-in" }, () => ({ loader: "js", contents: "export const useCreditPlan = () => globalThis.__plan; export const readCreditContext = async () => ({}); export const refreshCreditPlan = async () => {}; export const cloudLogin = async () => {}; export const cloudLogout = async () => {};" }));
    b.onLoad({ filter: /^plan-api$/, namespace: "plan-stand-in" }, () => ({ loader: "js", contents: "export const openPlanPage = async () => ({ kind: 'opened' }); export const localDateOf = () => 'd'; export const localMomentOf = () => 'm';" }));
  } };
  const load = (hints: unknown) => loadUiModule<{ block(answer: unknown): string }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { CreditPlanBody } from "./ui/src/components/settings/CreditPlanBody.tsx";
    export const block = (answer) => { globalThis.__plan = answer; return renderToStaticMarkup(createElement(CreditPlanBody)); };`, [PLAN, hinted(hints)]);
  const END = Date.UTC(2026, 10, 14, 3);
  const view = (enrolled: boolean) => ({ enrollment: enrolled ? { planId: "plan-s", status: "active", cycleIndex: 0, periodStart: END - 31 * 86_400_000, periodEnd: END, pendingPlanId: null, nextChargeAt: END, cardLabel: null, failureCode: null } : null,
    plans: [{ planId: "plan-s", priceKrw: 10_000, grantCredits: 100 }, { planId: "plan-l", priceKrw: 30_000, grantCredits: 400 }], addons: [], balance: { available: 70, held: 0, spent: 30, expired: 0, granted: 100, nextExpiry: null },
    nextExpiring: null, everGranted: true, paymentPageUrl: "https://pay.example.test/" });
  const answer = (enrolled: boolean) => ({ state: "ready", view: view(enrolled), paymentsOpen: true, hasGrants: true, accountId: "acct", creditAccess: true });
  // The count and whether it is an "up to" (the wording itself is not pinned): "16" is a count, "11+" a count that can only be higher.
  const lines = (html: string) => [...html.matchAll(/data-plan-sample="true">([^<]*)</g)].map((match) => { const found = /(\d+)장(까지)?/.exec(match[1]!); return found ? `${found[1]}${found[2] ? "+" : ""}` : match[1]; });
  const firm = await load({ a: { amount: 6, basis: "firm" } });
  assert.deepEqual(lines(firm.block(answer(false))), ["16", "66"], "the plan list: 100 / 6 and 400 / 6");
  assert.deepEqual(lines(firm.block(answer(true))), ["16"], "the plan the person is on");
  const start = await load({ a: { amount: 9, basis: "provisional" } });
  assert.deepEqual(lines(start.block(answer(false))), ["11+", "44+"], "a start can only be higher, so the count is 'up to'");
  const none = await load({});
  assert.deepEqual(lines(none.block(answer(false))), [], "no price, no line, never 'about 0 images'");
});
