import assert from "node:assert/strict";
import test from "node:test";
import { createAccountLoginClient, type AccountLoginState } from "../ui/src/lib/accountLoginClient.ts";

/**
 * One account login as the connection card runs it, against a fake server: start, wait for the approval, and why it ended when it
 * did not work. The card draws the state; these cases are the rules behind it.
 */

const SESSION = "0123456789abcdef0123456789abcdef";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function harness(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const states: AccountLoginState[] = [];
  const calls: Array<{ url: string; method: string }> = [];
  const opened: string[] = [];
  let completed = 0;
  const client = createAccountLoginClient("codex", (state) => states.push(state), {
    request: async (url, init) => { calls.push({ url, method: init?.method ?? "GET" }); return handler(url, init); },
    openUrl: (url) => opened.push(url),
    timers: { set: () => 0, clear: () => undefined }, // these cases call poll() themselves; the loop has its own tests (account-login-button)
    onComplete: () => { completed++; },
  });
  return { client, states, calls, opened, completed: () => completed };
}

test("starting opens the approval page, shows the device code, and waits; approval completes it once", async () => {
  const polls = [{ status: "pending" }, { status: "complete" }];
  const h = harness((url) => url.endsWith("/api/auth/switch")
    ? json({ sessionId: SESSION, userCode: "ABCD-1234", verificationUrl: "https://auth.openai.com/codex/device", flow: "device" })
    : json(polls.shift()));
  await h.client.start("device");
  assert.deepEqual(h.client.state, { phase: "waiting", sessionId: SESSION, flow: "device", userCode: "ABCD-1234", verificationUrl: "https://auth.openai.com/codex/device" });
  assert.deepEqual(h.opened, ["https://auth.openai.com/codex/device"]);
  await h.client.poll();
  assert.equal(h.client.state.phase, "waiting", "not approved yet");
  await h.client.poll();
  assert.equal(h.client.state.phase, "complete");
  assert.equal(h.completed(), 1);
  await h.client.poll();
  assert.equal(h.completed(), 1, "a finished login is not asked about again");
  assert.deepEqual(h.calls.map((call) => call.method), ["POST", "GET", "GET"]);
});

test("a login that cannot start says why, as a code the screen has words for", async () => {
  const h = harness(() => json({ error: "ChatGPT device authorization request failed: HTTP 404. Device code login may be disabled", code: "LOGIN_DEVICE_DISABLED" }, 502));
  await h.client.start("device");
  assert.deepEqual(h.client.state, { phase: "error", code: "LOGIN_DEVICE_DISABLED" });
  assert.deepEqual(h.opened, []);
  const unknown = harness(() => json({ error: "weird", code: "SOMETHING_NEW" }, 502));
  await unknown.client.start("browser");
  assert.deepEqual(unknown.client.state, { phase: "error", code: "LOGIN_FAILED" }, "a code the screen does not know is the plain failure, never printed");
});

test("a login that ends on the server is shown with its reason; an expired one is 'the time ran out'", async () => {
  const answers: unknown[] = [{ status: "error", code: "LOGIN_DENIED" }, { status: "expired" }];
  const h = harness((url) => url.endsWith("/api/auth/switch") ? json({ sessionId: SESSION, verificationUrl: "https://x/y" }) : json(answers.shift()));
  await h.client.start("browser");
  await h.client.poll();
  assert.deepEqual(h.client.state, { phase: "error", code: "LOGIN_DENIED" });
  await h.client.start("browser");
  await h.client.poll();
  assert.deepEqual(h.client.state, { phase: "error", code: "LOGIN_EXPIRED" });
});

test("an unreachable server is a network failure; one failed poll is not a verdict on the login", async () => {
  const down = harness(() => { throw new TypeError("fetch failed"); });
  await down.client.start("device");
  assert.deepEqual(down.client.state, { phase: "error", code: "LOGIN_NETWORK" });
  let polls = 0;
  const flaky = harness((url) => {
    if (url.endsWith("/api/auth/switch")) return json({ sessionId: SESSION, verificationUrl: "https://x/y", userCode: "C" });
    if (polls++ === 0) throw new TypeError("fetch failed");
    return json({ status: "complete" });
  });
  await flaky.client.start("device");
  await flaky.client.poll();
  assert.equal(flaky.client.state.phase, "waiting");
  await flaky.client.poll();
  assert.equal(flaky.client.state.phase, "complete");
});

test("cancelling ends the server login and drops an answer that arrives afterwards", async () => {
  let release!: (response: Response) => void;
  const late = new Promise<Response>((resolve) => { release = resolve; });
  const h = harness((url, init) => {
    if (url.endsWith("/api/auth/switch")) return json({ sessionId: SESSION, verificationUrl: "https://x/y", userCode: "C" });
    return init?.method === "DELETE" ? json({ status: "expired" }) : late;
  });
  await h.client.start("device");
  const pending = h.client.poll();
  await h.client.cancel();
  assert.equal(h.client.state.phase, "idle");
  assert.deepEqual(h.calls.filter((call) => call.method === "DELETE").map((call) => call.url), [`/api/auth/switch/${SESSION}`]);
  release(json({ status: "complete" }));
  await pending;
  assert.equal(h.client.state.phase, "idle", "a late 'complete' of a cancelled login does not connect the card");
  assert.equal(h.completed(), 0);
});

test("a second start while one is starting is ignored, and a disposed client says nothing", async () => {
  let starts = 0;
  const h = harness(async () => { starts++; return json({ sessionId: SESSION, verificationUrl: "https://x/y" }); });
  const first = h.client.start("device");
  await h.client.start("device");
  await first;
  assert.equal(starts, 1);
  h.client.dispose();
  const before = h.states.length;
  await h.client.start("device");
  assert.equal(h.states.length, before);
});

test("being logged out of the LAN studio while starting leaves the card on its button, not stuck on 'starting'", async () => {
  const h = harness(() => { throw Object.assign(new Error("lan"), { code: "LAN_TOKEN_REQUIRED" }); });
  await h.client.start("device");
  assert.equal(h.client.state.phase, "idle");
});
