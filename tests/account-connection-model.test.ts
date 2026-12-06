import assert from "node:assert/strict";
import test from "node:test";
import { accountViewsOf, chatgptViewOf, grokViewOf, withUsageLimit } from "../ui/src/lib/accountConnection.ts";
import { subscriptionConnectionOf, laneConnectionOf } from "../ui/src/lib/subscriptionConnection.ts";
import { statusOfConnection } from "./_homeStatus.ts";
import { homeAccountStateOf } from "../ui/src/lib/homeAccountState.ts";
import { accountErrorKindOf } from "../ui/src/lib/accountErrors.ts";
import { resolveErrorSpec } from "../ui/src/lib/errorCodes.ts";
import { defaultLoginFlow } from "../ui/src/lib/accountLoginClient.ts";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The state of the connected accounts is one function (ui/src/lib/accountConnection.ts); the settings card, the home screen and the
 * create form's model list all read it. These cases are the words each server answer comes to, and the proof that the three
 * screens' views of it cannot differ.
 */

const auth = (health: string, extra: Record<string, unknown> = {}) => ({ provider: "gpt", loggedIn: health === "healthy" || health === "warning", health, refreshable: true, ...extra }) as never;

test("ChatGPT: ready is connected; a refused session is 'expired'; no session is 'not connected'; an outage is 'unavailable'; unread is unknown", () => {
  assert.deepEqual(chatgptViewOf({ status: "ready", auth: auth("healthy", { email: "a@b.c", plan: "plus" }) }), { id: "chatgpt", status: "connected", problem: null, email: "a@b.c", plan: "plus" });
  assert.deepEqual([chatgptViewOf({ status: "auth_required", auth: auth("reauth_required", { reason: "proxy_rejected_session" }) }).status, chatgptViewOf({ status: "auth_required", auth: auth("reauth_required") }).problem], ["expired", "expired"]);
  const none = chatgptViewOf({ status: "auth_required", auth: auth("not_logged_in") });
  assert.deepEqual([none.status, none.problem], ["not_connected", "login_required"]);
  assert.deepEqual([chatgptViewOf({ status: "auth_required" }).status, chatgptViewOf({ status: "auth_required" }).problem], ["not_connected", "login_required"], "an answer without the session verdict still asks to connect");
  const outage = chatgptViewOf({ status: "offline", auth: auth("healthy") });
  assert.deepEqual([outage.status, outage.problem], ["unavailable", "temporary"]);
  assert.equal(chatgptViewOf({ status: "offline", auth: auth("not_logged_in") }).status, "not_connected", "offline with no session on disk is still 'not connected'");
  for (const unread of [null, { status: "starting" as const }]) assert.deepEqual([chatgptViewOf(unread).status, chatgptViewOf(unread).problem], ["unknown", null]);
});

test("Grok: ready is connected; 'log in' with a stored session is 'expired', without one 'not connected'; a timeout or a refresh that could not run is 'unavailable'", () => {
  assert.equal(grokViewOf({ status: "ready" }).status, "connected");
  const refused = grokViewOf({ status: "offline", reason: "login_required", auth: auth("healthy") });
  assert.deepEqual([refused.status, refused.problem], ["expired", "expired"]);
  assert.equal(grokViewOf({ status: "offline", reason: "login_required", auth: auth("reauth_required") }).status, "expired", "a session that cannot be refreshed any more is also a login that ended");
  const none = grokViewOf({ status: "offline", reason: "login_required", auth: auth("not_logged_in") });
  assert.deepEqual([none.status, none.problem], ["not_connected", "login_required"]);
  assert.equal(grokViewOf({ status: "offline", reason: "login_required" }).status, "not_connected", "no verdict at all: nothing is claimed beyond 'log in'");
  for (const status of [{ status: "offline" as const }, { status: "offline" as const, reason: "timeout" }, { status: "error" as const, reason: "HTTP 502" }, { status: "no_image_model" as const }]) {
    const view = grokViewOf(status);
    assert.deepEqual([view.status, view.problem], ["unavailable", "temporary"], JSON.stringify(status));
  }
  assert.equal(grokViewOf(null).status, "unknown");
  assert.equal(grokViewOf({ status: "error", reason: "access_denied" }).problem, "access_denied");
  assert.equal(accountViewsOf({ status: "ready" }, { status: "ready" }).grok.status, "connected");
  assert.equal(accountViewsOf(null, { status: "offline", reason: "login_required", auth: undefined }).grok.status, "not_connected");
});

test("a usage window at 100% marks a connected account as at its limit and leaves every other account alone", () => {
  const connected = chatgptViewOf({ status: "ready" });
  assert.equal(withUsageLimit(connected, [{ percent: 40 }, { percent: 100 }]).problem, "limit_reached");
  assert.equal(withUsageLimit(connected, [{ percent: 99 }]).problem, null);
  assert.equal(withUsageLimit(connected, undefined).problem, null);
  const expired = chatgptViewOf({ status: "auth_required", auth: auth("reauth_required") });
  assert.equal(withUsageLimit(expired, [{ percent: 100 }]).problem, "expired", "an old usage reading does not hide that the login ended");
});

test("home and the model list tell the same story as the settings card: an ended login is asked to log in again, not to connect", () => {
  const oauth = { status: "auth_required" as const, auth: auth("reauth_required") };
  const grok = { status: "offline" as const, reason: "login_required", auth: auth("not_logged_in") };
  assert.deepEqual(subscriptionConnectionOf(oauth, grok), { state: "disconnected", expired: ["ChatGPT"] });
  const home = (connection: ReturnType<typeof subscriptionConnectionOf>) => homeAccountStateOf(statusOfConnection(connection), connection);
  assert.deepEqual(home(subscriptionConnectionOf(oauth, grok)), { kind: "connect", expired: ["ChatGPT"] });
  assert.deepEqual(home(subscriptionConnectionOf({ status: "auth_required" }, grok)), { kind: "connect" }, "nothing ever connected stays the plain connect card");
  assert.equal(laneConnectionOf("oauth", oauth, grok), "disconnected");
  assert.equal(laneConnectionOf("grok", oauth, grok), "disconnected");
  assert.deepEqual(subscriptionConnectionOf({ status: "ready" }, grok), { state: "connected", lanes: ["Codex"] });
  // The same two answers, the same words, whichever screen asks.
  const views = accountViewsOf(oauth, grok);
  assert.deepEqual([views.chatgpt.status, views.grok.status], ["expired", "not_connected"]);
});

test("a generation failure of a connected account is one of four kinds, from the code the server gave it", () => {
  const kinds: Array<[string, string]> = [
    ["AUTH_CHATGPT_REQUIRED", "login_required"], ["GROK_AUTH_REQUIRED", "login_required"],
    ["AUTH_CHATGPT_EXPIRED", "expired"], ["GROK_AUTH_FAILED", "expired"],
    ["OAUTH_RATE_LIMITED", "limit_reached"], ["GROK_RATE_LIMITED", "limit_reached"], ["GROK_USAGE_EXHAUSTED", "limit_reached"],
    ["OAUTH_UNAVAILABLE", "temporary"], ["GROK_AUTH_REFRESH_FAILED", "temporary"],
  ];
  for (const [code, kind] of kinds) assert.equal(accountErrorKindOf({ code }), kind, code);
  assert.equal(accountErrorKindOf({ code: "UNKNOWN", rawCode: "GROK_RATE_LIMITED" }), "limit_reached", "the provider's own code in rawCode counts when the top-level code is a wrapper");
  for (const code of ["UPSTREAM_5XX", "INVALID_REQUEST", "NAI_RATE_LIMITED", "MODERATION_REFUSED", undefined]) assert.equal(accountErrorKindOf({ code }), null, String(code));
});

test("each kind is its own card in the user's words, with the server's English sentence left out", () => {
  const cards: Array<[string, string, string]> = [
    ["AUTH_CHATGPT_REQUIRED", "ACCOUNT_LOGIN_REQUIRED", "errorCard.accountLoginRequired"],
    ["AUTH_CHATGPT_EXPIRED", "ACCOUNT_EXPIRED", "errorCard.accountExpired"],
    ["GROK_AUTH_REQUIRED", "ACCOUNT_LOGIN_REQUIRED", "errorCard.accountLoginRequired"],
    ["OAUTH_RATE_LIMITED", "ACCOUNT_LIMIT_REACHED", "errorCard.accountLimit"],
    ["GROK_RATE_LIMITED", "ACCOUNT_LIMIT_REACHED", "errorCard.accountLimit"],
    ["OAUTH_UNAVAILABLE", "ACCOUNT_TEMPORARY", "errorCard.accountTemporary"],
  ];
  for (const [serverCode, code, cardKey] of cards) {
    // The server also tags some of these with an errorClass; the account card wins over the generic class card.
    const resolved = resolveErrorSpec(Object.assign(new Error("ChatGPT sign-in has expired. Log in again in Settings > Account."), { code: serverCode, errorClass: "AUTH_EXPIRED", status: 401 }));
    assert.deepEqual([resolved.code, resolved.spec.cardKey, resolved.message], [code, cardKey, ""], serverCode);
  }
  assert.equal(resolveErrorSpec({ code: "AUTH_CHATGPT_EXPIRED" }).spec.cta, "reauth", "the expired and login-required cards open the account settings");
  assert.equal(resolveErrorSpec({ code: "OAUTH_RATE_LIMITED" }).spec.cta, "reauth", "so does the usage limit: switching account is the way out");
  assert.deepEqual([resolveErrorSpec({ code: "GROK_USAGE_EXHAUSTED" }).code, resolveErrorSpec({ code: "GROK_SUBSCRIPTION_REQUIRED", errorClass: "BILLING_REQUIRED" }).spec.cardKey],
    ["ACCOUNT_LIMIT_REACHED", "errorCard.grokSubscriptionRequired"]);
});

test("a result that may exist is still 'unknown', even when the failure came from the account", () => {
  const resolved = resolveErrorSpec(Object.assign(new Error("lost"), { code: "NETWORK_FAILED", outcome: "unknown" }));
  assert.equal(resolved.code, "JOB_TRACKING_TIMEOUT");
});

test("the ChatGPT browser login needs this browser to be on the machine that runs the app; Grok always uses a device code", () => {
  assert.equal(defaultLoginFlow("codex", "localhost"), "browser");
  assert.equal(defaultLoginFlow("codex", "127.0.0.1"), "browser");
  assert.equal(defaultLoginFlow("codex", "[::1]"), "browser");
  assert.equal(defaultLoginFlow("codex", "studio.lan"), "device");
  assert.equal(defaultLoginFlow("grok", "localhost"), "device");
});

test("a failure that says the login ended makes every screen read the account again; a usage limit does not", async () => {
  const { handleError } = await loadUiModule<{ handleError: (error: unknown, store: object) => unknown }>('export { handleError } from "./ui/src/lib/errorHandler.ts";');
  const events: string[] = [];
  (globalThis as { window?: unknown }).window = { dispatchEvent: (event: Event) => { events.push(event.type); return true; } };
  try {
    const store = { showToast() {}, showErrorCard() {} };
    handleError(Object.assign(new Error("x"), { code: "AUTH_CHATGPT_EXPIRED" }), store);
    handleError(Object.assign(new Error("x"), { code: "GROK_AUTH_REQUIRED" }), store);
    handleError(Object.assign(new Error("x"), { code: "OAUTH_RATE_LIMITED" }), store);
    handleError(Object.assign(new Error("x"), { code: "INVALID_REQUEST" }), store);
    assert.deepEqual(events, ["imggen2.oauth-changed", "imggen2.oauth-changed"]);
  } finally { delete (globalThis as { window?: unknown }).window; }
});

test("the account-limit card displays a valid Retry-After hint and never displays the provider response", async () => {
  const { handleError } = await loadUiModule<{ handleError: (error: unknown, store: object) => unknown }>('export { handleError } from "./ui/src/lib/errorHandler.ts";');
  const { t } = await loadUiModule<{ t: (key: string, vars?: Record<string, number>) => string }>('export { t } from "./ui/src/i18n/index.ts";');
  const messages: string[] = [];
  const store = { showToast() {}, showErrorCard(_code: string, params: { fallbackMessage: string }) { messages.push(params.fallbackMessage); } };
  handleError(Object.assign(new Error("upstream private text"), { code: "GROK_RATE_LIMITED", retryAfterMs: 90_000 }), store);
  assert.equal(messages[0], t("errorCard.accountLimitRetryAfter", { minutes: 2 }));
  handleError(Object.assign(new Error("upstream private text"), { code: "GROK_RATE_LIMITED", retryAfterMs: -1 }), store);
  assert.equal(messages[1], "");
});

test("a 403 is its own kind: the login is fine, so the card does not tell the user to log in again", () => {
  for (const code of ["OAUTH_ACCESS_DENIED", "GROK_ACCESS_DENIED", "GROK_AUTH_ACCESS_DENIED"]) {
    assert.equal(accountErrorKindOf({ code }), "access_denied", code);
    const resolved = resolveErrorSpec(Object.assign(new Error("denied"), { code, errorClass: "AUTH_INVALID", status: 403 }));
    assert.deepEqual([resolved.code, resolved.spec.cardKey, resolved.spec.cta], ["ACCOUNT_ACCESS_DENIED", "errorCard.accountAccessDenied", "dismiss"], code);
  }
  assert.equal(accountErrorKindOf({ code: "GROK_AUTH_FAILED" }), "expired", "only the 401 stays 'log in again'");
});
