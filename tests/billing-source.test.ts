import { describe, it, afterEach } from "node:test";
import assert from "node:assert";
import express from "express";
import { request } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHealthRoutes } from "../routes/health.ts";
import {
  WEEKLY_CREDITS_CLIENT_VERSION,
  fetchGrokBilling,
  inspectGrokWeeklyEligibility,
  parseGrokCreditsResponse,
} from "../routes/quota.ts";
import type { RouteRuntimeContext } from "../lib/runtimeContext.ts";
import { saveGrokCredentials, type GrokCredentials } from "../lib/xaiAuth.ts";

const originalFetch = globalThis.fetch;

function makeCtx(overrides: Partial<RouteRuntimeContext> = {}): RouteRuntimeContext {
  return {
    hasApiKey: false,
    apiKey: null,
    apiKeySource: "none",
    oauthPort: 10531,
    oauthUrl: "http://127.0.0.1:10531",
    packageVersion: "0.0.0-test",
    startedAt: 1,
    config: {
      oauth: { statusTimeoutMs: 50 },
    },
    ...overrides,
  };
}

type GetJsonResult = { status: number | undefined; body: Record<string, unknown> };

async function getJson(app, path): Promise<GetJsonResult> {
  const server = await new Promise<import("node:http").Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const port = (server.address() as import("node:net").AddressInfo).port;
  try {
    return await new Promise<GetJsonResult>((resolve, reject) => {
      const req = request(
        { hostname: "127.0.0.1", port, path, method: "GET", agent: false },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            body += chunk;
          });
          res.on("end", () => {
            resolve({ status: res.statusCode, body: JSON.parse(body) as Record<string, unknown> });
          });
        },
      );
      req.on("error", reject);
      req.end();
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("/api/billing apiKeySource", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("reports none when no API key is configured", async () => {
    const app = express();
    registerHealthRoutes(app, makeCtx());

    const res = await getJson(app, "/api/billing");

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.body, {
      oauth: true,
      apiKeyValid: false,
      apiKeySource: "none",
    });
  });

  it("reports env when the key came from OPENAI_API_KEY", async () => {
    globalThis.fetch = (async (url) => ({
      ok: String(url).includes("/v1/models"),
      json: async () => ({}),
    })) as unknown as typeof fetch;
    const app = express();
    registerHealthRoutes(app, makeCtx({
      hasApiKey: true,
      apiKey: "test",
      apiKeySource: "env",
    }));

    const res = await getJson(app, "/api/billing");

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.apiKeySource, "env");
    assert.strictEqual(res.body.apiKeyValid, true);
  });

  it("reports config when the key came from config.json", async () => {
    globalThis.fetch = (async (url) => ({
      ok: String(url).includes("/v1/models"),
      json: async () => ({}),
    })) as unknown as typeof fetch;
    const app = express();
    registerHealthRoutes(app, makeCtx({
      hasApiKey: true,
      apiKey: "test",
      apiKeySource: "config",
    }));

    const res = await getJson(app, "/api/billing");

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.apiKeySource, "config");
    assert.strictEqual(res.body.apiKeyValid, true);
  });
});

const TOKEN_URL = "https://auth.x.ai/oauth2/token";
const WEEKLY_BODY = {
  config: {
    creditUsagePercent: 57,
    currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2026-07-19T13:05:52.277209+00:00" },
  },
};
const CLI_FILE_VERSION = "0.0.1-cli-file";
const MONTHLY_BODY = {
  config: { monthlyLimit: { val: 10_000 }, used: { val: 2_500 }, billingPeriodEnd: "2026-08-01T00:00:00Z" },
};

/** A fake HOME holding the Grok CLI's own files (never read for credentials) next to HeiTuz's config dir. */
function makeSandbox(prefix: string) {
  const homeDir = mkdtempSync(join(tmpdir(), prefix));
  const configDir = join(homeDir, "app-config");
  const grokDir = join(homeDir, ".grok");
  mkdirSync(grokDir, { recursive: true });
  // The Grok CLI's login: an eligible xAI entry that must stay unread, whatever else is true.
  const cliAuth = JSON.stringify({
    "https://auth.x.ai::client": {
      key: "cli-token",
      auth_mode: "oidc",
      oidc_issuer: "https://auth.x.ai",
      user_id: "cli-user",
      email: "cli@example.test",
    },
  });
  writeFileSync(join(grokDir, "auth.json"), cliAuth);
  // The CLI's version file names a version the app must NOT use: the header version is the app's own constant (plan section 9 item 28).
  writeFileSync(join(grokDir, "version.json"), JSON.stringify({ version: CLI_FILE_VERSION }));
  return {
    homeDir,
    configDir,
    cliAuthUntouched: () => assert.strictEqual(readFileSync(join(grokDir, "auth.json"), "utf8"), cliAuth, "the Grok CLI's file stays byte for byte"),
    saveApp: (creds: Partial<GrokCredentials> = {}) => saveGrokCredentials({
      accessToken: "app-token",
      refreshToken: "app-refresh",
      expiresAt: Date.now() + 3_600_000,
      tokenEndpoint: TOKEN_URL,
      accountId: "app-user",
      email: "app@example.test",
      ...creds,
    }, configDir),
    cleanup: () => rmSync(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}

describe("Grok weekly credits quota", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("parses the real nested weekly envelope and proto3 omitted zero", () => {
    const end = "2026-07-19T13:05:52.277209+00:00";
    assert.deepStrictEqual(parseGrokCreditsResponse({
      config: {
        creditUsagePercent: 57,
        currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end },
      },
    }), { percent: 57, periodEnd: end });
    assert.deepStrictEqual(parseGrokCreditsResponse({
      config: { currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end } },
    }), { percent: 0, periodEnd: end });
    assert.strictEqual(parseGrokCreditsResponse({
      config: { creditUsagePercent: 57, currentPeriod: { type: "USAGE_PERIOD_TYPE_MONTHLY", end } },
    }), null);
  });

  it("uses the app's own Grok session and sends source-parity weekly headers", async () => {
    const box = makeSandbox("imggen2-grok-weekly-");
    try {
      box.saveApp();
      const seen: Array<{ url: string; headers: Headers }> = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        seen.push({ url: String(input), headers: new Headers(init?.headers) });
        return Response.json(WEEKLY_BODY);
      }) as typeof fetch;

      assert.deepStrictEqual(inspectGrokWeeklyEligibility(box.configDir), {
        eligible: true,
        reason: "ok",
        candidateCount: 1,
        clientVersion: WEEKLY_CREDITS_CLIENT_VERSION,
      });
      const result = await fetchGrokBilling(box.configDir);
      assert.deepStrictEqual(result.account, { email: "app@example.test", plan: "SuperGrok" });
      assert.deepStrictEqual(result.windows, [{
        label: "weekly",
        percent: 57,
        resetsAt: "2026-07-19T13:05:52.277209+00:00",
      }]);
      assert.strictEqual(result.billing, undefined);
      assert.strictEqual(seen.length, 1);
      assert.match(seen[0]!.url, /\/v1\/billing\?format=credits$/);
      assert.strictEqual(seen[0]!.headers.get("authorization"), "Bearer app-token");
      assert.strictEqual(seen[0]!.headers.get("x-xai-token-auth"), "xai-grok-cli");
      assert.strictEqual(seen[0]!.headers.get("x-authenticateresponse"), "authenticate-response");
      assert.strictEqual(seen[0]!.headers.get("x-userid"), "app-user");
      assert.strictEqual(seen[0]!.headers.get("x-grok-client-version"), WEEKLY_CREDITS_CLIENT_VERSION);
      assert.notStrictEqual(WEEKLY_CREDITS_CLIENT_VERSION, CLI_FILE_VERSION);
      assert.strictEqual(seen[0]!.headers.get("x-grok-client-mode"), "headless");
      box.cliAuthUntouched();
    } finally {
      box.cleanup();
    }
  });

  it("with a login only in the Grok CLI's ~/.grok the usage card is not connected and nothing is asked", async () => {
    const box = makeSandbox("imggen2-grok-cli-only-");
    try {
      const seen: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        seen.push(String(input));
        throw new Error(`unexpected fetch: ${String(input)}`);
      }) as typeof fetch;

      assert.deepStrictEqual(await fetchGrokBilling(box.configDir), { provider: "grok", authenticated: false, windows: [] });
      const preflight = inspectGrokWeeklyEligibility(box.configDir);
      assert.deepStrictEqual([preflight.eligible, preflight.reason, preflight.candidateCount], [false, "no-auth", 0]);
      assert.deepStrictEqual(seen, []);
      box.cliAuthUntouched();
    } finally {
      box.cleanup();
    }
  });

  it("refreshes an expired app token and asks with the refreshed one", async () => {
    const box = makeSandbox("imggen2-grok-refresh-");
    try {
      box.saveApp({ accessToken: "app-old", expiresAt: Date.now() - 60_000 });
      const seen: Array<{ url: string; bearer: string | null }> = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        seen.push({ url, bearer: new Headers(init?.headers).get("authorization") });
        if (url === TOKEN_URL) return Response.json({ access_token: "app-new", refresh_token: "app-refresh-2", expires_in: 3600 });
        return Response.json(WEEKLY_BODY);
      }) as typeof fetch;

      const result = await fetchGrokBilling(box.configDir);
      assert.strictEqual(result.windows[0]?.label, "weekly");
      assert.deepStrictEqual(seen.map((call) => call.url), [TOKEN_URL, "https://cli-chat-proxy.grok.com/v1/billing?format=credits"]);
      assert.strictEqual(seen[1]!.bearer, "Bearer app-new");
      assert.ok(!seen.some((call) => call.bearer === "Bearer cli-token"));
      box.cliAuthUntouched();
    } finally {
      box.cleanup();
    }
  });

  it("reaches legacy monthly billing after every weekly failure class", async () => {
    for (const mode of ["rejection", "malformed", "non-2xx"] as const) {
      const box = makeSandbox(`imggen2-grok-${mode}-`);
      try {
        box.saveApp();
        const bearers: Array<string | null> = [];
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          bearers.push(new Headers(init?.headers).get("authorization"));
          if (url.endsWith("/billing?format=credits")) {
            if (mode === "rejection") throw new DOMException("timeout", "TimeoutError");
            if (mode === "malformed") return new Response("{", { status: 200 });
            return Response.json({ error: "unavailable" }, { status: 503 });
          }
          if (url.endsWith("/billing")) return Response.json(MONTHLY_BODY);
          if (url.endsWith("/user")) return Response.json({ email: "legacy@example.test" });
          return new Response("not found", { status: 404 });
        }) as typeof fetch;

        const result = await fetchGrokBilling(box.configDir);
        assert.deepStrictEqual(result.windows, [{
          label: "monthly",
          percent: 25,
          resetsAt: "2026-08-01T00:00:00Z",
        }], mode);
        assert.deepStrictEqual(result.billing, { usedUsd: 25, limitUsd: 100 }, mode);
        assert.ok(bearers.every((bearer) => bearer === "Bearer app-token"), mode);
        box.cliAuthUntouched();
      } finally {
        box.cleanup();
      }
    }
  });

  it("skips weekly and uses legacy billing when the user ID is missing", async () => {
    const box = makeSandbox("imggen2-grok-missing-user-id-");
    try {
      box.saveApp({ accountId: undefined });
      const seen: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        seen.push(url);
        if (url.endsWith("/billing")) return Response.json(MONTHLY_BODY);
        if (url.endsWith("/user")) return Response.json({});
        return new Response("not found", { status: 404 });
      }) as typeof fetch;

      const preflight = inspectGrokWeeklyEligibility(box.configDir);
      assert.strictEqual(preflight.eligible, false);
      assert.strictEqual(preflight.reason, "missing-user-id");
      const result = await fetchGrokBilling(box.configDir);
      assert.strictEqual(result.windows[0]?.label, "monthly");
      assert.ok(!seen.some((url) => url.includes("format=credits")));
      box.cliAuthUntouched();
    } finally {
      box.cleanup();
    }
  });
});
