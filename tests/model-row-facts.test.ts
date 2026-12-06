import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { CreditPlanAnswer, PlanView } from "../shared/cloud/plans.ts";
import { creditRowOf, accountStatusOf, type CreditHint, type LaneEntry } from "../ui/src/lib/accountStatus.ts";
import { creditSurfaceStateOf, type CreditSurfaceState } from "../ui/src/lib/creditPlanModel.ts";
import { modelRowFactsOf } from "../ui/src/lib/modelRowFacts.ts";
import { uiCreditFactText, type CreditFactKey } from "../ui/src/i18n/uiCreditState.ts";
import { SUPPORTED_LOCALES } from "../ui/src/i18n/locale.ts";

/**
 * The facts of one row of the model list (ui/src/lib/modelRowFacts.ts): chip, whether it can be chosen, the words of the price line,
 * the value line, the server's price and the folded limit. The state of a credit row is `creditRowOf`'s and is not decided again;
 * the two sections of the list have the same slots.
 */

const emptyBalance = { available: 0, held: 0, spent: 0, expired: 0, granted: 0, nextExpiry: null };
const view = (available = 70): PlanView => ({ enrollment: null, plans: [], addons: [], balance: { ...emptyBalance, available, granted: 100 }, nextExpiring: null, everGranted: true });
const ready = (over: Partial<Extract<CreditPlanAnswer, { state: "ready" }>> = {}): CreditPlanAnswer => ({ state: "ready", accountId: "acct", view: view(), ...over });
const beta = (over: Partial<Extract<CreditPlanAnswer, { state: "ready-beta" }>> = {}): CreditPlanAnswer =>
  ({ state: "ready-beta", balance: view().balance, hasGrants: true, paymentsOpen: false, nextExpiring: null, accountId: "acct", view: view(), ...over });
const ANSWERS: Record<CreditSurfaceState, CreditPlanAnswer | null> = {
  loading: null, signedOut: { state: "signedOut" }, betaRequired: ready({ creditAccess: false }), readyBeta: beta(), ready: ready(),
  error: { state: "error", code: "CREDIT_PLAN_READ_FAILED" }, unavailable: { state: "unavailable" },
};
const STATES = Object.keys(ANSWERS) as CreditSurfaceState[];
const statusOf = (state: CreditSurfaceState) => accountStatusOf({ oauth: { status: "ready" }, grok: null, keyStatus: null, credit: ANSWERS[state], firstRun: "unknown" });
const creditLane = (over: Partial<LaneEntry> = {}): LaneEntry => ({ id: "fal-a", billing: "credits", purpose: "image", status: "ready", ...over });
const accountLane = creditLane({ id: "oauth", billing: "subscription" });
const firm = (amount: number): CreditHint => ({ amount, basis: "firm" });
const provisional = (amount: number): CreditHint => ({ amount, basis: "provisional" });

test("a row's chip, label and whether it can be chosen are creditRowOf's, in all seven states, both builds, with and without a price", () => {
  for (const state of STATES) {
    assert.equal(creditSurfaceStateOf(ANSWERS[state]), state);
    const s = statusOf(state);
    for (const lane of [creditLane(), creditLane({ status: "key-missing" }), accountLane, { ...accountLane, billing: "dev" as const }]) {
      for (const hint of [null, firm(6), provisional(6)]) for (const devUi of [false, true]) {
        const row = creditRowOf(s, lane, hint, devUi), facts = modelRowFactsOf(s, lane, hint, devUi);
        assert.deepEqual([facts.chip, facts.selectable, facts.labelKey, facts.vars], [row.chip, row.selectable, row.labelKey, row.vars], `${state} ${lane.billing} devUi=${devUi}`);
      }
    }
  }
});

test("only a credit row that cannot be asked at all is off, and 'coming soon' is that row's label alone", () => {
  for (const state of STATES) {
    const facts = modelRowFactsOf(statusOf(state), creditLane(), firm(6), false);
    assert.equal(facts.selectable, state !== "unavailable", state);
    assert.equal(facts.labelKey === "credit.row.unavailable", state === "unavailable", state);
  }
  // A development build with no cloud and a ready lane is not closed; a lane that is not ready stays closed.
  assert.equal(modelRowFactsOf(statusOf("unavailable"), creditLane(), firm(6), true).selectable, true);
  assert.equal(modelRowFactsOf(statusOf("unavailable"), creditLane({ status: "key-missing" }), firm(6), true).selectable, false);
});

test("a price is stated only by a row that shows one: firm says each, a start says from, and a closed or unanswered row states none", () => {
  for (const state of ["ready", "readyBeta"] as const) {
    const s = statusOf(state);
    const exact = modelRowFactsOf(s, creditLane(), firm(6), false);
    assert.deepEqual(exact.hint, firm(6), state);
    assert.equal(exact.labelKey, state === "ready" ? "credit.row.ready" : "credit.row.readyBeta");
    assert.equal(exact.limitKey, "limitCredits");
    const from = modelRowFactsOf(s, creditLane(), provisional(6), false);
    assert.deepEqual(from.hint, provisional(6));
    assert.equal(from.labelKey, state === "ready" ? "credit.row.readyFrom" : "credit.row.readyBetaFrom");
    assert.equal(from.limitKey, "limitFrom", "a start can come to more: the folded limit says it depends on the prompt's length");
    for (const bad of [null, firm(0), firm(-1), firm(Number.NaN), provisional(0), provisional(Number.POSITIVE_INFINITY)]) {
      const none = modelRowFactsOf(s, creditLane(), bad, false);
      assert.equal(none.hint, null, JSON.stringify(bad));
      assert.equal(none.labelKey, state === "ready" ? "credit.row.readyNoPrice" : "credit.row.readyBetaNoPrice");
      assert.equal(none.limitKey, "limitCredits");
    }
  }
  for (const state of ["loading", "signedOut", "betaRequired", "error", "unavailable"] as const) {
    const facts = modelRowFactsOf(statusOf(state), creditLane(), firm(6), false);
    assert.equal(facts.hint, null, `${state}: a price the row does not show is not stated`);
    assert.equal(facts.limitKey, "limitCredits");
  }
});

test("the two sections have the same slots: an account row and a credit row both carry a chip, a price line, a value line and a limit", () => {
  for (const state of STATES) {
    const s = statusOf(state);
    const account = modelRowFactsOf(s, accountLane, null, false), credits = modelRowFactsOf(s, creditLane(), firm(6), false);
    assert.deepEqual(Object.keys(account).sort(), Object.keys(credits).sort().filter((key) => key !== "vars" || "vars" in account), state);
    for (const facts of [account, credits]) {
      assert.ok(facts.labelKey, `${state}: a price line`);
      assert.ok(facts.valueKey, `${state}: a value line`);
      assert.ok(facts.limitKey, `${state}: a limit`);
    }
    assert.deepEqual([account.chip, account.selectable, account.labelKey, account.valueKey, account.hint, account.limitKey],
      ["account", true, "credit.cost.account", "valueAccount", null, "limitAccount"], `${state}: an account row is the same in every credit state`);
  }
});

test("a development lane says the cost is not known, and has no value line or limit to claim", () => {
  for (const state of STATES) {
    const facts = modelRowFactsOf(statusOf(state), { ...accountLane, billing: "dev" }, null, false);
    assert.deepEqual(facts, { chip: "unknown", selectable: true, labelKey: "cost.line.unknown", valueKey: null, hint: null, limitKey: null }, state);
  }
});

test("every value and limit key has its words in all four languages, and says nothing a row cannot keep", () => {
  const keys = new Set<CreditFactKey>();
  for (const state of STATES) for (const lane of [accountLane, creditLane()]) for (const hint of [null, firm(6), provisional(6)]) {
    const facts = modelRowFactsOf(statusOf(state), lane, hint, false);
    for (const key of [facts.valueKey, facts.limitKey]) if (key) keys.add(key);
  }
  assert.deepEqual([...keys].sort(), ["limitAccount", "limitCredits", "limitFrom", "valueAccount", "valueCredits"]);
  for (const key of keys) for (const locale of SUPPORTED_LOCALES) {
    const text = uiCreditFactText(locale, key);
    assert.ok(text.trim().length > 0, `${locale} ${key}`);
    assert.doesNotMatch(text, /\{\w+\}/, `${locale} ${key}: no variable is filled here`);
  }
});

test("the lane catalog's hints are read by lane and model id; a lane, a model or a catalog with none gives none", async () => {
  const { catalogHintOf } = await import("../ui/src/lib/creditRow.ts");
  const catalog = { fal: { status: "ready", models: { image: [], video: [] }, creditHints: { "m-1": { amount: 6, basis: "firm" } } }, oauth: { status: "ready", models: { image: [], video: [] } } } as never;
  const hintOf = catalogHintOf(catalog);
  assert.deepEqual(hintOf("fal", "m-1"), { amount: 6, basis: "firm" });
  assert.equal(hintOf("fal", "m-2"), null);
  assert.equal(hintOf("fal", null), null, "a lane has no price of its own");
  assert.equal(hintOf("oauth", "m-1"), null);
  assert.equal(catalogHintOf(null)("fal", "m-1"), null);
});

test("there is one CreditHint type, the server's (shared/capability/creditHint.ts), and accountStatus.ts only re-exports it", () => {
  const source = readFileSync(new URL("../ui/src/lib/accountStatus.ts", import.meta.url), "utf8");
  assert.match(source, /import type \{ CreditHint, CreditHints \} from "\.\.\/\.\.\/\.\.\/shared\/capability\/creditHint";/);
  assert.match(source, /export type \{ CreditHint, CreditHints \};/);
  assert.doesNotMatch(source, /interface CreditHint\b|type CreditHints? =/);
});

test("modelRowFacts.ts is pure: no React, no store, no request", () => {
  const source = readFileSync(new URL("../ui/src/lib/modelRowFacts.ts", import.meta.url), "utf8");
  const imports = [...source.matchAll(/^import[^;]*from "([^"]+)";/gm)].map((match) => match[1]);
  assert.deepEqual(imports.sort(), ["../i18n/uiCreditState", "./accountStatus"]);
  assert.doesNotMatch(source, /from "react"|useAppStore|zustand|fetch\(|jsonFetch/);
  assert.match(source, /import type \{ CreditFactKey \}/, "the i18n module is a type import only");
});
