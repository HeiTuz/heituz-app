import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ACCOUNT_ERROR_SPECS, creditToastCanAdd, isCreditAddToast } from "../ui/src/lib/accountErrors.ts";
import { errorCodes } from "../ui/src/lib/errorCodes.ts";
import { translate } from "../ui/src/i18n/translate.ts";

/**
 * The credit chances at a failure (flow brief 4.3-2 and 4.3-3), and what keeps them from being pressure. The account-limit card keeps its own button
 * ("view accounts") and may add one quiet second button, the credit model that can go on; it is offered only where `limitAlternativeOf` finds one
 * (tests/completion-toast.test.ts), once for the event, and pressing it never sends anything. A run refused for credits (402) carries
 * "add credits" while payments are open and "view my credits" before (the beta has nothing to add); a spend limit (the price moved after the
 * confirmation) carries neither: more credits do not change it. The browser behaviour is ui/e2e/ui-feedback.spec.ts; what is checked here is the table and what the host's source may not do.
 */

const host = readFileSync("ui/src/components/Toast.tsx", "utf8");
const LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"] as const;

test("only the account-limit card carries a second action, and its main button is still the account", () => {
  const withSecond = Object.entries(ACCOUNT_ERROR_SPECS).filter(([, spec]) => spec.secondaryCta !== undefined).map(([code]) => code);
  assert.deepEqual(withSecond, ["ACCOUNT_LIMIT_REACHED"]);
  assert.equal(ACCOUNT_ERROR_SPECS.ACCOUNT_LIMIT_REACHED.secondaryCta, "creditAlternative");
  assert.equal(ACCOUNT_ERROR_SPECS.ACCOUNT_LIMIT_REACHED.cta, "reauth", "the main button does not change");
  assert.equal(errorCodes.ACCOUNT_LIMIT_REACHED.cta, "reauth", "the registry the host reads agrees");
});

test("the credit refusal (402) is the one toast with a credits button; a spend limit is told by its own key and has none, in every language", () => {
  assert.equal(errorCodes.CREDIT_INSUFFICIENT_BALANCE.toastKey, "toast.creditInsufficient");
  assert.equal(errorCodes.SPEND_CAP_EXCEEDED.toastKey, "toast.spendCapExceeded");
  for (const locale of LOCALES) {
    const t = (key: string) => translate(locale, key);
    assert.equal(isCreditAddToast(t("toast.creditInsufficient"), t), true, `${locale}: 402`);
    // A price that moved after the confirmation is not helped by more credits: its toast tells the user to run again, with no credit button.
    assert.equal(isCreditAddToast(t("toast.spendCapExceeded"), t), false, `${locale}: spend limit`);
    for (const key of ["toast.generateFailed", "toast.planChanged", "toast.creditEstimateUnavailable", "toast.spendEstimateUnavailable", "toast.jobTrackingTimeout"]) {
      assert.equal(isCreditAddToast(t(key), t), false, `${locale}: ${key} is not a credit refusal`);
    }
  }
});

test("the credit toast's button says 'add credits' only where credits can be added: payments open and the plan ready", () => {
  assert.equal(creditToastCanAdd({ state: "ready", paymentsOpen: true }), true);
  assert.equal(creditToastCanAdd({ state: "ready" }), true, "payments are open unless the answer says otherwise");
  assert.equal(creditToastCanAdd({ state: "ready", paymentsOpen: false }), false, "the beta");
  for (const state of ["ready-beta", "beta-required", "signedOut", "unavailable"]) assert.equal(creditToastCanAdd({ state }), false, state);
  assert.equal(creditToastCanAdd(null), false);
});

test("the host offers the credit model once per card, only through limitAlternativeOf, and the button changes the model and the focus and sends nothing", () => {
  assert.equal(host.match(/alternativeNow\(/g)?.length, 2, "the function and its one call, made when the card's toast is first made");
  assert.match(host, /spec\?\.secondaryCta === "creditAlternative" \? alternativeNow\(refs\.credits\) : null/, "no second button unless the card's spec asks for it");
  assert.match(host, /if \(!alternative\) return \{ \.\.\.common, cta \}/, "no credit model, no second button");
  const take = host.slice(host.indexOf("function takeAlternative"), host.indexOf("/**", host.indexOf("function takeAlternative")));
  assert.match(take, /state\.setProvider\(/);
  assert.match(take, /state\.setImageModel\(/);
  assert.match(take, /focusGenerateButton\(\)/);
  for (const sending of ["generate(", "runGenerate", "runCreate", "submit", "fetch(", "postRun", "startConfirmedPlan", "planTemplateRun", "askPlanConfirm", ".click()"]) {
    assert.equal(host.includes(sending), false, `the host never starts or presses anything: ${sending}`);
  }
});

test("the credit button of a refused run opens the credits block, and no shortfall is made up anywhere but from the refusal's own toast", () => {
  assert.match(host, /isCreditAddToast\(row\.message, t\)/);
  assert.match(host, /openAccountSettings\("plan"\)/);
  assert.match(host, /sticky: true, cta: \{ label: t\(latest\.current\.canAddCredits \? "credits\.addCredits" : "credits\.viewCredits"\)/, "the toast stays until the user has seen it, and promises only what the credits block can do");
  // The shell, the home screen and the connection band do not read the toast logs: a shortfall is not repeated there.
  for (const file of ["ui/src/components/ConnectionStatusBanner.tsx", "ui/src/components/UpdateNoticeHost.tsx"]) {
    assert.equal(/isCreditAddToast|credits\.addCredits|creditInsufficient/.test(readFileSync(file, "utf8")), false, file);
  }
});
