/**
 * Lane cooldown through the real classic route (lib/engine/classic/runAttempts.ts + lib/laneCooldown.ts): once an account's image
 * lane answers 429, a render that would send is refused unsent as LANE_COOLDOWN, for as long as the answer said and no longer.
 * The ChatGPT account is named by the session file in the harness's config dir, the clock is a fake, and every count is taken at the fake upstream.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteCase, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";
import { imagesJson } from "./_oauthNativeFixture.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const REQUEST = { provider: "oauth", prompt: "a harbour at dusk", quality: "low", size: "1024x1024", moderation: "low",
  mode: "direct", model: "gpt-6-luna", format: "png", webSearchEnabled: false, sizeNudge: false };
const PER_MIN = "Rate limit reached for gpt-image-2-codex on input-images per min: Limit 4000, Used 4000, Requested 3.";
const USAGE_CAP = "The usage limit has been reached";

const rejection = (message: string, type: string, headers: Record<string, string> = {}, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ error: { message, type, code: type, ...extra } }), {
    status: 429, headers: { "content-type": "application/json", ...headers },
  });

if (executionTestProcess(import.meta.url)) describe("lane cooldown after a 429", { concurrency: false }, () => {
  let harness: RouteHarness;
  let codex: typeof import("../lib/codexBackend/index.ts");
  let chatgpt: typeof import("../lib/chatgptAuth.ts");
  let cooldown: typeof import("../lib/laneCooldown.ts");
  let db: typeof import("../lib/db.ts");
  let ledger: typeof import("../lib/engine/ledger.ts");
  let now = 1_000_000;
  let job = 0;
  before(async () => {
    harness = await openRouteHarness();
    codex = await import("../lib/codexBackend/index.ts");
    chatgpt = await import("../lib/chatgptAuth.ts");
    cooldown = await import("../lib/laneCooldown.ts");
    db = await import("../lib/db.ts");
    ledger = await import("../lib/engine/ledger.ts");
  });
  after(async () => {
    cooldown?.resetLaneCooldownForTests();
    await harness?.close();
  });
  beforeEach(() => {
    now = 1_000_000;
    cooldown.resetLaneCooldownForTests(() => now);
    codex.setCodexSessionStoreForTests(null);
    signIn("acct-a");
  });

  /** The user's ChatGPT login: a session file that names the account (the token is opaque, so it never counts as expiring). */
  const signIn = (accountId: string) => writeFileSync(chatgpt.chatgptAuthFilePath(), JSON.stringify({
    auth_mode: "chatgpt", tokens: { access_token: "fixture-token", refresh_token: "fixture-refresh", account_id: accountId } }), { mode: 0o600 });

  const run = (upstream: (call: UpstreamCall) => Response | Promise<Response>, body: (f: RouteCase) => Promise<void>) =>
    harness.run("classic", { context: { oauthTransport: "native" }, upstream }, body);
  /** One user action: the same wish under a new request id (the same id would only replay the first answer). */
  const generate = async (f: RouteCase, extra: Record<string, unknown> = {}) => {
    const response = await f.postTo("/api/generate", { ...REQUEST, ...extra, requestId: `cooldown-job-${++job}` });
    await f.waitSettled();
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const posts = (f: RouteCase) => f.calls.filter((call) => call.url.endsWith("/images/generations")).length;

  it("a 429 with Retry-After: 30 stops the rest of its job, the account's next job, and not another account", async () => {
    await run(() => rejection(PER_MIN, "rate_limit_exceeded", { "retry-after": "30" }), async (f) => {
      const first = await generate(f, { n: 3 });
      assert.equal(first.status, 429);
      assert.equal(posts(f), 1, "the renders after the first 429 are not sent");
      const second = await generate(f);
      assert.equal(second.status, 429);
      assert.equal(second.body.code, "LANE_COOLDOWN");
      assert.equal(second.body.retryAfterMs, 30_000);
      assert.equal(posts(f), 1, "the same account's next job sends nothing");
      // A refused render sent nothing, so the ledger holds it as a definite failure (not an unknown that may have been billed).
      assert.equal(ledger.attemptOfJobRequest(db.getDb(), `cooldown-job-${job}`)?.attempt?.status, "failed");
      signIn("acct-b");
      await generate(f);
      assert.equal(posts(f), 2, "another account is not held");
    });
  });

  it("the account is sent to again once the clock passes the wait", async () => {
    await run(() => rejection(PER_MIN, "rate_limit_exceeded", { "retry-after": "30" }), async (f) => {
      await generate(f);
      now += 29_000;
      const early = await generate(f);
      assert.equal(early.body.code, "LANE_COOLDOWN");
      assert.equal(early.body.retryAfterMs, 1_000);
      assert.equal(posts(f), 1);
      now += 1_000;
      await generate(f);
      assert.equal(posts(f), 2);
    });
  });

  it("failed-image retry observes the account cooldown without another render", async () => {
    await run(() => rejection(PER_MIN, "rate_limit_exceeded", { "retry-after": "30" }), async (f) => {
      await generate(f);
      const source = ledger.getRunByJobRequestId(db.getDb(), `cooldown-job-${job}`);
      assert.ok(source);
      const response = await f.postTo(`/api/runs/${source.id}/retry-failed`, {
        ...REQUEST, requestId: `cooldown-retry-${++job}`, idempotencyKey: `cooldown-retry-${job}`,
      });
      await f.waitSettled();
      assert.equal(response.status, 429);
      assert.equal((await response.json()).code, "LANE_COOLDOWN");
      assert.equal(posts(f), 1);
    });
  });

  it("a login change (the Codex caches reset) clears the lane's cooldown", async () => {
    await run(() => rejection(PER_MIN, "rate_limit_exceeded", { "retry-after": "30" }), async (f) => {
      await generate(f);
      assert.equal((await generate(f)).body.code, "LANE_COOLDOWN");
      codex.resetCodexCaches();
      await generate(f);
      assert.equal(posts(f), 2, "a cleared lane is sent to at once");
    });
  });

  it("a usage cap that names no reset stops its own job's remaining renders only", async () => {
    await run(() => rejection(USAGE_CAP, "usage_limit_reached"), async (f) => {
      const first = await generate(f, { n: 3 });
      assert.equal(first.status, 429);
      assert.equal(posts(f), 1);
      const second = await generate(f);
      assert.equal(second.body.code, "OAUTH_RATE_LIMITED", "the next job is sent, and answered by the provider");
      assert.equal(posts(f), 2);
    });
  });

  it("a lane that lets the first render through still sends the other renders of the job", async () => {
    await run(() => imagesJson(PNG), async (f) => {
      const result = await generate(f, { n: 3 });
      assert.equal(result.status, 200);
      assert.equal(posts(f), 3);
    });
  });

  /** The Grok lanes plan with a chat call first, then render; the render answers 429 with Retry-After: 30. */
  const grokLimited = (call: UpstreamCall) => call.url.endsWith("/chat/completions")
    ? Response.json({ choices: [{ message: { tool_calls: [{ type: "function", function: { name: "generate_image", arguments: JSON.stringify({ prompt: "planned" }) } }] } }] })
    : new Response(JSON.stringify({ error: "Too many requests" }), { status: 429, headers: { "content-type": "application/json", "retry-after": "30" } });
  const grokPosts = (f: RouteCase) => f.calls.filter((call) => call.url.endsWith("/images/generations")).length;
  const grokGenerate = async (f: RouteCase, provider: string) => {
    const response = await f.postTo("/api/generate", { provider, prompt: "grok cooldown", model: "grok-imagine-image", n: 1, webSearchEnabled: false,
      requestId: `cooldown-job-${++job}` });
    await f.waitSettled();
    return response.json() as Promise<Record<string, unknown>>;
  };

  it("the Grok API lane is told apart by its key", async () => {
    await harness.run("classic", { context: { xaiApiKey: "xai-key-one" }, upstream: grokLimited }, async (f) => {
      assert.equal((await grokGenerate(f, "grok-api")).code, "GROK_RATE_LIMITED");
      assert.equal((await grokGenerate(f, "grok-api")).code, "LANE_COOLDOWN");
      assert.equal(grokPosts(f), 1);
      f.ctx.xaiApiKey = "xai-key-two";
      assert.equal((await grokGenerate(f, "grok-api")).code, "GROK_RATE_LIMITED");
      assert.equal(grokPosts(f), 2);
    });
    assert.match(cooldown.laneCooldownKey("grok-api", cooldown.apiKeyIdentity("xai-key-one")), /^grok-api:[0-9a-f]{12}$/);
  });

  it("the Grok session lane is told apart by the xAI account id", async () => {
    await harness.run("classic", { upstream: grokLimited }, async (f) => {
      const login = (accountId: string) => writeFileSync(join(f.ctx.grokAuthConfigDir!, "grok-auth.json"), JSON.stringify({
        accessToken: "grok-fixture-token", refreshToken: "grok-fixture-refresh", expiresAt: Date.now() + 3_600_000, accountId,
        tokenEndpoint: "https://auth.x.ai/oauth2/token" }));
      login("xai-acct-1");
      assert.equal((await grokGenerate(f, "grok")).code, "GROK_RATE_LIMITED");
      assert.equal((await grokGenerate(f, "grok")).code, "LANE_COOLDOWN");
      assert.equal(grokPosts(f), 1);
      login("xai-acct-2");
      assert.equal((await grokGenerate(f, "grok")).code, "GROK_RATE_LIMITED");
      assert.equal(grokPosts(f), 2);
    });
  });

  it("a usage cap that names its reset holds the account until then", async () => {
    await run(() => rejection(USAGE_CAP, "usage_limit_reached", {}, { resets_in_seconds: 3600 }), async (f) => {
      await generate(f);
      now += 3_599_000;
      assert.equal((await generate(f)).body.code, "LANE_COOLDOWN");
      assert.equal(posts(f), 1);
      now += 1_000;
      await generate(f);
      assert.equal(posts(f), 2);
    });
  });
});
