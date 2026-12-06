import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Plugin } from "esbuild";
import type { CreditPlanAnswer, PlanView } from "../shared/cloud/plans.ts";
import { accountStatusOf, shellNoticeOf, type AccountStatus } from "../ui/src/lib/accountStatus.ts";
import { uiCreditText, type UiCreditKey } from "../ui/src/i18n/uiCredit.ts";
import { planDialogModel } from "../ui/src/lib/runPlanDialogModel.ts";
import { allI18nUserText, I18N_LOCALES, isProseText, moduleText } from "./_i18nUserText.ts";
import { credits, creditsFalExact, creditsFalUpperBound, creditsProvisional, labelOf, planOf, step, subscriptionOnly, withReuse } from "./fixtures/run-plan-dialog-plans.ts";
import { loadUiModule } from "./_renderUi.ts";
import { buttonsOf, dialogRenderer, type ButtonView } from "./_runPlanRender.ts";

/**
 * No dark patterns on the credit surfaces (flow brief 4.4, I6; plan v2 C7). What the rules ask of the screens, held as checks that read what a person
 * reads: the dialog starts on cancel, which is as big as the confirm and a secondary beside it; the confirm names the amount; a low-balance notice can
 * be closed and stays closed for its grant period; "not enough" is said only where a run was tried (the dialog, and that run's failure toast), never by
 * the shell, the home screen or a banner; no pressure or scarcity words in anything about credits; and next to every way of buying, how to cancel and what
 * becomes of the credits left.
 */

const root = new URL("../", import.meta.url).pathname;
const ctx = { labelOf, signedIn: true, balance: { available: 500, nextExpiry: null, plan: { active: true, everGranted: true, nextGrantAt: null } } } as const;
const LOCALES = I18N_LOCALES;

/** The two answers of a plan dialog: the button with the first focus, and the primary button that confirms (none while the plan is blocked). */
function answersOf(html: string): { cancel: ButtonView | undefined; confirm: ButtonView | undefined; focus: ButtonView[] } {
  const all = buttonsOf(html).filter((button) => !/aria-expanded/.test(button.tag));
  return {
    cancel: all.find((button) => /data-modal-initial-focus/.test(button.tag)),
    confirm: all.find((button) => /data-variant="primary"/.test(button.tag) && !/data-credit-exit|data-cloud-login|data-account-copy|data-credit-reread/.test(button.tag)),
    focus: all.filter((button) => /data-modal-initial-focus/.test(button.tag)),
  };
}

const CREDIT_PLANS = [["one firm price", creditsFalExact(8)], ["a development price", credits(12)], ["a start", creditsProvisional(10)]] as const;

test("the first focus is cancel, in every language, for every plan that can cost credits; the confirm never takes it", async () => {
  const render = await dialogRenderer();
  for (const locale of LOCALES) {
    for (const [name, plan] of CREDIT_PLANS) {
      const html = render(locale, planDialogModel(plan, ctx));
      const { cancel, confirm, focus } = answersOf(html);
      assert.equal(focus.length, 1, `${locale}/${name}: exactly one button takes the first focus`);
      assert.ok(cancel && buttonsOf(html).filter((button) => !/aria-expanded/.test(button.tag))[0]?.tag === cancel.tag, `${locale}/${name}: and it is the first button`);
      assert.ok(confirm, `${locale}/${name}`);
      assert.doesNotMatch(confirm!.tag, /data-modal-initial-focus/, `${locale}/${name}: a habitual Enter never spends`);
    }
  }
  const source = readFileSync(join(root, "ui/src/components/run-plan/DialogActions.tsx"), "utf8");
  assert.equal((source.match(/data-modal-initial-focus=\{/g) ?? []).length, 1, "the answer pair gives the first focus to one button, and it is cancel");
  assert.match(source, /<Button variant="secondary" size="lg" data-modal-initial-focus=\{cancelTakesFocus \? true : undefined\} onClick=\{onCancel\}>/);
});

test("cancel is a secondary button of the same size as the confirm: neither is the small print of the other", async () => {
  const render = await dialogRenderer();
  for (const [name, plan] of CREDIT_PLANS) {
    const { cancel, confirm } = answersOf(render("en", planDialogModel(plan, ctx)));
    assert.match(cancel!.tag, /data-variant="secondary"/, name);
    assert.match(confirm!.tag, /data-variant="primary"/, name);
    const size = (button: ButtonView) => /data-size="(\w+)"/.exec(button.tag)?.[1];
    assert.equal(size(cancel!), size(confirm!), `${name}: the same size`);
  }
  const css = readFileSync(join(root, "ui/src/styles/run-plan-dialog.css"), "utf8");
  assert.match(css, /\.run-plan__actions > button \{[^}]*min-width: 112px/, "and the same width floor");
  assert.doesNotMatch(css, /\.run-plan__actions[^{]*\{[^}]*font-size:\s*(?:var\(--fs-(?:caption|small)\)|1[0-2]px)/, "cancel is not set in smaller type");
});

test("the confirm names the amount: its words have a place for it in every language, and every plan that spends shows it on the button", async () => {
  for (const key of ["compactConfirm", "compactConfirmUpTo", "provisionalConfirm", "resumeConfirm", "resumeConfirmFrom"] as const satisfies readonly UiCreditKey[]) {
    for (const locale of LOCALES) assert.match(uiCreditText(locale, key, {}), /\{n\}/, `${key}/${locale}: the amount has a place in the template`);
  }
  const render = await dialogRenderer();
  for (const locale of LOCALES) {
    for (const [name, plan] of CREDIT_PLANS) {
      const model = planDialogModel(plan, ctx);
      const { confirm } = answersOf(render(locale, model));
      assert.ok(confirm!.text.includes(String(model.totals.credits)), `${locale}/${name}: the button says ${model.totals.credits}`);
    }
    // A plan that spends nothing says what it runs, not an amount it does not spend.
    assert.doesNotMatch(answersOf(render(locale, planDialogModel(subscriptionOnly(), ctx))).confirm!.text, /크레딧|credit|点数|點數/i, `${locale}: no credits on a plan that uses none`);
  }
});

test("a ceiling quote says up to on the title, the button and the balance; an exact one keeps the plain words", async () => {
  const render = await dialogRenderer();
  const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  const keys = [["compactTitle", "compactTitleUpTo"], ["compactConfirm", "compactConfirmUpTo"], ["compactBalance", "compactBalanceUpTo"]] as const;
  for (const locale of LOCALES) {
    for (const [plan, bound] of [[creditsFalUpperBound(8), true], [creditsFalExact(8), false]] as const) {
      const model = planDialogModel(plan, ctx);
      const vars = { n: model.totals.credits, have: model.balance?.have ?? 0, after: model.balance?.after ?? 0 };
      const text = words(render(locale, model));
      for (const [plain, upTo] of keys) {
        assert.ok(text.includes(uiCreditText(locale, bound ? upTo : plain, vars)), `${locale}/${bound ? "bound" : "exact"}: ${bound ? upTo : plain} is on the dialog`);
        if (!bound) assert.ok(!text.includes(uiCreditText(locale, upTo, vars)), `${locale}/exact: ${upTo} is not`);
      }
    }
  }
});

test("a ceiling quote in the full drawing says up to on the amount and the balance", async () => {
  const render = await dialogRenderer();
  const model = planDialogModel(planOf([...withReuse().steps.slice(0, 1), ...creditsFalUpperBound(8).steps]), ctx);
  assert.equal(model.presentation, "full");
  assert.equal(model.totals.creditsUpperBound, true);
  const vars = { n: model.totals.credits, have: model.balance?.have ?? 0, after: model.balance?.after ?? 0 };
  for (const locale of LOCALES) {
    const text = render(locale, model).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    assert.ok(text.includes(uiCreditText(locale, "fullAmountUpTo", vars)), `${locale}: fullAmountUpTo`);
    assert.ok(text.includes(uiCreditText(locale, "compactBalanceUpTo", vars)), `${locale}: compactBalanceUpTo`);
  }
});

test("a start is never called a most or a settled amount, in any text a person reads on the confirm", async () => {
  const render = await dialogRenderer();
  const banned: Record<string, RegExp> = { ko: /최대|확정|서버 견적/, en: /\bmost\b|up to|confirmed|server quote|final/i, "zh-Hans": /最多|已确认|服务器报价/, "zh-Hant": /最多|已確認|伺服器報價/ };
  for (const locale of LOCALES) {
    const html = render(locale, planDialogModel(creditsProvisional(10), ctx));
    assert.doesNotMatch(html.replace(/<[^>]*>/g, " "), banned[locale]!, locale);
  }
  for (const key of ["provisionalFrom", "provisionalMore", "provisionalBalance", "provisionalAck", "provisionalReason", "provisionalConfirm", "resumeConfirmFrom"] as const) {
    for (const locale of LOCALES) assert.doesNotMatch(uiCreditText(locale, key, { n: 1, have: 1 }), banned[locale]!, `${key}/${locale}`);
  }
});

function statusOf(answer: CreditPlanAnswer): AccountStatus {
  return accountStatusOf({ oauth: null, grok: null, keyStatus: undefined, credit: answer, firstRun: "connected" });
}
const planView = (available: number, granted: number): PlanView => ({ enrollment: null, plans: [], addons: [], balance: { available, held: 0, spent: granted - available, expired: 0, granted, nextExpiry: null },
  nextExpiring: null, everGranted: true, paymentPageUrl: "https://pay.example.test/" });
const betaAnswer = (available: number, granted: number): CreditPlanAnswer => ({ state: "ready-beta", balance: planView(available, granted).balance, view: planView(available, granted), hasGrants: true,
  paymentsOpen: false, nextExpiring: null, accountId: "acct-1", creditAccess: true });

test("a low-balance notice can be closed, and a closed one stays closed for its whole grant period and comes back only for a new one", () => {
  const status = statusOf(betaAnswer(3, 100));
  const shown = shellNoticeOf(status, { lowBalancePeriod: null });
  assert.equal(shown?.kind, "lowBalance");
  const period = shown && shown.kind === "lowBalance" ? shown.grantPeriodId : "";
  assert.equal(shellNoticeOf(status, { lowBalancePeriod: period }), null, "closed: it does not come back in the same period, however often the balance is read");
  assert.equal(shellNoticeOf(statusOf(betaAnswer(2, 100)), { lowBalancePeriod: period }), null, "nor when the balance falls further");
  assert.equal(shellNoticeOf(statusOf(betaAnswer(3, 200)), { lowBalancePeriod: period })?.kind, "lowBalance", "a new grant is a new period");
  // The closing is a button on the notice and goes to the one key the shell remembers it under.
  const shell = ["ui/src/components/shell/ShellNotice.tsx", "ui/src/components/ShellNotice.tsx"].find((path) => existsSync(join(root, path)));
  if (shell) {
    const source = readFileSync(join(root, shell), "utf8");
    assert.match(source, /onDismiss/, "the notice can be closed");
    assert.match(source, /LOW_BALANCE_NOTICE_DISMISSED_STORAGE_KEY|shellNoticeOf/, "and a closed one is remembered for its period");
  }
});

test("the shell may name a low balance, a payment that failed or a missing connection, and never 'not enough': that is said where a run was tried", () => {
  for (const answer of [betaAnswer(0, 100), betaAnswer(3, 100), betaAnswer(50, 100), { state: "signedOut" } as CreditPlanAnswer, { state: "unavailable" } as CreditPlanAnswer]) {
    const notice = shellNoticeOf(statusOf(answer), { lowBalancePeriod: null });
    assert.ok(notice === null || ["lowBalance", "pastDue", "connectNeeded"].includes(notice.kind), `notice kinds are closed: ${notice?.kind}`);
  }
  // Static: the words and the exits of "not enough" live in the plan dialog's block and in the failure toast of the run that was tried, and nowhere else.
  const SHORTAGE = /credits\.insufficient|credits\.noPlan|credits\.overRunCap|toast\.creditInsufficient|CREDIT_INSUFFICIENT_BALANCE|insufficientCredits|"shortfall"|\.shortfall\b/;
  // The dialog's block and its model; the toast mapping of the failure of a run that was tried (errorCodes, the node run's error text, and the development
  // fixture screen's own error line for the run it just tried); the dialog's own state.
  const allowed = new Set(["ui/src/components/run-plan/CreditsBlocked.tsx", "ui/src/lib/runPlanDialogModel.ts", "ui/src/lib/errorCodes.ts", "ui/src/lib/nodeErrorInfo.ts",
    "ui/src/components/credit-fixture/CreditFixtureGenerateButton.tsx", "ui/src/components/run-plan/PlanContent.tsx", "ui/src/components/run-plan/usePlanState.ts",
    // Which error toast is the answer to a refused run (and so carries "add credits"): it only reads the toast of the run that was tried.
    "ui/src/lib/accountErrors.ts"]);
  const scan = (dir: string): string[] => readdirSync(join(root, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(join(root, path)).isDirectory()) return name === "generated" || name === "i18n" ? [] : scan(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
  const leaks = scan("ui/src").filter((path) => !allowed.has(path) && SHORTAGE.test(readFileSync(join(root, path), "utf8")));
  assert.deepEqual(leaks.filter((path) => !/^ui\/src\/(store|hooks)\//.test(path)), [], "no shell, home, banner or screen says 'not enough' on its own");
  // The allowance for lib/accountErrors.ts is for one comparison (which toast is the refused run's answer), not for the file: outside comments no other line may name the shortage.
  const naming = readFileSync(join(root, "ui/src/lib/accountErrors.ts"), "utf8").split("\n").filter((line) => SHORTAGE.test(line) && !/^\s*(?:\/\*|\*|\/\/)/.test(line)).map((line) => line.trim());
  assert.deepEqual(naming, ['return message === t("toast.creditInsufficient");']);
});

/** Words of pressure and scarcity, the same ones the terminology gate refuses (tests/terminology-gate-contract.test.ts), plus a countdown or a few-left claim. */
const PRESSURE: ReadonlyArray<readonly [string, RegExp]> = [
  ["지금만", /지금만/], ["한정", /한정/], ["마감 임박", /마감 임박/], ["限时", /(?<!上)限[时時]|限量/],
  ["limited time", /limited[- ]time|act now|last chance|ends soon|today only|hurry/i],
  ["few left", /only\s+\d+\s+left|\d+\s*(?:개|장|명)\s*남았|남은\s*\d+\s*(?:개|명)|仅剩|僅剩|残り/i],
  ["countdown", /\d+\s*(?:분|시간|초)\s*(?:후|뒤)?\s*(?:마감|종료)|expires? in \d+ ?(?:min|hour)/i],
];
const creditKey = /credit|runPlan|cost|hold|plan|beta|spend|quota/i;

test("no pressure or scarcity words in anything a person reads about credits, in the dictionaries and in the credit surfaces' own tables", () => {
  const texts = [
    ...allI18nUserText().filter((entry) => creditKey.test(entry.key) || /크레딧|\bcredits?\b|点数|點數/i.test(entry.text)),
    ...moduleText("ui/src/i18n/uiCredit.ts"),
  ];
  assert.ok(texts.some((entry) => entry.file === "ui/src/i18n/uiCredit.ts"), "the credit surfaces' own table is read");
  assert.ok(texts.length > 100, "the dictionaries are read, not skipped");
  const hits = texts.flatMap((entry) => PRESSURE.filter(([, pattern]) => pattern.test(entry.text)).map(([name]) => `${entry.file}:${entry.key} (${name}) ${entry.text}`));
  assert.deepEqual(hits, []);
  // The prose of the credit surfaces' screens (JSX text and string literals), held to the same words.
  const files = ["ui/src/components/run-plan", "ui/src/components/settings", "ui/src/components/form"].flatMap((dir) => readdirSync(join(root, dir)).filter((name) => /\.tsx$/.test(name)).map((name) => `${dir}/${name}`));
  const prose = files.flatMap((file) => [...readFileSync(join(root, file), "utf8").matchAll(/["'`]([^"'`\n]{6,})["'`]/g)].map((match) => [file, match[1]!] as const).filter(([, text]) => isProseText(text)));
  const sourceHits = prose.flatMap(([file, text]) => PRESSURE.filter(([, pattern]) => pattern.test(text)).map(([name]) => `${file} (${name}) ${text}`));
  assert.deepEqual(sourceHits, []);
});

const PLAN_PLUGIN: Plugin = { name: "plan-stand-in", setup(b) {
  b.onResolve({ filter: /hooks\/useCreditPlan$/ }, () => ({ path: "plan-hook", namespace: "plan-stand-in" }));
  b.onResolve({ filter: /hooks\/useLaneCatalog$/ }, () => ({ path: "lane-hook", namespace: "plan-stand-in" }));
  b.onResolve({ filter: /lib\/creditPlan$/ }, () => ({ path: "plan-api", namespace: "plan-stand-in" }));
  b.onLoad({ filter: /^plan-hook$/, namespace: "plan-stand-in" }, () => ({ loader: "js", contents: "export const useCreditPlan = () => globalThis.__plan; export const readCreditContext = async () => ({}); export const refreshCreditPlan = async () => {}; export const cloudLogin = async () => {}; export const cloudLogout = async () => {};" }));
  b.onLoad({ filter: /^lane-hook$/, namespace: "plan-stand-in" }, () => ({ loader: "js", contents: "export const useLaneCatalog = () => ({ catalog: { fal: { creditHints: { a: { amount: 6, basis: 'firm' } } } } });" }));
  b.onLoad({ filter: /^plan-api$/, namespace: "plan-stand-in" }, () => ({ loader: "js", contents: "export const openPlanPage = async () => ({ kind: 'opened' }); const two = (n) => String(n).padStart(2, '0'); export const localDateOf = (at) => { const d = new Date(at); return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()); }; export const localMomentOf = (at) => localDateOf(at) + ' 00:00';" }));
} };
interface Block { setLocale(locale: string): void; block(answer: unknown): string }

test("next to every way of buying or changing a plan, the settings say how to cancel and what becomes of the credits left, always on the page", async () => {
  const screen = await loadUiModule<Block>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { useAppStore } from "./ui/src/store/useAppStore";
    import { CreditPlanBody } from "./ui/src/components/settings/CreditPlanBody.tsx";
    export const setLocale = (locale) => { Object.assign(useAppStore.getState(), { locale }); };
    export const block = (answer) => { globalThis.__plan = answer; return renderToStaticMarkup(createElement(CreditPlanBody)); };`, [PLAN_PLUGIN]);
  const END = Date.UTC(2026, 10, 14, 3);
  const plans = [{ planId: "plan-s", priceKrw: 10_000, grantCredits: 100 }, { planId: "plan-l", priceKrw: 30_000, grantCredits: 400 }];
  const view = (status: string | null): PlanView => ({ ...planView(70, 100), plans, addons: [{ addonId: "pack", priceKrw: 5000, credits: 40 }],
    enrollment: status === null ? null : { planId: "plan-s", status: status as never, cycleIndex: 0, periodStart: END - 31 * 86_400_000, periodEnd: END, pendingPlanId: null, nextChargeAt: END, cardLabel: "FAKE 4242", failureCode: null } });
  for (const locale of LOCALES) {
    screen.setLocale(locale);
    for (const status of [null, "pending", "active", "past_due", "canceled", "expired"]) {
      const answer: CreditPlanAnswer = { state: "ready", view: view(status), paymentsOpen: true, hasGrants: true, accountId: "acct", creditAccess: true };
      const html = screen.block(answer);
      const buy = buttonsOf(html).filter((button) => !/data-account-copy|data-cloud-logout|data-credit-reread/.test(button.tag));
      assert.ok(buy.length > 0, `${locale}/${status}: there is a way to act on the plan`);
      const note = /<p class="credit-plan__cancel-note" data-cancel-note="true">([^<]*)<\/p>/.exec(html)?.[1];
      assert.ok(note, `${locale}/${status}: the cancel and expiry note is on the page`);
      assert.equal(note, uiCreditText(locale, "cancelAndExpiry"));
      assert.ok(html.indexOf("data-cancel-note") > html.indexOf(buy[0]!.tag), `${locale}/${status}: and it sits after the buttons of the card it belongs to`);
    }
  }
});

test("the sample count of a plan comes from the server's price hint and says 'up to' for a start (no promise a long prompt breaks)", () => {
  const source = readFileSync(join(root, "ui/src/components/settings/CreditPlanBody.tsx"), "utf8");
  assert.match(source, /sampleImagesOf\(option\.grantCredits, hints\)/);
  assert.match(source, /sample\.basis === "firm" \? "planSample" : "planSampleFrom"/);
  for (const locale of LOCALES) {
    assert.match(uiCreditText(locale, "planSample", { n: 5 }), /5/);
    assert.match(uiCreditText(locale, "planSampleFrom", { n: 5 }), /5/);
  }
  void planOf; void step;
});

test("the failure toast of a refused run carries 'add credits', and that button only brings the settings credits block forward: no payment page, no run", () => {
  const source = readFileSync(join(root, "ui/src/components/Toast.tsx"), "utf8");
  const line = source.split("\n").find((one) => one.includes("credits.addCredits"));
  assert.ok(line, "the toast host offers the button");
  assert.match(line!, /openAccountSettings\("plan"\)/, "it goes to the credits block of the settings");
  assert.doesNotMatch(line!, /window\.open|paymentPageUrl|checkout|generate|submit|startRun/i, "and does nothing else");
  assert.match(line!, /sticky: true/, "the answer to a refused run stays until it is read");
  // Which toast counts is decided by its two known sentences, not by a pattern: nothing else grows the button.
  const mapping = readFileSync(join(root, "ui/src/lib/accountErrors.ts"), "utf8");
  assert.match(mapping, /return message === t\("toast\.creditInsufficient"\);/);
});
