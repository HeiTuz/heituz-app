import assert from "node:assert/strict";
import { test } from "node:test";
import type { GrokStatus } from "../ui/src/hooks/useGrokStatus.ts";
import type { KeyStatus } from "../ui/src/hooks/useKeyStatus.ts";
import { accountStatusOf, type AccountStatus, type ImageAccountState } from "../ui/src/lib/accountStatus.ts";
import {
  categoryOfImageState, homeAccountCategoryOf, homeAccountStateOf, signInNudgeOf, type HomeAccountCategory, type HomeCredits,
} from "../ui/src/lib/homeAccountState.ts";
import { subscriptionConnectionOf } from "../ui/src/lib/subscriptionConnection.ts";
import type { OAuthStatus } from "../ui/src/types.ts";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The home screen's account card and the phone's account chip read one decision (AccountStatus.image.state). These tests walk its four states and
 * prove the card's state and the chip's word land in the same category, including the case that used to differ: a server that cannot read the key
 * status. The chip said "could not check" while the card said "account needed".
 */

const noKeys = { gemini: { configured: false }, vertex: { configured: false } } as unknown as KeyStatus;
const grokSignedOut: GrokStatus = { status: "offline", reason: "login_required" };

interface Inputs { oauth: OAuthStatus | null; grok: GrokStatus | null; keyStatus: KeyStatus | null | undefined; keyStatusFailed?: boolean }

const INPUTS: Readonly<Record<ImageAccountState, Inputs>> = {
  checking: { oauth: null, grok: null, keyStatus: undefined },
  // Nothing is connected and the key list could not be read: a failed read, not a "no".
  unreadable: { oauth: { status: "auth_required" }, grok: grokSignedOut, keyStatus: undefined, keyStatusFailed: true },
  notConnected: { oauth: { status: "auth_required" }, grok: grokSignedOut, keyStatus: noKeys },
  connected: { oauth: { status: "ready" }, grok: grokSignedOut, keyStatus: noKeys },
};
const STATES = Object.keys(INPUTS) as ImageAccountState[];

const statusOf = (state: ImageAccountState): AccountStatus => accountStatusOf({ ...INPUTS[state], credit: null, firstRun: "unknown" });
const connectionOf = (state: ImageAccountState) => subscriptionConnectionOf(INPUTS[state].oauth, INPUTS[state].grok);
const HELD: HomeCredits = { available: 120, activePlan: true };

/** The word the chip (and the rail's account item) uses for each state, by its key. A key is asserted by identity, the words behind it are not. */
const WORD_CATEGORY: Record<string, HomeAccountCategory> = {
  accountChecking: "checking",
  accountUnreadable: "unreadable",
  accountNeeded: "needed",
  accountConnected: "connected",
};

test("the fixtures really are the four states of the image account", () => {
  for (const state of STATES) assert.equal(statusOf(state).image.state, state);
});

test("the card's state and the chip's word are in the same category for all four states, with and without credits", async () => {
  const { accountWordKey } = await loadUiModule<{ accountWordKey(status: AccountStatus): string }>(
    `export { accountWordKey } from "./ui/src/components/shell/AccountStrip.tsx";`);
  for (const state of STATES) {
    const status = statusOf(state);
    const chip = WORD_CATEGORY[accountWordKey(status)];
    assert.ok(chip, `${state}: the chip's word key is one of the four`);
    for (const credits of [null, HELD]) {
      const card = homeAccountCategoryOf(homeAccountStateOf(status, connectionOf(state), credits));
      assert.equal(card, chip, `${state}${credits ? " with credits" : ""}: card and chip`);
    }
    assert.equal(categoryOfImageState(state), chip, `${state}: the shared table`);
  }
});

test("a key status that cannot be read is 'could not check' on the card, not 'account needed'", () => {
  const status = statusOf("unreadable");
  assert.deepEqual(homeAccountStateOf(status, connectionOf("unreadable")), { kind: "unreadable" });
  assert.deepEqual(homeAccountStateOf(status, connectionOf("unreadable"), HELD), { kind: "unreadable" }, "credits do not turn a failed read into a connection answer");
});

test("checking claims nothing, so no card flashes by while the status is being read", () => {
  assert.deepEqual(homeAccountStateOf(statusOf("checking"), connectionOf("checking")), { kind: "unknown" });
});

test("not connected is the connect card, the quiet hint when credits are held, and 'log in again' for an account whose login ended", () => {
  const status = statusOf("notConnected");
  assert.deepEqual(homeAccountStateOf(status, connectionOf("notConnected")), { kind: "connect" });
  assert.deepEqual(homeAccountStateOf(status, connectionOf("notConnected"), HELD), { kind: "creditsOnly", credits: HELD });
  const expired = subscriptionConnectionOf({ status: "auth_required", auth: { health: "reauth_required" } } as OAuthStatus, grokSignedOut);
  assert.deepEqual(homeAccountStateOf(status, expired), { kind: "connect", expired: ["ChatGPT"] });
  assert.deepEqual(homeAccountStateOf(status, expired, { available: 0, activePlan: false }), { kind: "connect", expired: ["ChatGPT"] }, "no credits held is no credits");
});

test("connected names the accounts that carry requests, and a key alone is connected with no account to name", () => {
  const both = accountStatusOf({ oauth: { status: "ready" }, grok: { status: "ready" }, keyStatus: noKeys, credit: null, firstRun: "unknown" });
  assert.deepEqual(homeAccountStateOf(both, subscriptionConnectionOf({ status: "ready" }, { status: "ready" }), HELD), { kind: "connected", lanes: ["ChatGPT", "Grok"], credits: HELD });
  const keyed = accountStatusOf({
    oauth: { status: "auth_required" }, grok: grokSignedOut, keyStatus: { gemini: { configured: true }, vertex: { configured: false } } as unknown as KeyStatus, credit: null, firstRun: "unknown",
  });
  assert.equal(keyed.image.state, "connected");
  assert.deepEqual(homeAccountStateOf(keyed, subscriptionConnectionOf({ status: "auth_required" }, grokSignedOut)), { kind: "connected", lanes: [], credits: null });
});

test("the HeiTuz sign-in suggestion follows the card state: under the connect action, or as its own line once connected, and nowhere else", () => {
  const signedOut = { state: "signedOut" } as const;
  const kind = (state: ImageAccountState, credits: HomeCredits | null = null) => signInNudgeOf(signedOut, homeAccountStateOf(statusOf(state), connectionOf(state), credits));
  assert.equal(kind("notConnected"), "connect");
  assert.equal(kind("connected"), "account");
  assert.equal(kind("checking"), "none");
  assert.equal(kind("unreadable"), "none");
  assert.equal(kind("notConnected", HELD), "none");
  assert.equal(signInNudgeOf(null, homeAccountStateOf(statusOf("connected"), connectionOf("connected"))), "none");
});

/** A signed-in answer with this balance: `granted` is what was ever given, so (0, 50) is an account that used it all up and (0, 0) one that never received any. */
const signedInWith = (available: number, granted: number) => ({
  state: "ready", accountId: "acct-1",
  view: { enrollment: null, plans: [], addons: [], balance: { available, held: 0, spent: 0, expired: 0, granted, nextExpiry: null }, nextExpiring: null, everGranted: granted > 0 },
}) as unknown as Parameters<typeof accountStatusOf>[0]["credit"];

test("the home card, the rail and the phone chip say whether there is a balance by one rule (heldBalanceOf), also for a balance that is used up", async () => {
  const { balanceShownBy, heldBalanceOf } = await loadUiModule<{
    balanceShownBy(state: ReturnType<typeof homeAccountStateOf>, shared: AccountStatus, handedCredits: boolean): number | null;
    heldBalanceOf(status: AccountStatus): number | null;
  }>(`export { balanceShownBy } from "./ui/src/components/home/HomeAccount.tsx"; export { heldBalanceOf } from "./ui/src/components/shell/AccountStrip.tsx";`);
  const cases: Array<[string, number, number, number | null]> = [["holds credits", 64, 100, 64], ["used all of them up", 0, 50, 0], ["never received any", 0, 0, null]];
  for (const [what, available, granted, shown] of cases) {
    const status = accountStatusOf({ oauth: { status: "ready" }, grok: grokSignedOut, keyStatus: noKeys, credit: signedInWith(available, granted), firstRun: "unknown" });
    const state = homeAccountStateOf(status, subscriptionConnectionOf({ status: "ready" }, grokSignedOut), { available, activePlan: false });
    assert.equal(heldBalanceOf(status), shown, `${what}: the rail and the chip`);
    assert.equal(balanceShownBy(state, status, false), shown, `${what}: the card`);
  }
  // A caller that hands its credits in (a test, nothing in the app) is judged by what it handed.
  const connected = homeAccountStateOf(statusOf("connected"), connectionOf("connected"), HELD);
  assert.equal(balanceShownBy(connected, statusOf("connected"), true), 120);
});
