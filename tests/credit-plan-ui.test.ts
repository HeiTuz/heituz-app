import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import type { CreditPlanAnswer, PlanView } from "../shared/cloud/plans.ts";
import { creditContextOf, creditRunStateOf, homeCreditsOf, parseRunCap, planBalanceOf, planScreenOf, planSpendsCredits, runCapOf, upgradeOf } from "../ui/src/lib/creditPlanModel.ts";
import { planDialogModel, planOutcome, withCreditContext, type PlanBalance } from "../ui/src/lib/runPlanDialogModel.ts";
import { credits, labelOf, subscriptionOnly } from "./fixtures/run-plan-dialog-plans.ts";
import { loadUiModule } from "./_renderUi.ts";
import { buttonsOf } from "./_runPlanRender.ts";

/** A button of the markup by its visible text (the primitive wraps the label in spans), and by an attribute of its tag when one is given. */
const buttonWith = (html: string, text: string | RegExp, tag?: RegExp) =>
  buttonsOf(html).find((button) => (typeof text === "string" ? button.text === text : text.test(button.text)) && (!tag || tag.test(button.tag)));
const hasButton = (html: string, text: string | RegExp, tag?: RegExp): boolean => buttonWith(html, text, tag) !== undefined;

/**
 * The credit plan screens of P6b over fake cloud answers: the model's decisions as data, the settings block and the plan
 * dialog's ways out rendered to markup. No request is made; the answer is whatever the test hands in.
 */

const PLANS = [{ planId: "plan-s", priceKrw: 10_000, grantCredits: 100 }, { planId: "plan-l", priceKrw: 30_000, grantCredits: 400 }];
const ADDONS = [{ addonId: "pack", priceKrw: 5_000, credits: 40 }];
const END = Date.UTC(2026, 10, 14, 3);
const emptyBalance = { available: 0, held: 0, spent: 0, expired: 0, granted: 0, nextExpiry: null };

function view(over: Partial<PlanView> = {}): PlanView {
  return { enrollment: null, plans: PLANS, addons: ADDONS, balance: emptyBalance, nextExpiring: null, everGranted: false,
    paymentPageUrl: "https://pay.example.test/account/plan", ...over };
}
function enrolled(status: NonNullable<PlanView["enrollment"]>["status"], over: Partial<NonNullable<PlanView["enrollment"]>> = {}): PlanView["enrollment"] {
  return { planId: "plan-s", status, cycleIndex: 0, periodStart: END - 31 * 86_400_000, periodEnd: END, pendingPlanId: null,
    nextChargeAt: status === "active" ? END : null, cardLabel: "FAKE •••• 4242", failureCode: null, ...over };
}
const ready = (v: PlanView): Extract<CreditPlanAnswer, { state: "ready" }> => ({ state: "ready", view: v });
const betaBalance = (available: number) => ({ ...emptyBalance, available, granted: 100, nextExpiry: END });
const beta = (available: number): CreditPlanAnswer => ({ state: "ready-beta", balance: betaBalance(available), hasGrants: true, paymentsOpen: false, nextExpiring: null, accountId: "acct-1",
  view: view({ plans: [], addons: [], balance: betaBalance(available) }) });
const active = (over: Partial<PlanView> = {}) => ready(view({ enrollment: enrolled("active"), everGranted: true, balance: { ...emptyBalance, available: 70, granted: 100 }, ...over }));

test("the screen model: each phase offers exactly the buttons that make sense", () => {
  assert.deepEqual(planScreenOf(null), { kind: "loading" });
  assert.deepEqual(planScreenOf({ state: "unavailable" }), { kind: "unavailable" });
  assert.deepEqual(planScreenOf({ state: "signedOut" }), { kind: "signedOut" });
  assert.deepEqual(planScreenOf({ state: "error", code: "X" }), { kind: "error", code: "X" });
  const actionsOf = (v: PlanView) => { const s = planScreenOf(ready(v)); assert.equal(s.kind, "ready"); return s.kind === "ready" ? { phase: s.phase, ...s.actions } : null; };
  const off = { subscribe: false, reopenCheckout: false, replaceCard: false, change: false, addCredits: false, cancel: false, resume: false };
  assert.deepEqual(actionsOf(view()), { phase: "none", ...off, subscribe: true });
  assert.deepEqual(actionsOf(view({ enrollment: enrolled("pending", { cycleIndex: -1, periodEnd: null, periodStart: null }) })), { phase: "pending", ...off, reopenCheckout: true });
  assert.deepEqual(actionsOf(view({ enrollment: enrolled("active") })), { phase: "active", ...off, change: true, addCredits: true, cancel: true });
  assert.deepEqual(actionsOf(view({ enrollment: enrolled("past_due", { nextChargeAt: END }) })), { phase: "pastDue", ...off, replaceCard: true, cancel: true });
  assert.deepEqual(actionsOf(view({ enrollment: enrolled("canceled") })), { phase: "canceled", ...off, addCredits: true, resume: true });
  assert.deepEqual(actionsOf(view({ enrollment: enrolled("expired") })), { phase: "expired", ...off, subscribe: true });
  assert.equal(actionsOf(view({ enrollment: enrolled("active"), addons: [] }))?.addCredits, false, "no add-on in the catalog, no button");
});

test("upgrade target, balance for the dialog, home credits and the booked downgrade", () => {
  const v = view({ enrollment: enrolled("active", { pendingPlanId: "plan-s", planId: "plan-l" }), everGranted: true });
  assert.equal(upgradeOf(v), null, "the top plan has nothing above it");
  assert.equal(upgradeOf(view({ enrollment: enrolled("active") }))?.planId, "plan-l");
  const screen = planScreenOf(ready(v));
  assert.equal(screen.kind === "ready" && screen.pendingPlan?.planId, "plan-s");
  const balance = planBalanceOf(view({ enrollment: enrolled("active"), everGranted: true, balance: { ...emptyBalance, available: 7 }, nextExpiring: { at: END, amount: 7 } }));
  assert.deepEqual(balance, { available: 7, nextExpiry: { at: END, amount: 7 }, hasGrants: false, plan: { active: true, everGranted: true, nextGrantAt: END }, exits: { addCredits: true, upgradePlanId: "plan-l" } });
  assert.deepEqual(planBalanceOf(view()).plan, null, "no plan record and nothing ever granted");
  assert.deepEqual(planBalanceOf(view({ enrollment: enrolled("expired"), everGranted: true })).exits, { addCredits: false, upgradePlanId: null });
  assert.deepEqual(homeCreditsOf(active()), { available: 70, activePlan: true });
  assert.equal(homeCreditsOf({ state: "unavailable" }), null);
  assert.deepEqual(homeCreditsOf(ready(view({ enrollment: enrolled("canceled") }))), { available: 0, activePlan: false });
});

test("the per-run credit ceiling: what the user set, else 10% of the monthly grant, and nothing without a plan", () => {
  assert.deepEqual(runCapOf(null, active()), { cap: 10, source: "default", defaultCap: 10, defaultBasis: "plan" });
  assert.deepEqual(runCapOf(25, active()), { cap: 25, source: "user", defaultCap: 10, defaultBasis: "plan" });
  assert.deepEqual(runCapOf(null, ready(view({ enrollment: enrolled("active", { planId: "plan-l" }) }))), { cap: 40, source: "default", defaultCap: 40, defaultBasis: "plan" });
  assert.deepEqual(runCapOf(null, ready(view())), { cap: null, source: "none", defaultCap: null, defaultBasis: null });
  assert.deepEqual(runCapOf(null, ready(view({ enrollment: enrolled("expired") }))), { cap: null, source: "none", defaultCap: null, defaultBasis: null });
  assert.deepEqual(runCapOf(null, { state: "unavailable" }), { cap: null, source: "none", defaultCap: null, defaultBasis: null });
  assert.deepEqual(runCapOf(7, ready(view())), { cap: 7, source: "user", defaultCap: null, defaultBasis: null }, "a number the user set stands without a plan");
  for (const [input, expected] of [["12", 12], [" 3 ", 3], ["0", null], ["", null], ["1.5", null], ["-2", null], ["9999999999", null], ["1e3", null]] as const) assert.equal(parseRunCap(input), expected, input);
});

test("the dialog's context: no cloud says nothing, a failed read is unknown, signed out blocks, ready carries balance and ceiling", () => {
  assert.deepEqual(creditContextOf({ state: "unavailable" }, 5), {});
  assert.equal(creditContextOf(null, null).balance?.unknown, true);
  assert.equal(creditContextOf({ state: "error", code: "X" }, null).balance?.unknown, true);
  assert.deepEqual(creditContextOf({ state: "signedOut" }, null), { signedIn: false });
  // A plan read the cloud session did not name an account for is a signed-out read, as `creditRunStateOf` says: no confirmation on it.
  assert.deepEqual(creditContextOf(active(), null), { signedIn: false });
  assert.deepEqual(creditContextOf(beta(5), null).signedIn, true);
  assert.equal(creditRunStateOf(active()), "signedOut");
  const context = creditContextOf({ ...active(), accountId: "acct-1" }, null);
  assert.equal(context.signedIn, true); assert.equal(context.runCap, 10); assert.equal(context.balance?.available, 70);
  assert.equal(planSpendsCredits(credits(12)), true); assert.equal(planSpendsCredits(subscriptionOnly()), false);
});

const balanceOf = (available: number, over: Partial<PlanBalance> = {}): PlanBalance => ({ available, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: END }, ...over });
const ctx = { labelOf, signedIn: true };

test("the run plan dialog stops a run over the per-run credit ceiling, and counts credits only", () => {
  const over = planDialogModel(credits(12), { ...ctx, balance: balanceOf(500), runCap: 10 });
  assert.equal(over.blocked, "overRunCap"); assert.deepEqual(over.overRunCap, { cap: 10, need: 12 });
  assert.equal(planDialogModel(credits(12), { ...ctx, balance: balanceOf(500), runCap: 12 }).blocked, null, "equal to the ceiling is allowed");
  assert.equal(planDialogModel(credits(12), { ...ctx, balance: balanceOf(500), runCap: null }).blocked, null);
  assert.equal(planDialogModel(credits(12), { ...ctx, balance: balanceOf(500) }).blocked, null, "no ceiling known, none applied");
  assert.equal(planDialogModel(subscriptionOnly(), { ...ctx, runCap: 1 }).blocked, null, "an image on the user's own account is not counted");
  const short = planDialogModel(credits(12), { ...ctx, balance: balanceOf(5), runCap: 10 });
  assert.equal(short.blocked, "insufficientCredits", "not enough credits is the more basic reason"); assert.equal(short.overRunCap, null);
});

const PLAN_PLUGIN: Plugin = { name: "plan-stand-in", setup(b) {
  b.onResolve({ filter: /hooks\/useCreditPlan$/ }, () => ({ path: "plan-hook", namespace: "plan-stand-in" }));
  b.onResolve({ filter: /lib\/creditPlan$/ }, () => ({ path: "plan-api", namespace: "plan-stand-in" }));
  b.onLoad({ filter: /^plan-hook$/, namespace: "plan-stand-in" }, () => ({ loader: "js", contents: "export const useCreditPlan = () => globalThis.__plan; export const readCreditContext = async () => ({}); export const refreshCreditPlan = async () => {}; export const cloudLogin = async () => {}; export const cloudLogout = async () => {};" }));
  b.onLoad({ filter: /^plan-api$/, namespace: "plan-stand-in" }, () => ({ loader: "js", contents: "export const openPlanPage = async () => ({ kind: 'opened' }); export const readCreditPlan = async () => globalThis.__plan; const two = (n) => String(n).padStart(2, '0'); export const localDateOf = (at) => { const d = new Date(at); return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()); }; export const localMomentOf = (at) => { const d = new Date(at); return localDateOf(at) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()); };" }));
} };
interface Screens {
  setLocale(locale: string): void;
  block(answer: unknown): string;
  dialog(model: unknown): string;
}
async function loadScreens(): Promise<Screens> {
  return loadUiModule<Screens>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { CreditPlanBody } from "./ui/src/components/settings/CreditPlanBody.tsx";
    import { PlanContent } from "./ui/src/components/run-plan/PlanContent.tsx";
    export const setLocale = (locale) => { Object.assign(useAppStore.getState(), { locale }); };
    export const block = (answer) => { globalThis.__plan = answer; return renderToStaticMarkup(createElement(CreditPlanBody)); };
    export const dialog = (model) => renderToStaticMarkup(createElement(PlanContent, { model, onSettle() {} }));`, [PLAN_PLUGIN]);
}

test("settings: a user without a plan sees the catalog with a sign-up button per plan; every button opens the payment page", async () => {
  const screens = await loadScreens(); screens.setLocale("ko");
  const html = screens.block(ready(view()));
  assert.match(html, /가입한 플랜 없음/);
  assert.equal(html.match(/data-plan-phase="none"/g)?.length, 1);
  assert.equal(buttonsOf(html).filter((button) => /aria-label="플랜 플랜 가입"/.test(button.tag) && button.text === "가입").length, 2);
  assert.match(html, /플랜 · 월 100 크레딧 · ₩10,000/);
  assert.doesNotMatch(html.replace(/<[^>]*>/g, " "), /plan-[sl]/, "the internal plan id is never shown");
  assert.match(html, /상한을 직접 정할 수 있어요/, "no plan yet, so no default ceiling to show");
  assert.doesNotMatch(html, /충전|무료|구독/);
  assert.match(html, /data-cancel-note/, "cancel and expiry are said next to the sign-up buttons, always");
  assert.match(html, /해지는 언제든 할 수 있어요\. 남은 크레딧은 표시된 만료일까지 쓸 수 있어요/);
});

test("settings: an active plan shows its facts, the booked change, the balance, and the buttons for change, adding credits and canceling", async () => {
  const screens = await loadScreens(); screens.setLocale("ko");
  const html = screens.block(active({ enrollment: enrolled("active", { pendingPlanId: "plan-s", planId: "plan-l" }), nextExpiring: { at: END, amount: 70 } }));
  assert.match(html, /data-plan-phase="active"/); assert.match(html, />이용 중</);
  assert.match(html, /플랜 · 월 400 크레딧 · ₩30,000/); assert.doesNotMatch(html.replace(/<[^>]*>/g, " "), /plan-[sl]/, "the internal plan id is never shown"); assert.match(html, /다음 결제 2026-11-14/); assert.match(html, /결제 카드 FAKE •••• 4242/);
  assert.match(html, /다음 주기부터 플랜 플랜으로 바뀌어요/); assert.match(html, /크레딧 70/); assert.match(html, /만료 예정 70 크레딧 · 2026-11-14/);
  for (const label of ["플랜 변경", "크레딧 추가", "해지"]) assert.ok(hasButton(html, label), label);
  assert.match(html, /data-cancel-note/, "cancel and expiry are said next to the buttons that change the plan");
  assert.doesNotMatch(html, />가입</, "no sign-up list while on a plan");
  assert.match(html, /value="40"/, "the per-run ceiling shows 10% of the 400-credit plan");
  assert.match(html, /기본값: 월 지급량의 10% · 40 크레딧/);
  assert.match(html, /내 계정으로 만드는 이미지는 세지 않아요/);
  assert.doesNotMatch(html, /충전|무료|구독/);
});

test("settings: past due, pending, canceled and ended plans say what happens next and offer the right way on", async () => {
  const screens = await loadScreens(); screens.setLocale("ko");
  const pastDue = screens.block(ready(view({ enrollment: enrolled("past_due", { nextChargeAt: END + 86_400_000 }), everGranted: true })));
  assert.match(pastDue, /결제하지 못했어요\. 2026-11-15에 다시 시도해요\. 이미 받은 크레딧은 만료 전까지 쓸 수 있어요/);
  assert.ok(hasButton(pastDue, "결제 카드 바꾸기")); assert.equal(hasButton(pastDue, "크레딧 추가"), false, "no card to charge an add-on to");
  const pending = screens.block(ready(view({ enrollment: enrolled("pending", { cycleIndex: -1, periodEnd: null, periodStart: null, nextChargeAt: null, cardLabel: null }) })));
  assert.match(pending, /카드 등록을 기다리고 있어요/); assert.ok(hasButton(pending, "결제 페이지 다시 열기"));
  const canceled = screens.block(ready(view({ enrollment: enrolled("canceled"), everGranted: true, balance: { ...emptyBalance, available: 30 } })));
  assert.match(canceled, /2026-11-14까지 쓸 수 있어요\. 그 뒤 남은 플랜 크레딧은 사라져요/); assert.ok(hasButton(canceled, "크레딧 추가")); assert.equal(hasButton(canceled, "해지"), false);
  assert.ok(hasButton(canceled, "해지 취소"));
  assert.equal(hasButton(screens.block(active()), "해지 취소"), false, "only a booked cancellation can be taken back");
  const ended = screens.block(ready(view({ enrollment: enrolled("expired"), everGranted: true })));
  assert.match(ended, /플랜이 끝났어요/); assert.equal(buttonsOf(ended).filter((button) => button.text === "가입").length, 2);
});

test("settings: a plan shows its display name in the language of the screen, and falls back to a generic plan name, never the plan id", async () => {
  const screens = await loadScreens();
  const named = { ...PLANS[0]!, names: { ko: "이름-가", en: "Name-A" } };
  const answer = ready(view({ plans: [named, PLANS[1]!], enrollment: enrolled("active", { pendingPlanId: "plan-s" }) }));
  screens.setLocale("ko");
  const ko = screens.block(answer);
  assert.match(ko, /이름-가 · 월 100 크레딧/); assert.match(ko, /다음 주기부터 이름-가 플랜으로 바뀌어요/); assert.doesNotMatch(ko, /plan-s ·/);
  screens.setLocale("en"); assert.match(screens.block(answer), /Name-A · 100 credits|Name-A/);
  screens.setLocale("zh-Hans");
  const zh = screens.block(answer);
  assert.match(zh, /方案 · 每月 100/, "no Chinese name: the generic plan name shows"); assert.doesNotMatch(zh, /plan-s/, "and never the plan id");
  screens.setLocale("ko");
  const list = screens.block(ready(view({ plans: [named, PLANS[1]!] })));
  assert.match(list, /aria-label="이름-가 플랜 가입"/); assert.match(list, /aria-label="플랜 플랜 가입"/);
});

test("settings: signed out offers the sign-in, a failed read offers another read; the other three languages carry every line", async () => {
  const screens = await loadScreens(); screens.setLocale("ko");
  assert.ok(hasButton(screens.block({ state: "signedOut" }), "HeiTuz 로그인", /data-cloud-login-start/));
  assert.match(screens.block({ state: "error", code: "X" }), /role="alert"/);
  assert.match(screens.block({ state: "error", code: "X" }), /data-credit-reread/);
  assert.match(screens.block(null), /data-plan-phase="loading"/);
  assert.doesNotMatch(screens.block(null), /data-credit-reread|role="alert"/);
  assert.equal(buttonsOf(screens.block({ state: "unavailable" })).length, 0);
  assert.match(screens.block({ state: "unavailable" }), /크레딧 플랜 · 준비 중/);
  for (const locale of ["en", "zh-Hans", "zh-Hant"]) {
    screens.setLocale(locale);
    for (const answer of [ready(view()), active({ nextExpiring: { at: END, amount: 7 } }), ready(view({ enrollment: enrolled("past_due", { nextChargeAt: END }) })),
      ready(view({ enrollment: enrolled("canceled") })), { state: "signedOut" }, { state: "error", code: "X" }, null, beta(0), beta(1), beta(50)]) {
      const html = screens.block(answer);
      assert.doesNotMatch(html, /credits\.[a-zA-Z.]+/, `${locale}: no key shows through`);
      assert.doesNotMatch(html, /[가-힣]/, `${locale}: no Korean left`);
    }
  }
});

test("the dialog's not-enough notice offers adding credits and moving up a plan before the settings, only where they exist", async () => {
  const screens = await loadScreens(); screens.setLocale("ko");
  const shortage = (exits?: PlanBalance["exits"]) => planDialogModel(credits(12), { ...ctx, balance: balanceOf(7, exits ? { exits } : {}) });
  const both = screens.dialog(shortage({ addCredits: true, upgradePlanId: "plan-l" }));
  assert.match(both, /크레딧이 부족합니다 · 필요 12 \/ 잔액 7/);
  assert.ok(hasButton(both, "크레딧 추가", /data-credit-exit="addon"/)); assert.ok(hasButton(both, "플랜 상향", /data-credit-exit="upgrade"/)); assert.ok(hasButton(both, "크레딧 플랜 보기"));
  const addOnly = screens.dialog(shortage({ addCredits: true, upgradePlanId: null }));
  assert.match(addOnly, /data-credit-exit="addon"/); assert.doesNotMatch(addOnly, /data-credit-exit="upgrade"/);
  const none = screens.dialog(shortage());
  assert.doesNotMatch(none, /data-credit-exit/); assert.ok(hasButton(none, "크레딧 플랜 보기"));
  assert.doesNotMatch(both, /충전/);
});

test("the dialog says why a run over the ceiling stopped and sends the user to the setting", async () => {
  const screens = await loadScreens(); screens.setLocale("ko");
  const html = screens.dialog(planDialogModel(credits(12), { ...ctx, balance: balanceOf(500), runCap: 10 }));
  assert.match(html, /이번 실행은 12 크레딧이라 1회 실행 상한 10 크레딧을 넘어요/);
  assert.ok(hasButton(html, "상한 설정 열기"));
  assert.ok(hasButton(html, "이번 실행 상한을 12 크레딧으로 올리기", /data-credit-exit="raise-cap"/), "the limit can be raised to what this run needs, from the dialog");
  assert.equal(hasButton(html, /크레딧으로 만들기|^실행/), false, "no confirm while the run is over the limit");
});

test("a credit step can run only with a ready session and credit answer", () => {
  assert.equal(creditRunStateOf(beta(5)), "ready");
  assert.equal(creditRunStateOf({ ...active(), accountId: "acct-1" }), "ready");
  assert.equal(creditRunStateOf(active()), "signedOut", "no account named: the session is not ready");
  assert.equal(creditRunStateOf({ state: "signedOut" }), "signedOut");
  assert.equal(creditRunStateOf({ state: "error", code: "X" }), "failed");
  assert.equal(creditRunStateOf(null), "loading");
  assert.equal(creditRunStateOf({ state: "unavailable" }), "unavailable");
});

test("the beta screen: balance, expiry and the operator's line, no plan, price or checkout, and a truthful exit when low", async () => {
  const screens = await loadScreens(); screens.setLocale("ko");
  const paymentsClosed: CreditPlanAnswer = { ...ready(view({ balance: betaBalance(50) })), paymentsOpen: false, accountId: "acct-1" };
  const screen = planScreenOf(paymentsClosed);
  assert.ok(screen.kind === "ready" && screen.beta); assert.equal(screen.actions.subscribe, false);
  assert.doesNotMatch(screens.block(paymentsClosed), /₩|>가입</);
  const html = screens.block(beta(50));
  assert.match(html, /data-plan-phase="beta"/); assert.match(html, /크레딧 50/); assert.match(html, /만료 예정 2026-11-14/);
  assert.match(html, /베타 크레딧은 운영자가 지급합니다/); assert.match(html, /acct-1/); assert.match(html, /data-account-copy/); assert.match(html, /data-cloud-logout/);
  assert.match(html, /지급받은 크레딧의 10% · 10 크레딧/);
  assert.doesNotMatch(html, /₩|가입|환불|data-credit-exit/);
  assert.match(screens.block(beta(3)), /data-credit-exit="low"/);
  assert.match(screens.block(beta(0)), /data-credit-exit="zero"/);
  assert.equal(runCapOf(null, beta(0)).cap, 10);
  assert.deepEqual(homeCreditsOf(beta(3)), { available: 3, activePlan: false });
});

test("no locale points at a refund policy, and each keeps the non-transferable sentence", async () => {
  const screens = await loadScreens();
  const lines = { ko: /넘길 수 없습니다/, en: /cannot be transferred/, "zh-Hans": /不可转让/, "zh-Hant": /不可轉讓/ };
  for (const [locale, line] of Object.entries(lines)) {
    screens.setLocale(locale);
    const html = screens.block(beta(50));
    assert.match(html, line, locale); assert.doesNotMatch(html, /환불|[Rr]efund|退款/, locale);
  }
});

test("a beta user with nothing left is told who grants credits, never 'no plan', and gets no payment exit", async () => {
  const screens = await loadScreens(); screens.setLocale("ko");
  const context = creditContextOf(beta(0), null);
  const model = planDialogModel(credits(12), { ...ctx, ...context });
  assert.equal(model.blocked, "insufficientCredits");
  const html = screens.dialog(model);
  assert.match(html, /베타 크레딧은 운영자가 지급합니다/); assert.doesNotMatch(html, /크레딧 플랜이 없습니다|크레딧 추가|플랜 상향/);
  const usedUp = planBalanceOf(view({ balance: { ...emptyBalance, granted: 40, spent: 40 } }));
  assert.equal(planDialogModel(credits(12), { ...ctx, signedIn: true, balance: usedUp }).blocked, "insufficientCredits", "granted before: used up, not 'no plan'");
});

test("an unknown credit state blocks the credit step with another read; the same plan runs once a read answers", async () => {
  const screens = await loadScreens(); screens.setLocale("ko");
  const unknown = planDialogModel(credits(12), { ...ctx, ...creditContextOf({ state: "error", code: "X" }, null) });
  assert.equal(unknown.blocked, "creditsUnknown"); assert.equal(planOutcome(unknown, false), null);
  assert.match(screens.dialog(unknown), /data-credit-reread/);
  const after = withCreditContext(unknown, creditContextOf(beta(50), null));
  assert.equal(after.blocked, "overRunCap", "the verdict is redone: 12 is over the default ceiling of 10");
  const covered = withCreditContext(unknown, { signedIn: true, balance: creditContextOf(beta(50), null).balance });
  assert.equal(covered.blocked, null); assert.deepEqual(covered.balance, { have: 50, after: 38 });
  assert.equal(withCreditContext(unknown, creditContextOf({ state: "error", code: "X" }, null)).blocked, "creditsUnknown");
  const subscription = planDialogModel(subscriptionOnly(), { ...ctx, ...creditContextOf({ state: "error", code: "X" }, null) });
  assert.equal(subscription.blocked, null, "a run on the user's own account never looks at credits");
});

test("the sign-in dialog offers the HeiTuz sign-in", async () => {
  const screens = await loadScreens(); screens.setLocale("ko");
  const model = planDialogModel(credits(12), { ...ctx, signedIn: false });
  assert.equal(model.blocked, "signInRequired");
  assert.ok(hasButton(screens.dialog(model), "HeiTuz 로그인", /data-cloud-login-start/));
});

const withConsent = (answer: CreditPlanAnswer, consentCurrent: boolean) => ({ ...answer, consentCurrent }) as CreditPlanAnswer;

test("a missing agreement to the current terms is told before the run, with only the way to the consent sheet", async () => {
  const missing = creditContextOf(withConsent(beta(50), false), null);
  assert.equal(missing.balance?.consentMissing, true);
  assert.deepEqual(creditContextOf(withConsent(beta(50), true), null), creditContextOf(beta(50), null), "true and absent behave alike");
  const model = planDialogModel(credits(8), { ...ctx, ...missing });
  assert.equal(model.blocked, "consentRequired");
  assert.deepEqual([model.balance, model.shortfall, model.overRunCap], [null, null, null]);
  assert.equal(planOutcome(model, false), null);
  assert.equal(planDialogModel(credits(8), { ...ctx, ...creditContextOf(withConsent(beta(0), false), null) }).blocked, "consentRequired", "it wins over an empty balance");
  assert.equal(planDialogModel(credits(8), { ...ctx, ...creditContextOf({ ...withConsent(beta(50), false), creditAccess: false } as CreditPlanAnswer, null) }).blocked, "creditBetaRequired");
  assert.equal(planDialogModel(subscriptionOnly(), { ...ctx, ...missing }).blocked, null, "the user's own account never looks at credits");
  assert.equal(withCreditContext(model, creditContextOf(withConsent(beta(50), true), null)).blocked, null, "after agreeing the same plan runs");

  const screens = await loadScreens();
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    screens.setLocale(locale);
    const dict = JSON.parse(readFileSync(new URL(`../ui/src/i18n/${locale}.json`, import.meta.url), "utf8")).credits.consent;
    const html = screens.dialog(model);
    assert.match(html, /data-credit-block="consentRequired"/, locale);
    for (const key of ["renewTitle", "renewBody"]) assert.ok(html.includes(dict[key]), `${locale}/${key}`);
    assert.ok(hasButton(html, dict.renewOpen, /data-credit-exit="consent"/), locale);
    assert.doesNotMatch(html, /data-credit-exit="(addon|upgrade|raise-cap)"/, locale);
  }

  const source = readFileSync(new URL("../ui/src/components/run-plan/CreditsBlocked.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("onClick={() => { onSettle(false); openCloudConsent(); }}"));
  assert.equal(source.split("openCloudConsent(").length - 1, 1, "opened by the button only");
  assert.doesNotMatch(source, /\bcloudConsent\b/, "nothing is agreed to on the person's behalf");
});
