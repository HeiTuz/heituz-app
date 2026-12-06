import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { CreditPlanAnswer, PlanView } from "../shared/cloud/plans.ts";
import type { GrokStatus } from "../ui/src/hooks/useGrokStatus.ts";
import type { KeyStatus } from "../ui/src/hooks/useKeyStatus.ts";
import { accountViewsOf } from "../ui/src/lib/accountConnection.ts";
import {
  accountStatusOf, costLineStateOf, creditAlternativeOf, creditRowOf, onboardingShouldOpen, paidEntryLock, shellNoticeOf,
  type AccountStatus, type CreditHint, type FirstRunState, type LaneEntry, type QuoteView,
} from "../ui/src/lib/accountStatus.ts";
import {
  creditRunStateOf, creditSurfaceStateOf, paidFeatureLocked, runStateOfSurface, type CreditSurfaceState,
} from "../ui/src/lib/creditPlanModel.ts";
import { buildServerModelCapabilities } from "../lib/modelCapabilities.ts";
import { costLineOf, costLineStopsRun, costLineText } from "../ui/src/lib/costLine.ts";
import { creditRowNote, creditRowText } from "../ui/src/lib/creditRow.ts";
import { chipsOf, creditsRunnable, laneCapabilityOf } from "../ui/src/lib/modelRowChips.ts";
import { onboardingOpenOf } from "../ui/src/lib/onboardingGate.ts";
import { partialEditLane } from "../ui/src/lib/segmentSelection.ts";
import type { OAuthStatus } from "../ui/src/types.ts";

/**
 * The account and credit state as one model (ui/src/lib/accountStatus.ts): the seven states against rows, the cost line and the
 * entry lock, and the proof that each decision equals the older one it will replace (creditRunStateOf, paidFeatureLocked,
 * onboardingOpenOf, partialEditLane). Keys are asserted by identity; the words behind them are not tested.
 */

const emptyBalance = { available: 0, held: 0, spent: 0, expired: 0, granted: 0, nextExpiry: null };
const view = (over: Partial<PlanView> = {}): PlanView => ({ enrollment: null, plans: [], addons: [], balance: emptyBalance, nextExpiring: null, everGranted: false, ...over });
const balanceOf = (available: number, granted = 100) => ({ ...emptyBalance, available, granted });
const enrollment = (status: NonNullable<PlanView["enrollment"]>["status"], over: Partial<NonNullable<PlanView["enrollment"]>> = {}): NonNullable<PlanView["enrollment"]> =>
  ({ planId: "plan-s", status, cycleIndex: 2, periodStart: 1, periodEnd: 2, pendingPlanId: null, nextChargeAt: null, cardLabel: null, failureCode: null, ...over });
const ready = (available = 70, over: Partial<Extract<CreditPlanAnswer, { state: "ready" }>> = {}): CreditPlanAnswer =>
  ({ state: "ready", accountId: "acct-1", view: view({ balance: balanceOf(available) }), ...over });
const beta = (available = 70, over: Partial<Extract<CreditPlanAnswer, { state: "ready-beta" }>> = {}): CreditPlanAnswer =>
  ({ state: "ready-beta", balance: balanceOf(available), hasGrants: true, paymentsOpen: false, nextExpiring: null, accountId: "acct-1", view: view({ balance: balanceOf(available) }), ...over });

/** One answer per credit state, so every table below walks all seven. */
const ANSWERS: Record<CreditSurfaceState, CreditPlanAnswer | null> = {
  loading: null,
  signedOut: { state: "signedOut" },
  betaRequired: ready(70, { creditAccess: false }),
  readyBeta: beta(),
  ready: ready(),
  error: { state: "error", code: "CREDIT_PLAN_READ_FAILED" },
  unavailable: { state: "unavailable" },
};
const STATES = Object.keys(ANSWERS) as CreditSurfaceState[];
/** Every answer shape the plan can give, including the ones that fold into another state. */
const EXTRA_ANSWERS: CreditPlanAnswer[] = [
  ready(70, { accountId: undefined as never }), beta(70, { creditAccess: false }), ready(70, { paymentsOpen: false }), ready(70, { paymentsOpen: true }),
  ready(0), ready(3, { view: view({ balance: balanceOf(3, 100), enrollment: enrollment("past_due") }) }),
];
const ALL_ANSWERS = [...Object.values(ANSWERS), ...EXTRA_ANSWERS];

const noKeys = { gemini: { configured: false }, vertex: { configured: false } } as unknown as KeyStatus;
const connectedOauth: OAuthStatus = { status: "ready" };
const statusOf = (credit: CreditPlanAnswer | null, firstRun: FirstRunState = "unknown", over: { oauth?: OAuthStatus | null; grok?: GrokStatus | null; keyStatus?: KeyStatus | null } = {}): AccountStatus =>
  accountStatusOf({ oauth: "oauth" in over ? over.oauth ?? null : connectedOauth, grok: "grok" in over ? over.grok ?? null : { status: "offline", reason: "login_required" }, keyStatus: "keyStatus" in over ? over.keyStatus : noKeys, credit, firstRun });
const creditLane = (over: Partial<LaneEntry> = {}): LaneEntry => ({ id: "fal-a", billing: "credits", purpose: "image", status: "ready", ...over });
const accountLane = creditLane({ id: "oauth", billing: "subscription" });
const firm = (amount: number): CreditHint => ({ amount, basis: "firm" });
const provisional = (amount: number): CreditHint => ({ amount, basis: "provisional" });

test("creditSurfaceStateOf names the seven states, and its projection is creditRunStateOf for every answer", () => {
  for (const state of STATES) assert.equal(creditSurfaceStateOf(ANSWERS[state]), state, state);
  assert.equal(creditSurfaceStateOf(ready(70, { accountId: undefined as never })), "signedOut", "a ready answer that names no account cannot run a credit step");
  assert.equal(creditSurfaceStateOf(beta(70, { creditAccess: false })), "betaRequired");
  assert.equal(creditSurfaceStateOf(ready(70, { paymentsOpen: false })), "readyBeta", "payments closed is beta, as the plan screen reads it");
  for (const answer of ALL_ANSWERS) assert.equal(runStateOfSurface(creditSurfaceStateOf(answer)), creditRunStateOf(answer), JSON.stringify(answer));
});

test("the state table: seven states against row, cost line and entry lock", () => {
  const row = { loading: "credit.row.loading", signedOut: "credit.row.signedOut", betaRequired: "credit.row.betaRequired", error: "credit.row.error", unavailable: "credit.row.unavailable" } as const;
  const cost = { loading: "credit.cost.loading", signedOut: "credit.cost.signedOut", betaRequired: "credit.cost.betaRequired", error: "credit.cost.error", unavailable: "credit.cost.unavailable" } as const;
  const priced: QuoteView = { credits: 6, basis: "exact", billing: "credits", unavailable: false };
  for (const state of STATES) {
    const s = statusOf(ANSWERS[state]);
    assert.equal(s.credits.state, state);
    const r = creditRowOf(s, creditLane(), firm(6), false);
    assert.equal(r.chip, "credits");
    assert.equal(r.selectable, state !== "unavailable", `${state}: only an unavailable credit row is off (signed-out and unregistered rows are chosen and stopped at the plan dialog)`);
    const c = costLineStateOf(s, "credits", priced);
    if (state === "ready" || state === "readyBeta") {
      assert.deepEqual([r.labelKey, r.vars], [state === "ready" ? "credit.row.ready" : "credit.row.readyBeta", { n: 6 }], state);
      assert.deepEqual([c.kind, c.costKey, c.vars], ["firm", "credit.cost.firm", { n: 6, m: 70 }], state);
    } else {
      assert.equal(r.labelKey, row[state as keyof typeof row], state);
      assert.deepEqual([c.costKey, c.vars], [cost[state as keyof typeof cost], undefined], state);
    }
    // 'coming soon' belongs to the unavailable state and to nothing else, in every build and for every hint.
    for (const hint of [null, firm(6), provisional(6)]) for (const devUi of [false, true]) {
      const soon = creditRowOf(s, creditLane({ status: "locked" }), hint, devUi).labelKey === "credit.row.unavailable";
      assert.equal(soon, state === "unavailable", `${state} devUi=${devUi} hint=${JSON.stringify(hint)}`);
    }
    assert.equal(costLineStateOf(s, "credits", priced).costKey === "credit.cost.unavailable", state === "unavailable");
    // An account model is the same row and line in every state: the user's own account, no credits.
    assert.deepEqual(creditRowOf(s, accountLane, null, false), { selectable: true, chip: "account", labelKey: "credit.cost.account" }, state);
    assert.deepEqual(costLineStateOf(s, "subscription", null), { kind: "account", costKey: "credit.cost.account" }, state);
    // A development lane is neither: the row says what the form's cost line says, never that credits are not used.
    assert.deepEqual(creditRowOf(s, { ...accountLane, billing: "dev" }, null, false), { selectable: true, chip: "unknown", labelKey: "cost.line.unknown" }, state);
    assert.equal(creditRowOf(s, { ...accountLane, billing: "dev" }, null, false).labelKey, costLineStateOf(s, "dev", null).costKey, state);
    assert.equal(costLineStateOf(s, "dev", null).kind, "unknown");
    // The lock: a product build holds every state but ready and unavailable; an unregistered account is held everywhere.
    assert.deepEqual(paidEntryLock(s, false), { locked: !["ready", "readyBeta", "unavailable"].includes(state), reason: ["ready", "readyBeta", "unavailable"].includes(state) ? null : state }, `${state} product`);
    assert.deepEqual(paidEntryLock(s, true), { locked: state === "betaRequired", reason: state === "betaRequired" ? state : null }, `${state} dev`);
  }
});

/** The credit states the screens reach through their own pieces (chips, cost line, stops, locks) say what the one decision says. */
test("rows, chips, the cost line, the run stop and the entry lock agree for all seven states; 'coming soon' is the unavailable state's alone", () => {
  const fal = laneCapabilityOf(buildServerModelCapabilities(12).capabilities, "fal");
  assert.ok(fal);
  const id = (key: string) => key;
  const lineKeys: Record<string, string> = { credits: "cost.line.credits", loading: "credit.cost.loading", signedOut: "credit.cost.signedOut", betaRequired: "credit.cost.betaRequired", error: "credit.cost.error" };
  for (const state of STATES) {
    const s = statusOf(ANSWERS[state]);
    for (const devUi of [false, true]) for (const laneReady of [false, true]) {
      const row = creditRowOf(s, creditLane({ status: laneReady ? "ready" : "key-missing" }), firm(6), devUi);
      const chips = chipsOf(fal, { devUi, devLane: false, connection: "unknown", laneReady, listLoaded: true, creditState: state });
      assert.equal(chips.includes("soon"), !row.selectable, `${state} devUi=${devUi} laneReady=${laneReady}: the chip and the row are one decision`);
      assert.equal(chips.includes("soon"), state === "unavailable" && !(devUi && laneReady), `${state}: "coming soon" only where nothing can be asked`);
      // The run: asked unless no cloud, or the credit state is an answer and the lane is down. A state that is not an answer (signed out, ...)
      // is asked with the lane down too: the server reports a signed-out credit lane as key-missing, so the lane says nothing the state does not.
      const runnable = creditsRunnable({ devUi, laneReady, creditState: state });
      const answered = state === "ready" || state === "readyBeta";
      assert.equal(runnable, row.selectable && (laneReady || !answered), `${state}: runnable = row selectable, and the lane ready where the state is an answer`);
      const line = costLineOf({ billing: "credits", count: 1, maximum: false, mpw: false, creditState: state, creditsRunnable: runnable });
      assert.equal(costLineStopsRun(line), !runnable, `${state}: only a credit model that cannot be asked stops the run`);
      if (runnable) {
        const cost = costLineStateOf(s, "credits", null);
        const key = costLineText(id, line);
        // A development build with no cloud and a ready lane runs on the development price table: the plain credits line, like a ready state.
        if (state === "ready" || state === "readyBeta" || state === "unavailable") assert.equal(key, lineKeys.credits, `${state}: no 'checking' that never ends and no 'coming soon'`);
        else assert.equal(key, cost.costKey, `${state}: the cost line says the category's words`);
      }
    }
    // Rows: 'coming soon' only in unavailable; a ready row never says it, and its words are exactly creditRowOf's key.
    for (const hint of [null, firm(6), provisional(6)]) {
      const row = creditRowOf(s, creditLane(), hint, false);
      assert.equal(creditRowText(id, row), row.labelKey, `${state}: the literal switch answers the row's own key`);
      assert.equal(creditRowText(id, row) === "credit.row.unavailable", state === "unavailable");
      assert.equal(creditRowNote({ ...row, label: row.labelKey }) === undefined, ["credit.row.readyNoPrice", "credit.row.readyBetaNoPrice", "credit.row.unavailable"].includes(row.labelKey));
    }
    // The node lock: the same truth table, and the reason is the row's words for that state ('coming soon' never locks).
    const lock = paidEntryLock(s, false);
    if (lock.reason) assert.notEqual(creditRowOf(s, creditLane({ id: "paid-entry" }), null, false).labelKey, "credit.row.unavailable", `${state}: a lock is never 'coming soon'`);
  }
  // Every account and development row says what the cost line says, in every state (no 'coming soon' on a lane that has no credits).
  for (const state of STATES) {
    const s = statusOf(ANSWERS[state]);
    assert.equal(creditRowText(id, creditRowOf(s, accountLane, null, false)), "credit.cost.account");
    assert.equal(creditRowText(id, creditRowOf(s, { ...accountLane, billing: "dev" }, null, false)), "cost.line.unknown");
  }
});

test("a development build with no cloud still runs a ready credit lane on the development price table; a lane that is not ready stays closed", () => {
  const s = statusOf(ANSWERS.unavailable);
  assert.deepEqual(creditRowOf(s, creditLane(), firm(6), true), { selectable: true, chip: "credits", labelKey: "credit.row.ready", vars: { n: 6 } });
  assert.equal(creditRowOf(s, creditLane({ status: "key-missing" }), firm(6), true).labelKey, "credit.row.unavailable");
  assert.equal(creditRowOf(s, creditLane(), firm(6), false).labelKey, "credit.row.unavailable");
});

test("a price that is only a start never gets the firm key, on a row or on the cost line (no under-quoting)", () => {
  for (const state of ["ready", "readyBeta"] as const) {
    const s = statusOf(ANSWERS[state]);
    const from = creditRowOf(s, creditLane(), provisional(6), false);
    assert.equal(from.labelKey, state === "ready" ? "credit.row.readyFrom" : "credit.row.readyBetaFrom");
    assert.deepEqual(from.vars, { n: 6 });
    assert.ok(!["credit.row.ready", "credit.row.readyBeta"].includes(from.labelKey));
    // no hint, or a hint that is not a price: the row names no price and never a 0
    for (const hint of [null, firm(0), firm(-1), firm(Number.NaN), provisional(0), provisional(Number.POSITIVE_INFINITY)]) {
      const row = creditRowOf(s, creditLane(), hint, false);
      assert.equal(row.labelKey, state === "ready" ? "credit.row.readyNoPrice" : "credit.row.readyBetaNoPrice", JSON.stringify(hint));
      assert.equal(row.vars, undefined);
    }
    assert.equal(creditRowOf(s, creditLane(), firm(2.2), false).vars?.n, 3, "a fractional price rounds up, never down");
    // the cost line
    const quote = (over: Partial<QuoteView>): QuoteView => ({ credits: 6, basis: "exact", billing: "credits", unavailable: false, ...over });
    assert.equal(costLineStateOf(s, "credits", quote({ basis: "provisional" })).costKey, "credit.cost.provisional");
    assert.equal(costLineStateOf(s, "credits", quote({ basis: "provisional" })).kind, "provisional");
    assert.equal(costLineStateOf(s, "credits", quote({ basis: "exact" })).costKey, "credit.cost.firm");
    assert.equal(costLineStateOf(s, "credits", quote({ basis: "upper-bound" })).costKey, "credit.cost.firm");
    assert.equal(costLineStateOf(s, "credits", quote({ basis: "estimated" as never })).costKey, "credit.cost.provisional", "a basis this does not know is not firm");
    assert.equal(costLineStateOf(s, "credits", null).costKey, "credit.cost.loading", "no quote yet");
    for (const bad of [quote({ credits: null }), quote({ credits: 0 }), quote({ credits: Number.NaN }), quote({ billing: "subscription" }), quote({ billing: "dev" }), quote({ unavailable: true })]) {
      const line = costLineStateOf(s, "credits", bad);
      assert.equal(line.costKey, "credit.cost.error", JSON.stringify(bad));
      assert.equal(line.vars, undefined, "no amount is claimed");
    }
  }
});

test("paidEntryLock is paidFeatureLocked over the run state, for every answer and both builds", () => {
  for (const answer of ALL_ANSWERS) for (const devUi of [false, true]) {
    const s = statusOf(answer);
    assert.equal(paidEntryLock(s, devUi).locked, paidFeatureLocked(creditRunStateOf(answer), devUi), `${JSON.stringify(answer)} devUi=${devUi}`);
  }
});

const OAUTH: ReadonlyArray<OAuthStatus | null> = [
  null, { status: "starting" }, { status: "ready" }, { status: "auth_required" }, { status: "offline" },
  { status: "auth_required", auth: { health: "reauth_required" } as never }, { status: "auth_required", auth: { health: "not_logged_in" } as never },
  { status: "offline", auth: { health: "not_logged_in" } as never }, { status: "offline", auth: { health: "healthy" } as never },
];
const GROK: ReadonlyArray<GrokStatus | null> = [
  null, { status: "ready" }, { status: "no_image_model" }, { status: "error" }, { status: "error", reason: "access_denied" }, { status: "offline" },
  { status: "offline", reason: "login_required" }, { status: "offline", reason: "login_required", auth: { health: "healthy" } as never },
  { status: "offline", reason: "login_required", auth: { health: "not_logged_in" } as never }, { status: "offline", reason: "timeout" },
];
const keysOf = (gemini: boolean, vertex: boolean): KeyStatus => ({ gemini: { configured: gemini }, vertex: { configured: vertex } }) as unknown as KeyStatus;
const KEYS: ReadonlyArray<KeyStatus | null | undefined> = [null, undefined, keysOf(false, false), keysOf(true, false), keysOf(false, true), { gemini: { configured: false } } as unknown as KeyStatus];

test("onboardingShouldOpen is onboardingOpenOf over the whole status matrix (anyModalOpen false)", () => {
  let cases = 0, opened = 0;
  for (const oauth of OAUTH) for (const grok of GROK) for (const keyStatus of KEYS) {
    for (const dismissed of [false, true]) for (const hiddenForNow of [false, true]) for (const settingsOpen of [false, true]) {
      const firstRun: FirstRunState = dismissed ? "skippedForever" : hiddenForNow ? "skippedSession" : "unknown";
      const s = accountStatusOf({ oauth, grok, keyStatus, credit: null, firstRun });
      const expected = onboardingOpenOf({ dismissed, hiddenForNow, settingsOpen, oauth, grok, keyStatus });
      assert.equal(onboardingShouldOpen(s, { settingsOpen, anyModalOpen: false }), expected, JSON.stringify({ oauth, grok, keyStatus, firstRun, settingsOpen }));
      assert.equal(onboardingShouldOpen(s, { settingsOpen, anyModalOpen: true }), false, "another modal on top: the welcome waits");
      cases += 1;
      if (expected) opened += 1;
    }
  }
  assert.ok(opened > 0 && opened < cases, `the matrix covers both outcomes (${opened}/${cases})`);
});

test("once the person is connecting or connected, or the welcome is skipped, it does not open; undecided states do", () => {
  const signedOut = { oauth: { status: "auth_required" } as OAuthStatus, grok: { status: "offline" } as GrokStatus, keyStatus: noKeys, credit: null };
  const open = (firstRun: FirstRunState) => onboardingShouldOpen(accountStatusOf({ ...signedOut, firstRun }), { settingsOpen: false, anyModalOpen: false });
  assert.deepEqual((["unknown", "notConnected"] as const).map(open), [true, true]);
  assert.deepEqual((["connecting", "connected", "skippedSession", "skippedForever"] as const).map(open), [false, false, false, false]);
});

test("the image state: which account is connected, and what is only unread", () => {
  const status = (oauth: OAuthStatus | null, grok: GrokStatus | null, keyStatus: KeyStatus | null | undefined = noKeys) => accountStatusOf({ oauth, grok, keyStatus, credit: null, firstRun: "unknown" }).image;
  assert.deepEqual(status({ status: "ready" }, { status: "ready" }), { state: "connected", connected: ["chatgpt", "grok"], signedOut: false });
  assert.deepEqual(status({ status: "auth_required" }, { status: "ready" }).connected, ["grok"]);
  assert.deepEqual(status({ status: "auth_required" }, { status: "offline", reason: "login_required" }), { state: "notConnected", connected: [], signedOut: true });
  assert.deepEqual(status(null, { status: "ready" }).state, "connected", "one connected account is enough while the other is unread");
  assert.equal(status(null, null).state, "checking");
  assert.equal(status({ status: "starting" }, { status: "offline", reason: "login_required" }).state, "checking");
  assert.equal(status({ status: "auth_required" }, { status: "offline", reason: "login_required" }, null).state, "checking", "the key list has not answered");
  assert.equal(status({ status: "offline", auth: { health: "healthy" } as never }, { status: "offline", reason: "login_required" }).state, "unreadable");
  // The key list never answered: still checking while the read may yet come, "could not be asked" once it failed with nothing read before it.
  const unasked = (keyStatusFailed: boolean) => accountStatusOf({ oauth: { status: "auth_required" }, grok: { status: "offline", reason: "login_required" }, keyStatus: null, keyStatusFailed, credit: null, firstRun: "unknown" }).image.state;
  assert.equal(unasked(false), "checking");
  assert.equal(unasked(true), "unreadable");
  assert.equal(accountStatusOf({ oauth: { status: "ready" }, grok: null, keyStatus: null, keyStatusFailed: true, credit: null, firstRun: "unknown" }).image.state, "connected", "a connected account stands whatever the key list says");
  // a Gemini or Vertex key is a connection, but not one of the two accounts
  for (const keyed of [keysOf(true, false), keysOf(false, true)]) assert.deepEqual(status({ status: "auth_required" }, { status: "offline", reason: "login_required" }, keyed), { state: "connected", connected: [], signedOut: false });
  // Grok that is signed in but has no image model is not a sign-out for the welcome
  assert.equal(status({ status: "auth_required" }, { status: "no_image_model" }).signedOut, false);
});

test("a partial edit on an account lane finds nothing to run on exactly when no account is connected", () => {
  const raw = {
    chatgpt: { unknown: null, connected: { status: "ready" }, not_connected: { status: "auth_required", auth: { health: "not_logged_in" } }, expired: { status: "auth_required", auth: { health: "reauth_required" } }, unavailable: { status: "offline", auth: { health: "healthy" } } },
    grok: { unknown: null, connected: { status: "ready" }, not_connected: { status: "offline", reason: "login_required" }, expired: { status: "offline", reason: "login_required", auth: { health: "healthy" } }, unavailable: { status: "offline" } },
  } as unknown as { chatgpt: Record<string, OAuthStatus | null>; grok: Record<string, GrokStatus | null> };
  const kinds = ["unknown", "connected", "not_connected", "expired", "unavailable"] as const;
  for (const a of kinds) for (const b of kinds) {
    const oauth = raw.chatgpt[a] ?? null, grok = raw.grok[b] ?? null;
    const views = accountViewsOf(oauth, grok);
    assert.deepEqual([views.chatgpt.status, views.grok.status], [a, b], "the fixture says what it means to");
    const { image } = accountStatusOf({ oauth, grok, keyStatus: noKeys, credit: null, firstRun: "unknown" });
    for (const current of ["oauth", "grok"]) {
      const noLane = partialEditLane(current, { chatgpt: views.chatgpt.status, grok: views.grok.status }).unavailable;
      assert.equal(image.state === "notConnected", noLane, `${a}/${b} on ${current}`);
      // with every account read for certain (no unread, no unreachable) this is "no connected account"
      if (a !== "unknown" && a !== "unavailable" && b !== "unknown" && b !== "unavailable") assert.equal(image.connected.length === 0, noLane, `${a}/${b} on ${current}`);
    }
  }
});

test("the credit side of the status: balance, low, past due, account and grant period", () => {
  const credits = (answer: CreditPlanAnswer | null) => statusOf(answer).credits;
  assert.deepEqual(credits(ready(70)), { state: "ready", balance: 70, low: false, pastDue: false, accountId: "acct-1", grantPeriodId: "grant:100" });
  assert.deepEqual(credits(null), { state: "loading", balance: null, low: false, pastDue: false, accountId: null, grantPeriodId: null });
  assert.equal(credits(ANSWERS.betaRequired).accountId, "acct-1", "an unregistered account still has its id to copy");
  assert.equal(credits(ANSWERS.betaRequired).balance, null);
  assert.equal(credits(ready(3)).low, true, "under one run's ceiling (10 of 100 granted)");
  assert.equal(credits(ready(10)).low, false);
  assert.equal(credits(ready(0)).low, true);
  assert.equal(credits(ready(0, { view: view({ balance: balanceOf(0, 0) }) })).low, false, "credits never granted: nothing to run low on");
  const pastDue = ready(70, { view: view({ balance: balanceOf(70), enrollment: enrollment("past_due") }) });
  assert.deepEqual([credits(pastDue).pastDue, credits(pastDue).grantPeriodId], [true, "plan:plan-s:2"]);
  assert.equal(credits(beta(3)).pastDue, false);
  assert.equal(credits(ready(70, { view: view({ balance: balanceOf(70), enrollment: enrollment("active", { cycleIndex: 3 }) }) })).grantPeriodId, "plan:plan-s:3", "a new billing cycle is a new period");
});

test("shellNoticeOf: past due, low balance once per grant period, a missing connection; never a 'not enough' line", () => {
  const none = { lowBalancePeriod: null };
  const low = statusOf(ready(3));
  assert.deepEqual(shellNoticeOf(low, none), { kind: "lowBalance", balance: 3, grantPeriodId: "grant:100" });
  assert.equal(shellNoticeOf(low, { lowBalancePeriod: "grant:100" }), null, "closed for this grant period");
  assert.equal(shellNoticeOf(low, { lowBalancePeriod: "grant:50" })?.kind, "lowBalance", "a closed notice of an earlier period does not hold for this one");
  assert.equal(shellNoticeOf(statusOf(ready(70)), none), null);
  const due = statusOf(ready(3, { view: view({ balance: balanceOf(3), enrollment: enrollment("past_due") }) }));
  assert.deepEqual(shellNoticeOf(due, { lowBalancePeriod: "plan:plan-s:2" }), { kind: "pastDue" }, "a failed payment is not closed with the low-balance notice");
  const offline = { oauth: { status: "auth_required" } as OAuthStatus, grok: { status: "offline", reason: "login_required" } as GrokStatus };
  for (const [firstRun, expected] of [["skippedSession", "connectNeeded"], ["skippedForever", "connectNeeded"], ["unknown", null], ["connecting", null]] as const) {
    assert.equal(shellNoticeOf(statusOf(null, firstRun, offline), none)?.kind ?? null, expected, firstRun);
  }
  assert.equal(shellNoticeOf(statusOf(null, "skippedForever", { ...offline, oauth: null }), none), null, "unread is not a missing connection");
  // Across every state and every first-run state the shell only ever offers the three kinds, and a zero balance is the low-balance notice, not a refusal.
  const kinds = new Set<string>();
  for (const answer of ALL_ANSWERS) for (const firstRun of ["unknown", "notConnected", "connecting", "connected", "skippedSession", "skippedForever"] as const) {
    const notice = shellNoticeOf(statusOf(answer, firstRun, offline), none);
    if (notice) kinds.add(notice.kind);
  }
  assert.deepEqual([...kinds].sort(), ["connectNeeded", "lowBalance", "pastDue"]);
});

test("creditAlternativeOf: another ready credit row for the same purpose with a hint, firm first, then the cheapest; else null", () => {
  const a = creditLane({ id: "a" }), b = creditLane({ id: "b" }), c = creditLane({ id: "c" }), video = creditLane({ id: "v", purpose: "video" }), down = creditLane({ id: "d", status: "key-missing" });
  const mine = accountLane;
  assert.equal(creditAlternativeOf([mine, a], mine, {}), null, "no hint, no offer");
  assert.equal(creditAlternativeOf([mine, a, video], mine, { v: firm(5) }), null, "another purpose is not an alternative");
  assert.equal(creditAlternativeOf([mine, down], mine, { d: firm(5) }), null, "a lane that cannot run is not offered");
  assert.equal(creditAlternativeOf([mine, a], mine, { a: firm(0) }), null, "a hint that is not a price is no hint");
  assert.deepEqual(creditAlternativeOf([mine, a, b, c], mine, { a: provisional(2), b: firm(9), c: firm(7) }), { lane: c, credits: 7, basis: "firm" });
  assert.deepEqual(creditAlternativeOf([mine, a, b], mine, { a: provisional(2), b: provisional(1) }), { lane: b, credits: 1, basis: "provisional" }, "basis is carried so the offer can say 'from'");
  assert.deepEqual(creditAlternativeOf([mine, a, b], mine, { a: firm(4), b: firm(4) }), { lane: a, credits: 4, basis: "firm" }, "a tie keeps the list order");
  assert.equal(creditAlternativeOf([a, b], a, { a: firm(1), b: firm(3) })?.lane, b, "the current row is not its own alternative");
  assert.equal(creditAlternativeOf([mine, creditLane({ id: "acct2", billing: "subscription" })], mine, { acct2: firm(1) }), null, "an account row is not a credit model");
});

test("accountStatus.ts is pure: no React, no store, no request (its hook imports are types only)", () => {
  const source = readFileSync(new URL("../ui/src/lib/accountStatus.ts", import.meta.url), "utf8");
  const statements = [...source.matchAll(/^import\s[^;]*?from\s+"([^"]+)";/gms)].map((match) => ({ text: match[0], from: match[1] ?? "" }));
  assert.ok(statements.length > 0);
  for (const { text, from } of statements) {
    assert.doesNotMatch(from, /^react($|\/)|zustand|\/store\//, from);
    if (/\/hooks\//.test(from)) assert.match(text, /^import type\s/, `${from} may only be imported as a type`);
  }
  assert.doesNotMatch(source, /fetch\(|useAppStore|getState\(/);
});
