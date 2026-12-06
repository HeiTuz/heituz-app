import assert from "node:assert/strict";
import { test } from "node:test";
import { homeAccountStateOf as stateOf, type HomeCredits } from "../ui/src/lib/homeAccountState.ts";
import { statusOfConnection } from "./_homeStatus.ts";
import { mpwEngineReady, mpwRunBlocked, mpwToggleLocked, type MpwGateInput } from "../ui/src/lib/mpwGate.ts";
import { onboardingOpenOf, type OnboardingGateInput } from "../ui/src/lib/onboardingGate.ts";
import { subscriptionConnectionOf } from "../ui/src/lib/subscriptionConnection.ts";
import { focusIfAsked, useSettingsFocus } from "../ui/src/lib/settingsFocusRequest.ts";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";

/**
 * The account-and-credits state that P5b S11 puts on the home screen, the first run, MPW and the error path: all of it plain
 * functions, so each state and each edge is read back as data. The screens that show it are rendered in account-credits-ui.test.ts.
 */

const creditsHeld = { available: 120, activePlan: true };
/** The card's state for a sign-in answer: the status it stands for (tests/_homeStatus.ts) and the answer itself. */
const homeAccountStateOf = (connection: Parameters<typeof statusOfConnection>[0] & Parameters<typeof stateOf>[1], credits: HomeCredits | null = null) =>
  stateOf(statusOfConnection(connection), connection, credits);

test("home states: unknown (starting included), connect, credits only, connected", () => {
  const unknown = subscriptionConnectionOf({ status: "starting" }, null);
  assert.deepEqual(homeAccountStateOf(unknown), { kind: "unknown" });
  assert.deepEqual(homeAccountStateOf(subscriptionConnectionOf(null, null)), { kind: "unknown" });
  assert.deepEqual(homeAccountStateOf({ state: "disconnected" }), { kind: "connect" });
  assert.deepEqual(homeAccountStateOf({ state: "disconnected" }, null), { kind: "connect" });
  assert.deepEqual(homeAccountStateOf({ state: "connected", lanes: ["Codex"] }), { kind: "connected", lanes: ["ChatGPT"], credits: null });
  // The second state needs credits to be handed in; before the credit plans exist nothing hands any in.
  assert.deepEqual(homeAccountStateOf({ state: "disconnected" }, creditsHeld), { kind: "creditsOnly", credits: creditsHeld });
  assert.deepEqual(homeAccountStateOf({ state: "connected", lanes: ["Grok"] }, creditsHeld), { kind: "connected", lanes: ["Grok"], credits: creditsHeld });
});

test("home states: credits count as held with a balance or with an active plan, and unknown stays unknown", () => {
  assert.equal(homeAccountStateOf({ state: "disconnected" }, { available: 0, activePlan: false }).kind, "connect", "no balance and no plan is the first state");
  assert.equal(homeAccountStateOf({ state: "disconnected" }, { available: 3, activePlan: false }).kind, "creditsOnly");
  assert.equal(homeAccountStateOf({ state: "disconnected" }, { available: 0, activePlan: true }).kind, "creditsOnly");
  assert.deepEqual(homeAccountStateOf({ state: "unknown" }, creditsHeld), { kind: "unknown" });
  assert.deepEqual(homeAccountStateOf({ state: "connected", lanes: ["Codex"] }, { available: 0, activePlan: false }), { kind: "connected", lanes: ["ChatGPT"], credits: null });
});

const gate = (over: Partial<MpwGateInput> = {}): MpwGateInput => ({
  enabled: true, engine: "codex", models: { codex: "gpt-6-luna", claude: "", grok: "" }, modelOptions: { codex: ["gpt-6-luna"], claude: [], grok: [] },
  connected: { codex: true, claude: false, grok: false }, statusKnown: true, ...over,
});

test("MPW gate: ready needs a connected engine and a model it serves", () => {
  assert.equal(mpwEngineReady(gate()), true);
  assert.equal(mpwEngineReady(gate({ connected: { codex: false, claude: false, grok: false } })), false);
  assert.equal(mpwEngineReady(gate({ models: { codex: "stale", claude: "", grok: "" } })), false, "a model the engine no longer serves is not ready");
  assert.equal(mpwEngineReady(gate({ engine: "grok" })), false);
});

test("MPW gate: it cannot be switched on without an account, can always be switched off, and a run with it on and no account is blocked", () => {
  const none = { codex: false, claude: false, grok: false };
  assert.equal(mpwToggleLocked(gate({ enabled: false, connected: none })), true, "turning it on is locked");
  assert.equal(mpwToggleLocked(gate({ enabled: true, connected: none })), false, "turning it off never is");
  assert.equal(mpwToggleLocked(gate({ enabled: false })), false);
  assert.equal(mpwRunBlocked(gate({ connected: none })), true);
  assert.equal(mpwRunBlocked(gate()), false);
  assert.equal(mpwRunBlocked(gate({ enabled: false, connected: none })), false, "MPW off: nothing to block");
  assert.equal(mpwRunBlocked(gate({ connected: none, statusKnown: false })), false, "before the server has answered, nothing is said");
});

const signedOut = { status: "auth_required" as const };
/** Only the Gemini and Vertex entries are read; the rest of the key status is not what the gate looks at. */
const keys = (gemini: boolean): OnboardingGateInput["keyStatus"] => ({ gemini: { configured: gemini }, vertex: { configured: false } }) as unknown as OnboardingGateInput["keyStatus"];
const gateInput = (over: Partial<OnboardingGateInput> = {}): OnboardingGateInput => ({
  dismissed: false, hiddenForNow: false, settingsOpen: false, oauth: signedOut, grok: { status: "offline" }, keyStatus: keys(false), ...over,
});

test("first-run welcome shows only when every account is signed out and everything has been read", () => {
  assert.equal(onboardingOpenOf(gateInput()), true);
  assert.equal(onboardingOpenOf(gateInput({ oauth: { status: "offline" }, grok: { status: "error" } })), true);
  for (const [name, over] of Object.entries({
    skipped: { dismissed: true }, "hidden for now": { hiddenForNow: true }, "settings open": { settingsOpen: true },
    "ChatGPT connected": { oauth: { status: "ready" } }, "Grok connected": { grok: { status: "ready" } },
    "Gemini key set": { keyStatus: keys(true) },
    "account service still starting": { oauth: { status: "starting" } },
    "ChatGPT not read yet": { oauth: null }, "Grok not read yet": { grok: null }, "keys not read yet": { keyStatus: null },
  } as Record<string, Partial<OnboardingGateInput>>)) assert.equal(onboardingOpenOf(gateInput(over)), false, name);
});

test("the focus request survives until the block it names takes it, and a block never takes another's", () => {
  const focus = useSettingsFocus.getState();
  focus.request("plan");
  assert.equal(useSettingsFocus.getState().take("connections"), false, "the connections block does not take the plan request");
  assert.equal(useSettingsFocus.getState().target, "plan");
  assert.equal(useSettingsFocus.getState().take("plan"), true);
  assert.equal(useSettingsFocus.getState().target, null);
  assert.equal(useSettingsFocus.getState().take("plan"), false, "taken once");
});

test("focus moves to the asked-for block once, and an unmounted block leaves the request for the render that mounts it", () => {
  const element = () => { const calls = { focus: 0, scroll: 0 }; return { calls, focus() { calls.focus += 1; }, scrollIntoView() { calls.scroll += 1; } }; };
  const connections = element(), plan = element();
  useSettingsFocus.getState().request("connections");
  assert.equal(focusIfAsked("connections", null), false, "not mounted yet: nothing happens");
  assert.equal(useSettingsFocus.getState().target, "connections", "and the request is kept");
  assert.equal(focusIfAsked("plan", plan), false, "another block does not take it");
  assert.equal(plan.calls.focus, 0);
  assert.equal(focusIfAsked("connections", connections), true);
  assert.deepEqual(connections.calls, { focus: 1, scroll: 1 });
  assert.equal(focusIfAsked("connections", connections), false, "used up");
  assert.equal(connections.calls.focus, 1);
});

test("a failed KIE task in the job record is a credit-billed refusal; a job without one is not marked", async () => {
  await withJobTrackingUi(async ({ runtime }) => {
    const job = (meta: Record<string, unknown>) => ({ requestId: "r1", startedAt: 1, status: "error" as const, errorCode: "MODERATION_REFUSED", meta });
    const kie = runtime.terminalJobError(job({ kie: { taskId: "t1", state: "failed" } })) as { billing?: string };
    assert.equal(kie.billing, "credits");
    assert.equal((runtime.terminalJobError(job({})) as { billing?: string }).billing, undefined);
    assert.equal((runtime.terminalJobError(job({ kie: { taskId: "t1", state: "bogus" } })) as { billing?: string }).billing, undefined, "not a task state the app knows");
  });
});

test("the server's 402 for a credit reservation is mapped to the same shortfall guidance, with no price and no balance in it", async () => {
  await withJobTrackingUi(async ({ runtime }) => {
    assert.deepEqual(runtime.errorCodes.CREDIT_INSUFFICIENT_BALANCE, { surface: "toast", toastKey: "toast.creditInsufficient" });
    const resolved = runtime.resolveErrorSpec(Object.assign(new Error("CREDIT_INSUFFICIENT_BALANCE"), { code: "CREDIT_INSUFFICIENT_BALANCE", status: 402 }));
    assert.equal(resolved.code, "CREDIT_INSUFFICIENT_BALANCE");
    assert.equal(runtime.nodeRetryAction("CREDIT_INSUFFICIENT_BALANCE"), "fix-input", "nothing to retry on the node");
    assert.equal(runtime.refusalMessageKey("CREDIT_INSUFFICIENT_BALANCE"), "toast.creditInsufficient", "the node card shows the app's wording, not the server's");
  });
});

function recorder() {
  const log: Array<{ code: string; fallbackMessage?: string | undefined }> = [];
  return { log, store: {
    showToast() { log.push({ code: "toast" }); },
    showErrorCard(code: string, params?: { fallbackMessage?: string }) { log.push({ code, fallbackMessage: params?.fallbackMessage }); },
  } };
}

test("a policy refusal of a request that spent credits gets the one policy line; the same refusal on an own-account request does not", async () => {
  await withJobTrackingUi(async ({ runtime }) => {
    runtime.useAppStore.setState({ locale: "ko" });
    const line = "정책에 걸리는 요청은 크레딧이 불필요하게 소모될 수 있습니다.";
    for (const code of ["MODERATION_REFUSED", "SAFETY_REFUSAL"]) {
      const credits = recorder();
      runtime.handleError(Object.assign(new Error("blocked by policy"), { code, billing: "credits" }), credits.store as never);
      assert.equal(credits.log.length, 1);
      assert.equal(credits.log[0]!.code, code);
      assert.ok((credits.log[0]!.fallbackMessage ?? "").endsWith(line), `${code}: the line closes the card text`);

      for (const billing of ["subscription", "dev", undefined]) {
        const own = recorder();
        runtime.handleError(Object.assign(new Error("blocked by policy"), { code, ...(billing ? { billing } : {}) }), own.store as never);
        assert.doesNotMatch(own.log[0]!.fallbackMessage ?? "", /크레딧/, `${code} with ${billing ?? "no billing"}: no policy line`);
      }
    }
    // Other failures of a credit request are not policy refusals and do not get the line.
    const network = recorder();
    runtime.handleError(Object.assign(new Error("fetch failed"), { code: "NETWORK_FAILED", billing: "credits" }), network.store as never);
    assert.doesNotMatch(network.log[0]!.fallbackMessage ?? "", /정책에 걸리는/);
  });
});
