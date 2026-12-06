/**
 * The ChatGPT account path end to end against a fake backend (P7): connect, generate, a token that expires, a login that is
 * refused, logging in again, generating again - and what each kind of failure comes to for the user and for the ledger.
 *
 * The real login flow, the real session store, the real Codex client and the real classic route run; the account service
 * (auth.openai.com) and the Codex backend are one fake `upstream` function. Nothing reaches a real service, no real credential
 * file is read (the session lives in the harness's temp config dir), and nothing waits on a clock: the login's sleep is a no-op
 * and every assertion follows the request that was or was not sent.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";
import { imagesJson } from "./_oauthNativeFixture.ts";

const NS = "https://api.openai.com/auth";
const jwt = (payload: Record<string, unknown>) => {
  const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${enc({ alg: "none" })}.${enc(payload)}.sig`;
};
const FUTURE = 2_000_000_000;
const token = (name: string, exp = FUTURE) => jwt({ exp, name, [NS]: { chatgpt_account_id: "acct-1" } });
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const REQUEST = { provider: "oauth", prompt: "a harbour at dusk", quality: "low", size: "1024x1024", moderation: "low",
  mode: "direct", model: "gpt-6-luna", format: "png", webSearchEnabled: false, sizeNudge: false };

/** The account service: what the device login and a refresh get back. A test changes `grant` to change the answer. */
interface Account {
  /** Tokens the next login or refresh hands out. */
  grant: () => { access_token: string; refresh_token: string; id_token: string } | Response;
  refreshes: number;
  logins: number;
}

function newAccount(): Account {
  const account: Account = { grant: () => ({ access_token: token("granted"), refresh_token: "rt-granted", id_token: token("id") }), refreshes: 0, logins: 0 };
  return account;
}

/** Answers the two auth.openai.com endpoints the device login uses, plus the shared token endpoint (login exchange and refresh). */
function accountService(account: Account) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/deviceauth/usercode")) return Response.json({ device_auth_id: "dev-1", user_code: "ABCD-1234", interval: 1 });
    if (url.endsWith("/deviceauth/token")) return Response.json({ authorization_code: "code-1", code_verifier: "verifier-1" });
    if (!url.endsWith("/oauth/token")) return new Response("unexpected", { status: 500 });
    const body = String(init?.body ?? "");
    const refreshing = body.includes("refresh_token");
    if (refreshing) account.refreshes++; else account.logins++;
    const granted = account.grant();
    return granted instanceof Response ? granted : Response.json(granted);
  };
}

if (executionTestProcess(import.meta.url)) describe("ChatGPT account: connect, generate, expire, log in again", { concurrency: false }, () => {
  let harness: RouteHarness;
  let chatgpt: typeof import("../lib/chatgptAuth.ts");
  let login: typeof import("../lib/chatgptLogin.ts");
  let codex: typeof import("../lib/codexBackend/index.ts");
  let authStatus: typeof import("../lib/authStatus.ts");
  let account: Account;
  let imageCalls: UpstreamCall[];

  before(async () => {
    harness = await openRouteHarness();
    chatgpt = await import("../lib/chatgptAuth.ts");
    login = await import("../lib/chatgptLogin.ts");
    codex = await import("../lib/codexBackend/index.ts");
    authStatus = await import("../lib/authStatus.ts");
    // The model roster is read at a pinned client version, so no registry lookup is made.
    (await import("../config.ts")).config.oauth.codexClientVersion = "0.157.0";
  });
  after(async () => { await harness?.close(); });

  /** One logged-in user: the session store starts empty, then a real device login writes the session. */
  async function connect(grant?: Account["grant"]): Promise<void> {
    codex.setCodexSessionStoreForTests(null);
    chatgpt.clearChatgptCredentials();
    account = newAccount();
    if (grant) account.grant = grant;
    imageCalls = [];
    await login.runChatgptLogin({ flow: "device", fetchImpl: accountService(account) as typeof fetch, sleep: async () => {}, onPrompt: () => {} });
  }

  const bearerOf = (call: UpstreamCall) => (call.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  const sessionFile = () => JSON.parse(readFileSync(chatgpt.chatgptAuthFilePath(), "utf8")) as { tokens: Record<string, string> };
  const rewriteSession = (patch: Record<string, string>) => {
    const file = sessionFile();
    writeFileSync(chatgpt.chatgptAuthFilePath(), JSON.stringify({ ...file, tokens: { ...file.tokens, ...patch } }));
  };

  /** The fake backend: the account service, and an images endpoint that wants `valid` as its bearer. */
  function backend(options: { valid: () => string | null; images?: (call: UpstreamCall) => Response | Promise<Response> }) {
    const service = accountService(account);
    return async (call: UpstreamCall): Promise<Response> => {
      if (new URL(call.url).hostname === "auth.openai.com") return service(call.url, { method: call.method, body: call.body });
      if (new URL(call.url).pathname.endsWith("/images/generations")) {
        imageCalls.push(call);
        if (options.images) return options.images(call);
        return bearerOf(call) === options.valid()
          ? imagesJson(PNG)
          : Response.json({ error: { message: "Provided authentication token is expired. Please try signing in again." } }, { status: 401 });
      }
      return new Response("unexpected", { status: 404 });
    };
  }

  /** The user pressing generate again: the same wish under a new request id (the same id would only replay the first answer). */
  const again = (f: Parameters<Parameters<RouteHarness["run"]>[2]>[0], id: string) => f.postTo("/api/generate", { ...REQUEST, requestId: id });

  const run = (upstream: (call: UpstreamCall) => Response | Promise<Response>, body: (f: Parameters<Parameters<RouteHarness["run"]>[2]>[0]) => Promise<void>) =>
    harness.run("classic", { context: { oauthTransport: "native" }, upstream }, body);

  it("connecting writes a session the app reports as healthy, and the first image is made with that account's token", async () => {
    await connect(() => ({ access_token: token("first"), refresh_token: "rt-first", id_token: token("id") }));
    const session = chatgpt.resolveChatgptSession();
    assert.equal(session?.source, "imggen2");
    assert.equal(authStatus.gptAuthStatus(session).health, "healthy");
    await run(backend({ valid: () => token("first") }), async (f) => {
      const response = await f.post(REQUEST);
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.deepEqual(imageCalls.map(bearerOf), [token("first")]);
    });
  });

  it("a token that has expired is renewed with the refresh token before the request, once, and the new tokens are stored", async () => {
    await connect(() => ({ access_token: token("renewed"), refresh_token: "rt-renewed", id_token: token("id") }));
    account.refreshes = 0;
    rewriteSession({ access_token: token("old", 1) });
    await run(backend({ valid: () => token("renewed") }), async (f) => {
      const response = await f.post(REQUEST);
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.equal(account.refreshes, 1);
      assert.deepEqual(imageCalls.map(bearerOf), [token("renewed")], "the first image request already carries the renewed token");
    });
    assert.equal(sessionFile().tokens.refresh_token, "rt-renewed");
  });

  it("a token the backend turns away is renewed once and the same request is sent again: a refused request cost nothing", async () => {
    let valid = token("stale");
    await connect(() => ({ access_token: token("fresh"), refresh_token: "rt-fresh", id_token: token("id") }));
    rewriteSession({ access_token: token("stale") });
    await run(backend({ valid: () => valid }), async (f) => {
      valid = token("fresh");
      const response = await f.post(REQUEST);
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.deepEqual(imageCalls.map(bearerOf), [token("stale"), token("fresh")]);
      assert.equal(account.refreshes, 1);
    });
  });

  it("when the account refuses the refresh token, nothing is sent, the failure is 'expired' and definite, and the status asks for a new login", async () => {
    await connect();
    account.refreshes = 0;
    rewriteSession({ access_token: token("old", 1) });
    account.grant = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    await run(backend({ valid: () => "never" }), async (f) => {
      const response = await f.post(REQUEST);
      const failure = await response.json() as { code: string; state: string; error: string };
      assert.equal(response.status, 401);
      assert.equal(failure.code, "AUTH_CHATGPT_EXPIRED");
      assert.equal(failure.state, undefined, "the ledger has no attempt to hold: the request never left");
      assert.doesNotMatch(failure.error, /heituz (gpt )?(login|setup)/, "no terminal command for a desktop user");
      await f.waitSettled();
      assert.equal(imageCalls.length, 0, "no image request was sent with a token the account would not renew");
      assert.equal(account.refreshes, 1, "and the refusal is not retried in a loop");
    });
    const verdict = authStatus.gptAuthStatus(chatgpt.resolveChatgptSession(), { proxyStatus: "auth_required" });
    assert.deepEqual([verdict.health, verdict.reason, verdict.loggedIn], ["reauth_required", "proxy_rejected_session", false]);
  });

  it("with no session at all the failure is 'login required', also definite and sent nowhere", async () => {
    codex.setCodexSessionStoreForTests(null);
    chatgpt.clearChatgptCredentials();
    imageCalls = [];
    account = newAccount();
    await run(backend({ valid: () => "never" }), async (f) => {
      const response = await f.post(REQUEST);
      assert.equal(response.status, 401);
      assert.equal(((await response.json()) as { code: string }).code, "AUTH_CHATGPT_REQUIRED");
      await f.waitSettled();
      assert.equal(imageCalls.length, 0);
    });
  });

  it("logging in again after a refused renewal makes the next request work with the new account token", async () => {
    await connect();
    rewriteSession({ access_token: token("old", 1) });
    account.grant = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    await run(backend({ valid: () => token("second") }), async (f) => {
      assert.equal((await f.post(REQUEST)).status, 401);
      await f.waitSettled();
      account.grant = () => ({ access_token: token("second"), refresh_token: "rt-second", id_token: token("id") });
      await login.runChatgptLogin({ flow: "device", fetchImpl: accountService(account) as typeof fetch, sleep: async () => {}, onPrompt: () => {} });
      const response = await again(f, "after-login");
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.deepEqual(imageCalls.map(bearerOf), [token("second")], "the refused request sent nothing; the retry used the new login");
    });
    assert.equal(authStatus.gptAuthStatus(chatgpt.resolveChatgptSession()).health, "healthy");
  });

  it("an account service that cannot be reached is 'temporarily unavailable', not 'log in again': the token still valid is used, an expired one is not sent", async () => {
    await connect();
    account.grant = () => new Response("busy", { status: 503 });
    const soon = token("soon-expired", Math.floor(Date.now() / 1000) + 30);
    rewriteSession({ access_token: soon });
    await run(backend({ valid: () => soon }), async (f) => {
      assert.equal((await f.post(REQUEST)).status, 200, "30 seconds of life left: the renewal is not needed to make this request");
      await f.waitSettled();
    });
    rewriteSession({ access_token: token("dead", 1) });
    imageCalls = [];
    await run(backend({ valid: () => "never" }), async (f) => {
      const response = await f.post(REQUEST);
      const failure = await response.json() as { code: string };
      assert.equal(response.status, 503);
      assert.equal(failure.code, "OAUTH_UNAVAILABLE");
      await f.waitSettled();
      assert.equal(imageCalls.length, 0);
    });
  });

  it("a session the account revoked while its token is still valid by the clock reads as 'login ended', not as an outage, in the status the screens poll", async () => {
    await connect();
    account.grant = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    const revoked = backend({ valid: () => "never" });
    await run(async (call) => (new URL(call.url).pathname.endsWith("/models") ? Response.json({ error: { message: "token revoked" } }, { status: 401 }) : revoked(call)), async (f) => {
      const answer = await codex.oauthFetch(f.ctx, "/v1/models", { method: "GET" });
      assert.equal(answer.status, 401, "the route turns this into auth_required");
      assert.equal(((await answer.json()) as { error: { code: string } }).error.code, "OAUTH_SESSION_EXPIRED");
    });
    const verdict = authStatus.gptAuthStatus(chatgpt.resolveChatgptSession(), { proxyStatus: "auth_required" });
    assert.equal(verdict.health, "reauth_required");
  });

  it("a 403 on the roster is 'access denied', not 'log in again': the status does not call the login ended", async () => {
    await connect();
    const base = backend({ valid: () => "never" });
    await run(async (call) => (new URL(call.url).pathname.endsWith("/models") ? Response.json({ error: { message: "forbidden" } }, { status: 403 }) : base(call)), async (f) => {
      const answer = await codex.oauthFetch(f.ctx, "/v1/models", { method: "GET" });
      assert.equal(answer.status, 403, "the status route reads anything but a 401 as 'cannot confirm', not 'auth required'");
      assert.equal(((await answer.json()) as { error: { code: string } }).error.code, "OAUTH_ACCESS_DENIED");
    });
    assert.equal(authStatus.gptAuthStatus(chatgpt.resolveChatgptSession()).health, "healthy");
  });

  describe("what each failure of the image request comes to (I1: an uncertain result is never sent again by itself)", () => {
    const cases: Array<{ name: string; respond: (call: UpstreamCall) => Response | Promise<Response>; status: number; code: string; outcome: "unknown" | "failed"; errorClass?: string }> = [
      { name: "a 503 from the backend", respond: () => Response.json({ error: { message: "bad gateway" } }, { status: 503 }), status: 503, code: "UPSTREAM_5XX", outcome: "unknown" },
      { name: "a 500 from the backend", respond: () => new Response("oops", { status: 500 }), status: 500, code: "UPSTREAM_5XX", outcome: "unknown" },
      { name: "a 408 request timeout", respond: () => new Response("timeout", { status: 408 }), status: 408, code: "OAUTH_IMAGE_TIMEOUT", outcome: "unknown" },
      { name: "a connection that drops while the answer is coming in", respond: () => new Response(new ReadableStream({ start(controller) { controller.error(Object.assign(new TypeError("terminated"), { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) })); } }), { status: 200 }), status: 502, code: "NETWORK_FAILED", outcome: "unknown" },
      // A 4xx that does not say "I looked at the request and refused it" is not a refusal: 425, 418 and 499 say nothing about what was done.
      ...[499, 425, 418].flatMap((status) => [
        { name: `a ${status} with a JSON error body`, respond: () => Response.json({ error: { message: "some edge said so" } }, { status }), status, code: "UNKNOWN", outcome: "unknown" as const },
        { name: `a ${status} with no body`, respond: () => new Response("", { status }), status, code: "UNKNOWN", outcome: "unknown" as const },
      ]),
      { name: "the usage limit of the account (429 usage_limit_reached)", respond: () => Response.json({ error: { message: "You have hit your usage limit. Try again in 5 hours.", code: "usage_limit_reached" } }, { status: 429 }), status: 429, code: "OAUTH_RATE_LIMITED", outcome: "failed" },
      { name: "the per-minute bucket (429 with a short wait)", respond: () => Response.json({ error: { message: "Rate limit reached for images per min. Try again in 0.001s" } }, { status: 429 }), status: 429, code: "OAUTH_RATE_LIMITED", outcome: "failed" },
      // The chosen model is turned away: a refusal before any work (failed, free), named as such, and not swapped for another model.
      { name: "a 400 that says the model is not supported", respond: () => Response.json({ error: { message: "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account." } }, { status: 400 }), status: 400, code: "OAUTH_MODEL_UNAVAILABLE", outcome: "failed", errorClass: "MODEL_UNAVAILABLE" },
      { name: "a 404 model_not_found", respond: () => Response.json({ error: { message: "Not found.", code: "model_not_found" } }, { status: 404 }), status: 404, code: "OAUTH_MODEL_UNAVAILABLE", outcome: "failed", errorClass: "MODEL_UNAVAILABLE" },
      { name: "a 400 about a parameter of the model is still an invalid request", respond: () => Response.json({ error: { message: "Unsupported parameter: 'quality' is not supported with this model.", code: "unsupported_parameter" } }, { status: 400 }), status: 400, code: "INVALID_REQUEST", outcome: "failed" },
      { name: "a 429 with no body", respond: () => new Response("", { status: 429 }), status: 429, code: "OAUTH_RATE_LIMITED", outcome: "failed" },
    ];
    for (const row of cases) {
      it(`${row.name}: one request, ${row.outcome === "unknown" ? "result unknown and held" : "refused and free"}, code ${row.code}`, async () => {
        await connect();
        await run(backend({ valid: () => token("granted"), images: row.respond }), async (f) => {
          const response = await f.post(REQUEST);
          const failure = await response.json() as { code: string; outcome?: string; state?: string; errorClass?: string };
          assert.equal(response.status, row.status);
          assert.equal(failure.code, row.code);
          assert.equal(failure.errorClass, row.errorClass, "the class the app shows the failure under");
          assert.equal(failure.outcome === "unknown", row.outcome === "unknown", `outcome ${failure.outcome}`);
          await f.waitSettled();
          assert.equal(imageCalls.length, 1, "the backend was asked once: nothing resubmits on its own");
          if (row.outcome === "unknown") {
            const second = await again(f, "second-try");
            assert.equal(second.status, 409, "the same wish is refused while the first result is not known");
            await f.waitSettled();
            assert.equal(imageCalls.length, 1, "and that refusal sent nothing");
          }
        });
      });
    }
  });

  it("I2: when the library cannot take the image the account produced, the received bytes are in the recovery folder and the backend was asked once", { skip: process.platform === "win32" }, async () => {
    await connect();
    await run(backend({ valid: () => token("granted") }), async (f) => {
      chmodSync(f.generatedDir, 0o500);
      try {
        const response = await f.post(REQUEST);
        const failure = await response.json() as { outcome?: string; attemptId?: string };
        await f.waitSettled();
        assert.equal(failure.outcome, "unknown", "paid for and not in the library yet");
        assert.match(failure.attemptId ?? "", /^att_/);
        const manifest = join(f.ctx.config.storage.configDir, "recovery", failure.attemptId!, "manifest.json");
        assert.equal(existsSync(manifest), true, "the received image is safe in the recovery folder");
        assert.deepEqual(readdirSync(f.generatedDir), []);
        assert.equal(imageCalls.length, 1);
      } finally { chmodSync(f.generatedDir, 0o700); }
    });
  });
});
