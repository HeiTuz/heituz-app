/**
 * The Grok account path end to end against a fake backend (P7), the same story as chatgpt-account-flow.test.ts: connect with a device
 * login, generate, a token that expires, a login the account refuses, logging in again, generating again, and what each failure of the
 * image request comes to for the user and for the ledger.
 *
 * The real device login, the real credential store, the real Grok lane and the real classic route run; auth.x.ai and api.x.ai are one
 * fake `upstream` function and the credential file lives in the harness's temp HOME. Nothing reaches a real service.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openRouteHarness, type RouteHarness, type UpstreamCall } from "./_executionRouteHarness.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const ARTIFACT = "https://fixture.invalid/grok.png";
const AUTH = "https://auth.x.ai";
const REQUEST = { provider: "grok", prompt: "a harbour at dusk", quality: "medium", size: "1024x1024", moderation: "low",
  mode: "direct", model: "grok-imagine-image", format: "png", webSearchEnabled: false, sizeNudge: false };

/** The account service: what the device login and a refresh get back. A test changes `grant` to change the answer. */
interface Account {
  grant: () => Record<string, unknown> | Response;
  refreshes: number;
}

function accountService(account: Account) {
  return (call: UpstreamCall): Response => {
    const url = new URL(call.url);
    if (url.pathname.endsWith("/.well-known/openid-configuration")) {
      return Response.json({ authorization_endpoint: `${AUTH}/oauth2/authorize`, token_endpoint: `${AUTH}/oauth2/token`, device_authorization_endpoint: `${AUTH}/oauth2/device/code` });
    }
    if (url.pathname.endsWith("/device/code")) return Response.json({ device_code: "dev-1", user_code: "WXYZ-1234", verification_uri: `${AUTH}/device`, expires_in: 600, interval: 5 });
    if (!url.pathname.endsWith("/oauth2/token")) return new Response("unexpected", { status: 500 });
    if (call.body.includes("grant_type=refresh_token")) account.refreshes++;
    const granted = account.grant();
    return granted instanceof Response ? granted : Response.json(granted);
  };
}

if (executionTestProcess(import.meta.url)) describe("Grok account: connect, generate, expire, log in again", { concurrency: false }, () => {
  let harness: RouteHarness;
  let xai: typeof import("../lib/xaiAuth.ts");
  let deviceLogin: typeof import("../lib/xaiDeviceLogin.ts");
  let authStatus: typeof import("../lib/authStatus.ts");
  let account: Account;
  let imageCalls: UpstreamCall[];
  let planCalls: UpstreamCall[];

  before(async () => {
    harness = await openRouteHarness();
    xai = await import("../lib/xaiAuth.ts");
    deviceLogin = await import("../lib/xaiDeviceLogin.ts");
    authStatus = await import("../lib/authStatus.ts");
  });
  after(async () => { await harness?.close(); });

  type Fixture = Parameters<Parameters<RouteHarness["run"]>[2]>[0];
  const bearerOf = (call: UpstreamCall) => (call.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  const grant = (name: string, extra: Record<string, unknown> = {}) => ({ access_token: `access-${name}`, refresh_token: `refresh-${name}`, expires_in: 3600, ...extra });

  /** The user pressing generate; a new request id each time (the same one would only replay the first answer). */
  let sequence = 0;
  const generate = (f: Fixture, options: Record<string, unknown> = {}) => f.postTo("/api/generate", { ...REQUEST, ...options, requestId: `grok-flow-${++sequence}` });

  function backend(options: { valid: () => string; images?: (call: UpstreamCall) => Response | Promise<Response> }) {
    const service = accountService(account);
    return (call: UpstreamCall): Response | Promise<Response> => {
      const url = new URL(call.url);
      if (url.hostname === "auth.x.ai") return service(call);
      if (call.method === "GET" && call.url === ARTIFACT) return new Response(Buffer.from(PNG, "base64"), { headers: { "content-type": "image/png" } });
      // The Grok lane plans the prompt first (a chat completion with the same bearer), then renders.
      if (url.hostname === "api.x.ai" && url.pathname.endsWith("/chat/completions")) {
        planCalls.push(call);
        return bearerOf(call) === options.valid()
          ? Response.json({ choices: [{ message: { tool_calls: [{ type: "function", function: { name: "generate_image", arguments: JSON.stringify({ prompt: "planned harbour" }) } }] } }] })
          : Response.json({ error: { message: "invalid token" } }, { status: 401 });
      }
      if (url.hostname === "api.x.ai" && url.pathname.endsWith("/images/generations")) {
        imageCalls.push(call);
        if (options.images) return options.images(call);
        return bearerOf(call) === options.valid()
          ? Response.json({ data: [{ url: ARTIFACT }], usage: { cost_in_usd_ticks: 1 } })
          : Response.json({ error: { message: "invalid token" } }, { status: 401 });
      }
      return new Response("unexpected", { status: 404 });
    };
  }

  /** A fresh run for one user: the account is empty and the real device login connects it. */
  async function start(f: Fixture, firstGrant: Record<string, unknown>): Promise<void> {
    xai.__resetGrokAuthStateForTest();
    xai.clearGrokCredentials(f.ctx.grokAuthConfigDir);
    imageCalls = [];
    planCalls = [];
    account.grant = () => firstGrant;
    await deviceLogin.runXaiDeviceLogin({ configDir: f.ctx.grokAuthConfigDir, sleep: async () => {}, onUserCode: () => {} });
  }
  const credsOf = (f: Fixture) => JSON.parse(readFileSync(xai.grokAuthFilePath(f.ctx.grokAuthConfigDir), "utf8")) as Record<string, unknown>;
  const patchCreds = (f: Fixture, patch: Record<string, unknown>) =>
    writeFileSync(xai.grokAuthFilePath(f.ctx.grokAuthConfigDir), JSON.stringify({ ...credsOf(f), ...patch }));
  const run = (valid: () => string, body: (f: Fixture) => Promise<void>, images?: (call: UpstreamCall) => Response | Promise<Response>) => {
    account = { grant: () => grant("unset"), refreshes: 0 };
    return harness.run("classic", { upstream: (call) => backend({ valid, ...(images ? { images } : {}) })(call) }, body);
  };

  it("connecting writes a session the app reports as healthy, and the first image is made with that account's token", async () => {
    await run(() => "access-first", async (f) => {
      await start(f, grant("first"));
      assert.equal(authStatus.grokAuthStatus(xai.loadGrokCredentials(f.ctx.grokAuthConfigDir)).health, "healthy");
      const response = await generate(f);
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.deepEqual(imageCalls.map(bearerOf), ["access-first"]);
    });
  });

  it("a token that has expired is renewed before the request, once, and the new tokens are stored", async () => {
    await run(() => "access-renewed", async (f) => {
      await start(f, grant("first"));
      account.grant = () => grant("renewed");
      patchCreds(f, { expiresAt: Date.now() - 1000 });
      assert.equal((await generate(f)).status, 200);
      await f.waitSettled();
      assert.equal(account.refreshes, 1);
      assert.deepEqual(imageCalls.map(bearerOf), ["access-renewed"]);
      assert.equal(credsOf(f).refreshToken, "refresh-renewed");
    });
  });

  it("a token the backend turns away is renewed once and the same request is sent again: a refused request cost nothing", async () => {
    let valid = "access-stale";
    await run(() => valid, async (f) => {
      await start(f, grant("stale"));
      account.grant = () => grant("fresh");
      valid = "access-fresh";
      assert.equal((await generate(f)).status, 200);
      await f.waitSettled();
      assert.deepEqual(imageCalls.map(bearerOf), ["access-stale", "access-fresh"]);
      assert.equal(account.refreshes, 1);
    });
  });

  it("a WKE 403 rejected before processing refreshes once inside the existing ledger attempt", async () => {
    await run(() => "access-stale", async (f) => {
      await start(f, grant("stale"));
      account.grant = () => grant("fresh");
      const response = await generate(f);
      assert.equal(response.status, 200);
      await f.waitSettled();
      assert.deepEqual(imageCalls.map(bearerOf), ["access-stale", "access-fresh"]);
      assert.equal(account.refreshes, 1);
      const { getDb } = await import("../lib/db.ts");
      const count = getDb().prepare("SELECT count(*) AS n FROM attempts").get() as { n: number };
      assert.equal(count.n, 1, "the refresh/replay belongs to the original attempt");
    }, (call) => bearerOf(call) === "access-stale"
      ? Response.json({ error: { message: "The caller does not have permission [WKE=unauthenticated: stale token]" } }, { status: 403 })
      : Response.json({ data: [{ url: ARTIFACT }] }));
  });

  it("when the account refuses the refresh token for good, nothing is sent, the failure is 'login required' and definite, and a new login works at once", async () => {
    await run(() => "access-second", async (f) => {
      await start(f, grant("first"));
      patchCreds(f, { expiresAt: Date.now() - 1000 });
      account.grant = () => Response.json({ error: "invalid_grant" }, { status: 400 });
      const refused = await generate(f);
      const failure = await refused.json() as { code: string; outcome?: string };
      assert.equal(refused.status, 401);
      assert.equal(failure.code, "GROK_AUTH_REQUIRED");
      assert.equal(failure.outcome, undefined, "definite: nothing for the ledger to hold");
      await f.waitSettled();
      assert.equal(imageCalls.length, 0, "no image request was sent with a token the account would not renew");
      assert.equal(account.refreshes, 1);
      const again = await generate(f);
      assert.equal(again.status, 401, "the refused refresh token is not tried again for a while");
      await f.waitSettled();
      assert.equal(account.refreshes, 1, "and that second request did not ask the account again either");
      const verdict = authStatus.grokAuthStatus(xai.loadGrokCredentials(f.ctx.grokAuthConfigDir));
      assert.equal(verdict.refreshable, true);
      // Logging in again puts a different refresh token in the file: it is used immediately, not after the memory of the old refusal fades.
      account.grant = () => grant("second");
      await deviceLogin.runXaiDeviceLogin({ configDir: f.ctx.grokAuthConfigDir, sleep: async () => {}, onUserCode: () => {} });
      const works = await generate(f);
      assert.equal(works.status, 200);
      await f.waitSettled();
      assert.deepEqual(imageCalls.map(bearerOf), ["access-second"]);
    });
  });

  it("with no session at all the failure is 'login required' too, and disconnecting really removes the session", async () => {
    await run(() => "never", async (f) => {
      await start(f, grant("first"));
      xai.clearGrokCredentials(f.ctx.grokAuthConfigDir);
      xai.__resetGrokAuthStateForTest();
      assert.equal(authStatus.grokAuthStatus(xai.loadGrokCredentials(f.ctx.grokAuthConfigDir)).loggedIn, false);
      const response = await generate(f);
      assert.equal(response.status, 401);
      assert.equal(((await response.json()) as { code: string }).code, "GROK_AUTH_REQUIRED");
      await f.waitSettled();
      assert.equal(imageCalls.length, 0);
    });
  });

  it("a 403 during token renewal is denied access, while an edge mitigation is a temporary failure", async () => {
    for (const [headers, status, code] of [
      [{}, 403, "GROK_AUTH_ACCESS_DENIED"],
      [{ "x-vercel-mitigated": "challenge" }, 502, "GROK_AUTH_REFRESH_FAILED"],
    ] as const) {
      await run(() => "never", async (f) => {
        await start(f, grant("first"));
        patchCreds(f, { expiresAt: Date.now() - 1000 });
        account.grant = () => Response.json({ error: "forbidden" }, { status: 403, headers });
        const response = await generate(f);
        assert.equal(response.status, status);
        assert.equal(((await response.json()) as { code: string }).code, code);
        await f.waitSettled();
        assert.equal(imageCalls.length, 0);
      });
    }
  });

  describe("what each failure of the image request comes to (I1: an uncertain result is never sent again by itself)", () => {
    const cases: Array<{ name: string; respond: (call: UpstreamCall) => Response; status: number; code: string; outcome: "unknown" | "failed" }> = [
      { name: "a 503 from the backend", respond: () => Response.json({ error: { message: "unavailable" } }, { status: 503 }), status: 502, code: "GROK_UPSTREAM_ERROR", outcome: "unknown" },
      { name: "a 408 request timeout", respond: () => new Response("timeout", { status: 408 }), status: 502, code: "GROK_UPSTREAM_ERROR", outcome: "unknown" },
      { name: "a 403: the account may not use the service", respond: () => Response.json({ error: "forbidden" }, { status: 403 }), status: 502, code: "GROK_ACCESS_DENIED", outcome: "failed" },
      { name: "a 403: no active subscription", respond: () => Response.json({ error: "You do not have an active grok subscription" }, { status: 403 }), status: 502, code: "GROK_SUBSCRIPTION_REQUIRED", outcome: "failed" },
      { name: "a 403: usage exhausted", respond: () => Response.json({ error: "Grok is out of available resources" }, { status: 403 }), status: 502, code: "GROK_USAGE_EXHAUSTED", outcome: "failed" },
      { name: "the usage limit of the account (429)", respond: () => Response.json({ error: { message: "usage limit reached" } }, { status: 429 }), status: 429, code: "GROK_RATE_LIMITED", outcome: "failed" },
    ];
    for (const row of cases) {
      it(`${row.name}: one request, ${row.outcome === "unknown" ? "result unknown and held" : "refused and free"}, code ${row.code}`, async () => {
        await run(() => "access-first", async (f) => {
          await start(f, grant("first"));
          const response = await generate(f);
          const failure = await response.json() as { code: string; outcome?: string };
          assert.equal(response.status, row.status);
          assert.equal(failure.code, row.code);
          assert.equal(failure.outcome === "unknown", row.outcome === "unknown", `outcome ${failure.outcome}`);
          await f.waitSettled();
          assert.equal(imageCalls.length, 1, "the backend was asked once: nothing resubmits on its own");
          if (row.outcome === "unknown") {
            const second = await generate(f);
            assert.equal(second.status, 409, "the same wish is refused while the first result is not known");
            await f.waitSettled();
            assert.equal(imageCalls.length, 1);
          }
        }, row.respond);
      });
    }
  });

  it("a 429 carries Retry-After through the classic response without resending the image request", async () => {
    await run(() => "access-first", async (f) => {
      await start(f, grant("first"));
      const response = await generate(f);
      const failure = await response.json() as { code: string; retryAfterMs?: number };
      assert.equal(response.status, 429);
      assert.equal(failure.code, "GROK_RATE_LIMITED");
      assert.equal(failure.retryAfterMs, 120_000);
      await f.waitSettled();
      assert.equal(imageCalls.length, 1);
    }, () => Response.json({ error: "usage limit reached" }, { status: 429, headers: { "retry-after": "120" } }));
  });

  it("the image request sends the current version, 1.5k and Imagine 2.0 quality", async () => {
    await run(() => "access-first", async (f) => {
      await start(f, grant("first"));
      assert.equal((await generate(f, { model: "grok-imagine-image-2.0", quality: "medium", size: "grok:3:2:1.5k" })).status, 200);
      await f.waitSettled();
      const sent = JSON.parse(imageCalls[0]!.body) as { model: string; quality: string; resolution: string; aspect_ratio: string };
      assert.deepEqual([sent.model, sent.quality, sent.resolution, sent.aspect_ratio],
        ["grok-imagine-image-2.0", "medium", "1.5k", "3:2"]);
      assert.equal(imageCalls[0]!.headers.get("user-agent"), `HeiTuz/${f.ctx.packageVersion}`);
    });
  });

  it("a moderation refusal (400 or fixture response flag) is definite and never downloads an image", async () => {
    for (const respond of [
      () => Response.json({ error: { message: "image blocked by moderation" } }, { status: 400 }),
      () => Response.json({ data: [], respect_moderation: false }),
    ]) {
      await run(() => "access-first", async (f) => {
        await start(f, grant("first"));
        const response = await generate(f);
        const failure = await response.json() as { code: string; errorClass?: string; outcome?: string };
        assert.equal(response.status, 422);
        assert.equal(failure.code, "GROK_IMAGE_MODERATION_BLOCKED");
        assert.equal(failure.errorClass, "CONTENT_REJECTED");
        assert.equal(failure.outcome, undefined);
        await f.waitSettled();
        assert.equal(imageCalls.length, 1);
      }, respond);
    }
  });

  it("a moderation flag beside an image URL does not discard the delivered result", async () => {
    await run(() => "access-first", async (f) => {
      await start(f, grant("first"));
      assert.equal((await generate(f)).status, 200);
      await f.waitSettled();
      assert.equal(imageCalls.length, 1);
    }, () => Response.json({ data: [{ url: ARTIFACT }], respect_moderation: false }));
  });
});
