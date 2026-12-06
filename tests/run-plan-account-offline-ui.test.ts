import assert from "node:assert/strict";
import { test } from "node:test";
import { planDialogModel, planOutcome } from "../ui/src/lib/runPlanDialogModel.ts";
import { credits, labelOf, subscriptionOnly } from "./fixtures/run-plan-dialog-plans.ts";
import { loadUiModule } from "./_renderUi.ts";
import { buttonsOf } from "./_runPlanRender.ts";
import { offlineRunAccounts } from "../ui/src/lib/api-runs.ts";

const ctx = { labelOf, signedIn: true };
type Accounts = NonNullable<ReturnType<typeof subscriptionOnly>["accounts"]>;
const withAccounts = (accounts: Accounts) => ({ ...subscriptionOnly(), accounts });

test("a submit-time refusal rebuilds a blocked plan using only the refused accounts", () => {
  const error = Object.assign(new Error("login required"), { code: "ACCOUNT_OFFLINE", details: {
    accounts: [{ account: "grok", ready: false }, { account: "chatgpt", ready: true }, { account: "other", ready: false }],
  } });
  const accounts = offlineRunAccounts(error);
  assert.deepEqual(accounts, [{ account: "grok", ready: false, reason: "login_required" }]);
  assert.equal(planDialogModel(withAccounts(accounts), ctx).blocked, "accountOffline");
  assert.deepEqual(offlineRunAccounts(new Error("other failure")), []);
  assert.deepEqual(offlineRunAccounts(Object.assign(new Error("invalid"), { code: "ACCOUNT_OFFLINE", details: { accounts: null } })), []);
});

test("ready:false blocks the plan and names the accounts; the run is not confirmable", () => {
  const model = planDialogModel(withAccounts([{ account: "chatgpt", ready: false, reason: "login_required" }, { account: "grok", ready: true }]), ctx);
  assert.equal(model.blocked, "accountOffline");
  assert.deepEqual(model.offlineAccounts, ["chatgpt"]);
  assert.equal(planOutcome(model, false), null);
  assert.equal(model.dontAskKey, null);
  assert.deepEqual(planDialogModel(withAccounts([{ account: "grok", ready: false }, { account: "chatgpt", ready: false }]), ctx).offlineAccounts, ["grok", "chatgpt"]);
});

test("unknown readiness, ready accounts and an absent list do not block", () => {
  for (const accounts of [[{ account: "chatgpt", ready: true, reason: "unknown" }], [{ account: "grok", ready: true }], [], undefined] as const) {
    const plan = accounts ? withAccounts(accounts as Accounts) : subscriptionOnly();
    const model = planDialogModel(plan, ctx);
    assert.equal(model.blocked, null);
    assert.deepEqual(model.offlineAccounts, []);
    assert.notEqual(planOutcome(model, false), null);
  }
});

test("an offline account is reported ahead of credit checks", () => {
  const model = planDialogModel({ ...credits(12), accounts: [{ account: "grok", ready: false }] }, { ...ctx, signedIn: false });
  assert.equal(model.blocked, "accountOffline");
  assert.equal(model.shortfall, null);
});

interface Screen { setLocale(l: string): void; dialog(model: unknown): { html: string; opened: string[] } }
async function loadScreen(): Promise<Screen> {
  return loadUiModule<Screen>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { PlanContent } from "./ui/src/components/run-plan/PlanContent.tsx";
    export const setLocale = (locale) => { Object.assign(useAppStore.getState(), { locale }); };
    export const dialog = (model) => ({ html: renderToStaticMarkup(createElement(PlanContent, { model, onSettle() {} })), opened: [] });`);
}

test("the dialog shows a re-login line per offline account, the connections button, and no run button", async () => {
  const screen = await loadScreen(); screen.setLocale("ko");
  const { html } = screen.dialog(planDialogModel(withAccounts([{ account: "chatgpt", ready: false }, { account: "grok", ready: false }]), ctx));
  assert.match(html, /data-account-offline="chatgpt,grok"/);
  assert.match(html, /ChatGPT 계정이 연결되어 있지 않아[^<]*다시 로그인/);
  assert.match(html, /Grok 계정이 연결되어 있지 않아[^<]*다시 로그인/);
  assert.ok(buttonsOf(html).some((button) => button.text === "연결 설정 열기"));
  assert.equal(buttonsOf(html).some((button) => /^실행/.test(button.text)), false, "a plan that cannot go ahead has no run button");
  for (const locale of ["en", "zh-Hans", "zh-Hant"]) {
    screen.setLocale(locale);
    const other = screen.dialog(planDialogModel(withAccounts([{ account: "grok", ready: false }]), ctx)).html;
    assert.match(other, /data-account-offline="grok"/);
    assert.doesNotMatch(other, /[가-힣]/, locale);
  }
  screen.setLocale("ko");
  assert.doesNotMatch(screen.dialog(planDialogModel(subscriptionOnly(), ctx)).html, /data-account-offline/);
});
