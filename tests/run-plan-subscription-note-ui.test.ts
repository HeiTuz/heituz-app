/**
 * Plan dialog Totals: when the run is blocked because an account is offline
 * ("accountOffline"), the subscription note ("크레딧은 차감되지 않습니다") must be
 * hidden — the dialog is refusing to run, so promising "no credits used" is noise.
 * For any other blocked value (and none) the note stays visible.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { planDialogModel } from "../ui/src/lib/runPlanDialogModel.ts";
import { labelOf, subscriptionOnly } from "./fixtures/run-plan-dialog-plans.ts";
import { loadUiModule } from "./_renderUi.ts";

const ctx = { labelOf, signedIn: true };
type Accounts = NonNullable<ReturnType<typeof subscriptionOnly>["accounts"]>;

interface Screen { setLocale(l: string): void; dialog(model: unknown): { html: string } }
async function loadScreen(): Promise<Screen> {
  return loadUiModule<Screen>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { PlanContent } from "./ui/src/components/run-plan/PlanContent.tsx";
    export const setLocale = (locale) => { Object.assign(useAppStore.getState(), { locale }); };
    export const dialog = (model) => ({ html: renderToStaticMarkup(createElement(PlanContent, { model, onSettle() {} })) });`);
}

test("accountOffline hides the subscription note; other block reasons keep it", async () => {
  const screen = await loadScreen();
  screen.setLocale("ko");

  const offline = planDialogModel(
    { ...subscriptionOnly(), accounts: [{ account: "chatgpt", ready: false, reason: "login_required" }] as Accounts },
    ctx,
  );
  assert.equal(offline.blocked, "accountOffline");
  const offlineHtml = screen.dialog(offline).html;
  assert.match(offlineHtml, /내 계정 · 1장/);
  assert.doesNotMatch(offlineHtml, /크레딧은 차감되지 않습니다/);

  // A not-blocked plan keeps the note.
  const free = screen.dialog(planDialogModel(subscriptionOnly(), ctx)).html;
  assert.match(free, /크레딧은 차감되지 않습니다/);

  // A different block reason keeps the note too (only accountOffline hides it).
  const held = { ...subscriptionOnly(), steps: subscriptionOnly().steps.map((s) => ({ ...s, disposition: "held" as const })) };
  const heldModel = planDialogModel(held as never, ctx);
  if (heldModel.blocked === "held") {
    assert.match(screen.dialog(heldModel).html, /크레딧은 차감되지 않습니다/);
  }
});
