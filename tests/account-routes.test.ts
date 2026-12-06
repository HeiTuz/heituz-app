/**
 * The account routes the connection screen relies on (P7): disconnecting an account, the session verdict beside the Grok probe, and the
 * reason a login ended in words the screen can translate. Upstream services are stubbed; HOME, CODEX_HOME and the config directory are
 * a temp dir, so no real credential is read or written.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { registerAuthRoutes } from "../routes/auth.js";
import { registerGrokRoutes } from "../routes/grok.js";
import { createTestRuntimeContext } from "../lib/runtimeContext.js";
import { chatgptAuthFilePath, resolveChatgptSession, saveChatgptTokenResponse } from "../lib/chatgptAuth.js";
import { grokAuthFilePath, __resetGrokAuthStateForTest } from "../lib/xaiAuth.js";
import { loginErrorCode } from "../lib/loginErrors.js";

const jwt = (payload: Record<string, unknown>) => {
  const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${enc({ alg: "none" })}.${enc(payload)}.sig`;
};
const ID_TOKEN = jwt({ email: "a@b.c", "https://api.openai.com/auth": { chatgpt_account_id: "acct-9" } });
const CHATGPT = { access_token: jwt({ exp: 2_000_000_000 }), refresh_token: "rt-1", id_token: ID_TOKEN };

let root: string;
let server: Server;
let base: string;
let realFetch: typeof fetch;
let restarts: number;
const savedEnv: Record<string, string | undefined> = {};

const post = (path: string, body: Record<string, unknown>) =>
  realFetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function writeGrokSession(extra: Record<string, unknown> = {}) {
  writeFileSync(grokAuthFilePath(root), JSON.stringify({ accessToken: "grok-access", refreshToken: "grok-refresh", expiresAt: Date.now() + 3_600_000,
    tokenEndpoint: "https://auth.x.ai/oauth2/token", ...extra }));
}

describe("account routes", () => {
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "imggen2-account-routes-"));
    for (const key of ["IMGGEN2_CONFIG_DIR", "HOME", "USERPROFILE", "CODEX_HOME", "IMGGEN2_USE_CODEX_CLI_SESSION"]) savedEnv[key] = process.env[key];
    process.env.IMGGEN2_CONFIG_DIR = root;
    process.env.HOME = root;
    process.env.USERPROFILE = root;
    process.env.CODEX_HOME = join(root, ".codex");
    delete process.env.IMGGEN2_USE_CODEX_CLI_SESSION;
    __resetGrokAuthStateForTest();
    restarts = 0;
    realFetch = globalThis.fetch;
    const app = express();
    app.use(express.json());
    const ctx = createTestRuntimeContext({ grokAuthConfigDir: root, restartOAuthProxy: () => { restarts++; return { restarted: true }; } });
    registerAuthRoutes(app, ctx);
    registerGrokRoutes(app, ctx);
    server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    globalThis.fetch = realFetch;
    await new Promise((r) => server.close(r));
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("disconnecting ChatGPT removes HeiTuz's session, forgets the cached roster, and leaves the Codex CLI's own file alone", async () => {
    saveChatgptTokenResponse(CHATGPT, root);
    mkdirSync(join(root, ".codex"), { recursive: true });
    const cliFile = join(root, ".codex", "auth.json");
    const cliBody = JSON.stringify({ tokens: { access_token: CHATGPT.access_token, refresh_token: "cli-rt", account_id: "acct-cli" } });
    writeFileSync(cliFile, cliBody);
    assert.equal(resolveChatgptSession(root)?.source, "imggen2");
    const res = await post("/api/auth/disconnect", { provider: "codex" });
    assert.deepEqual(await res.json(), { provider: "codex", removed: true, connected: false });
    assert.equal(existsSync(chatgptAuthFilePath(root)), false);
    assert.equal(restarts, 1);
    assert.equal(readFileSync(cliFile, "utf8"), cliBody);
    assert.deepEqual(await (await post("/api/auth/disconnect", { provider: "codex" })).json(), { provider: "codex", removed: false, connected: false }, "disconnecting twice is harmless");
  });

  it("disconnecting Grok removes its session", async () => {
    writeGrokSession();
    const res = await post("/api/auth/disconnect", { provider: "grok" });
    assert.deepEqual(await res.json(), { provider: "grok", removed: true, connected: false });
    assert.equal(existsSync(grokAuthFilePath(root)), false);
  });

  it("an unknown provider is a 400", async () => {
    const res = await post("/api/auth/disconnect", { provider: "gemini" });
    assert.equal(res.status, 400);
  });

  it("a login still waiting for its approval is ended by a disconnect, so it cannot connect the account afterwards", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(base)) return realFetch(input, init);
      if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
      if (url.endsWith("/deviceauth/usercode")) return Response.json({ device_auth_id: "d", user_code: "WXYZ-12345", interval: 1 });
      if (url.endsWith("/deviceauth/token")) return new Response("", { status: 403 }); // not approved yet
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;
    const started = await (await post("/api/auth/switch", { provider: "codex", flow: "device" })).json() as { sessionId: string };
    const disconnected = await (await post("/api/auth/disconnect", { provider: "codex" })).json();
    assert.deepEqual(disconnected, { provider: "codex", removed: false, connected: false });
    const poll = await (await realFetch(`${base}/api/auth/switch/${started.sessionId}`)).json() as { status: string; code?: string };
    assert.deepEqual([poll.status, poll.code], ["error", "LOGIN_CANCELED"]);
    assert.equal(existsSync(chatgptAuthFilePath(root)), false);
  });

  it("a login that cannot start says why in a code: the account has device login switched off", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(base)) return realFetch(input, init);
      return url.endsWith("/deviceauth/usercode") ? new Response("", { status: 404 }) : new Response("unexpected", { status: 500 });
    }) as typeof fetch;
    const res = await post("/api/auth/switch", { provider: "codex", flow: "device" });
    assert.equal(res.status, 502);
    assert.equal(((await res.json()) as { code: string }).code, "LOGIN_DEVICE_DISABLED");
  });

  it("a Grok account that answers 401 even with a fresh token reads as 'log in again', not as a passing outage", async () => {
    writeGrokSession({ tokenEndpoint: "https://auth.x.ai/oauth2/token" });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(base)) return realFetch(input, init);
      if (url.endsWith("/oauth2/token")) return Response.json({ access_token: "fresh", refresh_token: "r2", expires_in: 3600 });
      return new Response("no", { status: 401 });
    }) as typeof fetch;
    const body = await (await realFetch(`${base}/api/grok/status`)).json() as { status: string; reason?: string };
    assert.deepEqual([body.status, body.reason], ["offline", "login_required"]);
  });

  it("Grok status carries the stored session's verdict beside the probe: signed out, healthy, and 'the account no longer accepts this session'", async () => {
    const status = async () => await (await realFetch(`${base}/api/grok/status`)).json() as { status: string; reason?: string; auth: { health: string; loggedIn: boolean; reason?: string; refreshable: boolean } };
    const signedOut = await status();
    assert.deepEqual([signedOut.status, signedOut.reason, signedOut.auth.health, signedOut.auth.loggedIn], ["offline", "login_required", "not_logged_in", false]);

    writeGrokSession();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(base)) return realFetch(input, init);
      if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "grok-imagine-image" }] });
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;
    const ready = await status();
    assert.deepEqual([ready.status, ready.auth.health, ready.auth.loggedIn], ["ready", "healthy", true]);

    // The account rejects the access token and then the refresh token: the file still holds a session, the probe says log in.
    writeGrokSession({ expiresAt: Date.now() - 1000 });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(base)) return realFetch(input, init);
      if (url.endsWith("/oauth2/token")) return Response.json({ error: "invalid_grant" }, { status: 400 });
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;
    const refused = await status();
    assert.deepEqual([refused.status, refused.reason, refused.auth.loggedIn], ["offline", "login_required", true]);
  });
});

describe("loginErrorCode", () => {
  it("reads the English log messages of the login flows into the codes the screen translates", () => {
    const cases: Array<[string, string]> = [
      ["Port 1455 is busy (another Codex or heituz login may be open). Close it, or use the device-code login.", "LOGIN_PORT_BUSY"],
      ["ChatGPT device authorization request failed: HTTP 404. Device code login may be disabled for this account", "LOGIN_DEVICE_DISABLED"],
      ["Login cancelled", "LOGIN_CANCELED"],
      ["superseded by a newer login", "LOGIN_CANCELED"],
      ["xAI device login was aborted", "LOGIN_CANCELED"],
      ["ChatGPT device authorization expired before it was approved", "LOGIN_EXPIRED"],
      ["xAI device login expired before it was approved", "LOGIN_EXPIRED"],
      ["ChatGPT browser login timed out", "LOGIN_EXPIRED"],
      ["ChatGPT login was not approved: access_denied", "LOGIN_DENIED"],
      ["xAI device login failed: access_denied", "LOGIN_DENIED"],
      ["ChatGPT token exchange failed: HTTP 400 invalid_grant", "LOGIN_DENIED"],
      ["xAI device login failed: the token endpoint kept failing (last: HTTP 503)", "LOGIN_SERVICE_UNAVAILABLE"],
      ["ChatGPT device authorization request failed: HTTP 502", "LOGIN_SERVICE_UNAVAILABLE"],
      ["fetch failed", "LOGIN_NETWORK"],
      ["ChatGPT token response did not identify a ChatGPT account", "LOGIN_FAILED"],
    ];
    for (const [message, code] of cases) assert.equal(loginErrorCode(new Error(message)), code, message);
    assert.equal(loginErrorCode(Object.assign(new Error("x"), { cause: { code: "ENOTFOUND" } })), "LOGIN_NETWORK");
    assert.equal(loginErrorCode(undefined), "LOGIN_FAILED");
  });
});
