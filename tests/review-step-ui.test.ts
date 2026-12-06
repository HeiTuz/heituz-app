import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * A run that waits at a review step (P5b S13), rendered to markup: the step bar and the hold sheet say "waiting for a check" with the
 * two answers, the app's restart cancels the wait and says so, both answers are off while one is on its way, and the "continue"
 * question shows what is left and cannot be confirmed when the credits do not cover it. The ledger side is tested in review-ledger-ui.test.ts.
 */

interface Rendered {
  setLocale(locale: string): void;
  setForm(patch: Record<string, unknown>): void;
  setApp(patch: Record<string, unknown>): void;
  bar(run: unknown): string;
  sheet(): string;
  rail(): string;
  homeCard(): string;
  notice(): string;
  noticeWithBar(): string;
  dialog(model: unknown): string;
  continueModel(run: unknown, ctx?: Record<string, unknown>): unknown;
  rejectModel(): unknown;
}

async function load(): Promise<Rendered> {
  return loadUiModule<Rendered>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { useFormRunStore } from "./ui/src/store/formRunState";
    import { RunStepsBar } from "./ui/src/components/form/RunStepsBar.tsx";
    import { HoldCenter } from "./ui/src/components/hold/HoldCenter.tsx";
    import { HomeHoldCard } from "./ui/src/components/home/HomeHoldCard.tsx";
    import { ClassicHoldNotice } from "./ui/src/components/ClassicHoldNotice.tsx";
    import { NavRail } from "./ui/src/components/NavRail.tsx";
    import { RunPlanDialog } from "./ui/src/components/run-plan/RunPlanDialog.tsx";
    import { continueDialogModel, rejectDialogModel } from "./ui/src/lib/reviewDialogModel.ts";
    export const setLocale = (locale) => { Object.assign(useAppStore.getState(), { locale }); };
    // Server rendering reads the store's initial state, so the test changes that object.
    export const setApp = (patch) => { Object.assign(useAppStore.getState(), patch); };
    export const setForm = (patch) => { Object.assign(useFormRunStore.getInitialState(), patch); };
    export const bar = (run) => { Object.assign(useFormRunStore.getInitialState(), { run }); return renderToStaticMarkup(createElement(RunStepsBar)); };
    export const sheet = () => renderToStaticMarkup(createElement(HoldCenter));
    export const rail = () => renderToStaticMarkup(createElement(NavRail));
    export const homeCard = () => renderToStaticMarkup(createElement(HomeHoldCard));
    export const notice = () => renderToStaticMarkup(createElement(ClassicHoldNotice));
    export const noticeWithBar = () => renderToStaticMarkup(createElement(ClassicHoldNotice, { withBar: true }));
    export const dialog = (model) => renderToStaticMarkup(createElement(RunPlanDialog, { model, onSettle() {} }));
    export const continueModel = (run, ctx = {}) => continueDialogModel(run, { labelOf: (step) => step.nodeId, billingOf: () => "credits", ...ctx });
    export const rejectModel = () => rejectDialogModel();`);
}

const attempt = (state: string, over: Record<string, unknown> = {}) => ({ attemptId: `att_${state}`, number: 1, state, supersedes: null, provider: "user", model: "review", renderer: null, providerTaskId: null,
  stage: null, reasonCode: null, reason: null, requestHash: "h", reconcilable: false, result: null, resultText: null, results: [], createdAt: 1, submittedAt: null, finishedAt: null, ...over });
const step = (nodeId: string, nodeType: string, state: string, attempts: unknown[], over: Record<string, unknown> = {}) => ({ stepId: `stp_${nodeId}`, ordinal: 0, nodeId, nodeType, requestId: `req_${nodeId}`,
  disposition: "run", dependsOn: [], estimate: { unit: null, amount: null, source: "t" }, reasonCode: null, reason: null, state, inputHash: "i",
  reuse: { policy: "never", candidate: null, applied: false }, resultText: null, reusedFromAttemptId: null, clientSnapshot: null, attempts, ...over });
const gate = (state: string, over: Record<string, unknown> = {}) => step("gate", "review.gate", state, [attempt(state, over)]);
const imagePlanned = () => step("image", "image.generate", "planned", [attempt("planned", { provider: "fal", model: "fal-test-model" })],
  { dependsOn: ["stp_gate"], estimate: { unit: "credits", amount: 5, source: "fixture" } });
const run = (steps: unknown[], state = "awaiting_user") => ({ schema: "imggen2.run/1", runId: "run_1", requestId: "req_1", sessionId: null, graphVersion: null, mode: "upstream", source: "template", surface: null,
  state, createdAt: 1, updatedAt: 1, finishedAt: null, planHash: "plan-1", provenance: { workflowHash: "w", template: { id: "basic-image", version: 1 }, bindings: { prompt: "a harbour at dusk", mpwEnabled: false } },
  summary: null, unchanged: [], spendCap: null, steps });
const waiting = () => run([gate("awaiting_user"), imagePlanned()]);
const restarted = () => run([gate("canceled", { reasonCode: "ENGINE_RESTARTED_WHILE_AWAITING_USER" }), step("image", "image.generate", "failed", [attempt("failed")])], "failed");
const subject = { key: "run_1:stp_gate", runId: "run_1", requestId: "req_1", stepId: "stp_gate", attemptId: "att_awaiting_user", source: "create", prompt: "a harbour at dusk", restarted: false };

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const buttonsOf = (html: string) => html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
const reset = (view: Rendered) => view.setForm({ run: null, reviews: [], responding: [] });

test("the step bar says the run waits for a check, asks what to do, and offers exactly continue and stop", async () => {
  const view = await load();
  reset(view);
  view.setLocale("ko");
  const html = view.bar(waiting());
  assert.match(html, /<li class="run-steps__step" data-step="review" data-state="awaiting">/, "the review step is a row of its own, in the waiting state");
  assert.match(text(html), /검수 확인 대기/);
  assert.match(html, /<span class="ui-status-mark hold-row__status review-row__status"[^>]*role="status"[^>]*>[\s\S]*?확인 대기<\/span>/);
  assert.match(text(html), /결과를 확인하고 계속할지 고르세요/);
  const buttons = buttonsOf(html).filter((tag) => /hold-row__action/.test(tag));
  assert.deepEqual(buttons.map((tag) => text(tag)), ["계속", "멈춤"]);
  assert.ok(buttons.every((tag) => !/disabled/.test(tag)));
  assert.doesNotMatch(html, /run-steps__dismiss/, "a run that waits is not over, so it cannot be put away");
  const want: Record<string, RegExp[]> = {
    en: [/Waiting for your review/, /Check the result and choose whether to go on/, /Continue/, /Stop/],
    "zh-Hans": [/等待确认/, /请确认结果，再选择是否继续/, /继续/, /停止/],
    "zh-Hant": [/等待確認/, /請確認結果，再選擇是否繼續/, /繼續/, /停止/],
  };
  for (const [locale, patterns] of Object.entries(want)) {
    view.setLocale(locale);
    const localized = view.bar(waiting());
    for (const pattern of patterns) assert.match(text(localized), pattern, locale);
    assert.doesNotMatch(localized, /\b(?:review|runSteps|runPlan)\.[a-zA-Z.]+/, `${locale}: no missing key`);
  }
  reset(view);
});

test("while a question is open or an answer is on its way, both answers are off; an ended run offers none", async () => {
  const view = await load();
  view.setLocale("ko");
  view.setForm({ responding: ["run_1:stp_gate"] });
  const busy = buttonsOf(view.bar(waiting())).filter((tag) => /hold-row__action/.test(tag));
  assert.equal(busy.length, 2);
  assert.ok(busy.every((tag) => /disabled/.test(tag)), "continue and stop are both off");
  reset(view);
  const ended = view.bar(run([step("gate", "review.gate", "succeeded", [attempt("succeeded")]), step("image", "image.generate", "succeeded", [attempt("succeeded")])], "succeeded"));
  assert.doesNotMatch(ended, /review-row/, "once answered only the state is left");
  assert.match(text(ended), /검수 완료/);
  reset(view);
});

test("a wait cut off by the app's restart says so, offers nothing to press and does not call it a failure of the user's", async () => {
  const view = await load();
  view.setLocale("ko");
  const html = view.bar(restarted());
  assert.match(html, /data-state="restarted"/);
  assert.match(text(html), /앱 재시작으로 검수가 취소되었습니다 · 다시 계획이 필요합니다/);
  assert.equal(buttonsOf(html).filter((tag) => /hold-row__action/.test(tag)).length, 0);
  assert.match(html, /<li class="run-steps__step" data-step="review" data-state="canceled">/);
  view.setLocale("en");
  assert.match(text(view.bar(restarted())), /The review was canceled when the app restarted · plan the run again/);
  reset(view);
});

test("a run the user stopped reads as stopped, not as a failed step", async () => {
  const view = await load();
  view.setLocale("ko");
  const stopped = run([step("gate", "review.gate", "failed", [attempt("failed", { reasonCode: "USER_REJECTED" })]), step("image", "image.generate", "skipped", [], { reasonCode: "UPSTREAM_FAILED" })], "failed");
  const html = view.bar(stopped);
  assert.match(html, /data-step="review" data-state="canceled"/);
  assert.doesNotMatch(html, /data-step="review" data-state="failed"/);
  reset(view);
});

test("the sheet, the rail and the home card list a waiting run with the same two answers; the create screen's notice leaves it to the bar", async () => {
  const view = await load();
  view.setLocale("ko");
  view.setForm({ run: null, reviews: [subject], responding: [] });
  view.setApp({ holdCenterOpen: true });
  const sheet = view.sheet();
  assert.match(sheet, /hold-center__source">만들기</);
  assert.match(text(sheet), /확인 대기/);
  assert.deepEqual(buttonsOf(sheet).filter((tag) => /hold-row__action/.test(tag)).map((tag) => text(tag)), ["계속", "멈춤"]);
  view.setApp({ holdCenterOpen: false });
  assert.match(view.rail(), /aria-label="확인 필요 · 작업 1개"/, "the rail counts it");
  const homeCard = view.homeCard();
  assert.match(text(homeCard), /a harbour at dusk/);
  assert.deepEqual(buttonsOf(homeCard).filter((tag) => /hold-row__action/.test(tag)).map((tag) => text(tag)), ["계속", "멈춤"]);
  reset(view);
});

test("the create screen's notice leaves a waiting run to the bar only while the bar shows that run; otherwise it keeps its continue and stop", async () => {
  const view = await load();
  view.setLocale("ko");
  const answers = (html: string) => buttonsOf(html).filter((tag) => /hold-row__action/.test(tag)).map((tag) => text(tag));
  const other = { ...run([gate("awaiting_user"), imagePlanned()]), runId: "run_2", requestId: "req_2" };
  view.setForm({ run: waiting(), reviews: [subject], responding: [] });
  assert.equal(view.noticeWithBar(), "", "the bar above the result shows this run and answers for it");
  view.setForm({ run: null, reviews: [subject], responding: [] });
  assert.deepEqual(answers(view.noticeWithBar()), ["계속", "멈춤"], "the bar shows nothing: the notice is the only place on the create screen");
  view.setForm({ run: other, reviews: [subject], responding: [] });
  assert.deepEqual(answers(view.noticeWithBar()), ["계속", "멈춤"], "the bar shows another run: the waiting one is still answered here");
  assert.deepEqual(answers(view.notice()), ["계속", "멈춤"], "a screen without the bar lists every waiting run");
  reset(view);
});

test("the continue question lists what is left and what it may use, and its confirm button is live", async () => {
  const view = await load();
  view.setLocale("ko");
  const html = view.dialog(view.continueModel(waiting()));
  assert.match(html, /role="dialog"/);
  assert.match(text(html), /검수 후 이어서 실행/);
  assert.match(text(html), /승인하면 남은 단계가 실행됩니다/);
  assert.match(text(html), /5 크레딧/);
  assert.match(text(html), /정책에 걸리는 요청은 크레딧이 불필요하게 소모될 수 있습니다/, "the one policy line goes with any credits step");
  assert.doesNotMatch(html, /실행 상한/, "the run's ceiling was set when it began");
  const list = buttonsOf(html);
  assert.deepEqual(list.map((tag) => text(tag)), ["취소", "계속"]);
  assert.match(list[0]!, /data-modal-initial-focus/, "a habitual Enter answers nothing");
  assert.doesNotMatch(list[1]!, /aria-disabled="true"/);
});

test("with a balance that does not cover what is left, there is no continue and the shortfall is said; with enough it shows what is left after", async () => {
  const view = await load();
  view.setLocale("ko");
  const credits = (available: number) => ({ available, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: null } });
  const short = view.dialog(view.continueModel(waiting(), { signedIn: true, balance: credits(3) }));
  assert.match(text(short), /크레딧이 부족합니다 · 필요 5 \/ 잔액 3/);
  assert.equal(buttonsOf(short).find((tag) => text(tag) === "계속"), undefined, "a plan that cannot go ahead has no continue button");
  assert.match(short, /role="alert"/);
  const enough = view.dialog(view.continueModel(waiting(), { signedIn: true, balance: credits(9) }));
  assert.match(text(enough), /잔액 9 → 4/);
  assert.doesNotMatch(buttonsOf(enough).find((tag) => text(tag) === "계속")!, /aria-disabled="true"/);
  const none = view.dialog(view.continueModel(waiting()));
  assert.doesNotMatch(text(none), /잔액|크레딧이 부족/, "without a balance source nothing is judged and no zero is shown");
  view.setLocale("en");
  const english = view.dialog(view.continueModel(waiting(), { signedIn: true, balance: credits(3) }));
  assert.match(text(english), /Continue after review/);
  assert.match(text(english), /Approving runs the remaining steps/);
});

test("the stop question is one sentence, has no cost block and sends nothing by itself", async () => {
  const view = await load();
  view.setLocale("ko");
  const html = view.dialog(view.rejectModel());
  assert.match(text(html), /여기서 멈춥니다/);
  assert.match(text(html), /이 단계를 읽는 단계는 건너뜁니다/);
  assert.doesNotMatch(html, /run-plan__totals|크레딧/);
  const list = buttonsOf(html);
  assert.deepEqual(list.map((tag) => text(tag)), ["취소", "멈춤"]);
  assert.match(list[0]!, /data-modal-initial-focus/);
});

test("a step the capability list does not know and the server could not price is read as credits, so continue stays off", async () => {
  const view = await load();
  const unknownLane = { billingOf: () => null };
  const unpriced = (over: Record<string, unknown>) => run([gate("awaiting_user"), { ...imagePlanned(), ...over }]);
  const blank = view.continueModel(unpriced({ estimate: { unit: null, amount: null, source: "unavailable:no-price-source-for-lane" } }), unknownLane) as { plan: { blocked: string | null; rows: { lane: { billing: string } }[] } };
  assert.equal(blank.plan.rows[0]!.lane.billing, "credits");
  assert.equal(blank.plan.blocked, "credits-unpriced");
  view.setLocale("ko");
  const html = view.dialog(blank);
  assert.equal(buttonsOf(html).find((tag) => text(tag) === "계속"), undefined, "no continue while the plan cannot be priced");
  const priced = view.continueModel(unpriced({ estimate: { unit: "images", amount: 1, source: "subscription-image-count" } }), unknownLane) as typeof blank;
  assert.equal(priced.plan.rows[0]!.lane.billing, "subscription", "a priced image on the user's own account stays one");
  assert.equal(priced.plan.blocked, null);
  const missing = view.continueModel(unpriced({ estimate: null }), unknownLane) as typeof blank;
  assert.equal(missing.plan.blocked, "credits-unpriced", "no estimate at all is not read as free");
});
