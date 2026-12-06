/**
 * Where the Grok session lives (P7 11절). It is HeiTuz's own file, `<config dir>/grok-auth.json`, and the progrok CLI's
 * `~/.progrok/auth.json` and the Grok CLI's own login file are never read or written by the product. Every test runs in a fake HOME that also holds a decoy progrok
 * file, and checks that decoy byte for byte afterwards. No real login, no network: fetch is stubbed and `sleep` is injected.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import express from "express";
import { registerAuthRoutes } from "../routes/auth.js";
import { registerGrokRoutes } from "../routes/grok.js";
import { createTestRuntimeContext } from "../lib/runtimeContext.js";
import { grokAuthStatus } from "../lib/authStatus.js";
import { checkImageExecutionAdmission } from "../lib/providers/execution/admission.js";
import { runXaiDeviceLogin } from "../lib/xaiDeviceLogin.js";
import {
  GrokAuthError,
  __resetGrokAuthStateForTest,
  clearGrokCredentials,
  getGrokAccessToken,
  grokAuthFilePath,
  loadGrokCredentials,
  saveGrokCredentials,
} from "../lib/xaiAuth.js";

// Another program's login or data folders. The second line is plan section 9 item 28: any quoted ".grok" path segment (the Grok CLI's version files, past the auth.json case above) and the Gemini CLI's dot folder.
const PRODUCT_FORBIDDEN_SESSION_PATHS = new RegExp([
  String.raw`\.progrok|progrok\/auth|\.grok[\\/]auth\.json|["'\x60]\.grok["'\x60]\s*,\s*["'\x60]auth\.json`,
  String.raw`\.grok[\\/](?:version|models_cache)\.json|["'\x60]\.grok["'\x60]|["'\x60]\.gemini["'\x60]|\.gemini[\\/]`,
].join("|"), "i");
const TOKEN_URL = "https://auth.x.ai/oauth2/token";
const DISCOVERY_URL = "https://auth.x.ai/.well-known/openid-configuration";
const DEVICE_URL = "https://auth.x.ai/oauth2/device/code";
const PROGROK_BODY = JSON.stringify({ accessToken: "progrok-access", refreshToken: "progrok-refresh", expiresAt: 4_000_000_000_000, tokenEndpoint: TOKEN_URL });

let fakeHome: string;
let configDir: string;
let progrokFile: string;
let realFetch: typeof globalThis.fetch;
const savedEnv: Record<string, string | undefined> = {};

function seedProgrok(): void {
  mkdirSync(join(fakeHome, ".progrok"), { recursive: true });
  writeFileSync(progrokFile, PROGROK_BODY);
}

const progrokUntouched = () => assert.equal(readFileSync(progrokFile, "utf8"), PROGROK_BODY, "the progrok CLI's file must stay byte for byte");

const jsonResponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Grok session store", () => {
  beforeEach(() => {
    fakeHome = mkdtempSync(join(tmpdir(), "imggen2-grok-store-"));
    configDir = join(fakeHome, "app-config");
    progrokFile = join(fakeHome, ".progrok", "auth.json");
    for (const key of ["HOME", "USERPROFILE", "IMGGEN2_CONFIG_DIR"]) savedEnv[key] = process.env[key];
    process.env.HOME = fakeHome;
    process.env.USERPROFILE = fakeHome;
    delete process.env.IMGGEN2_CONFIG_DIR;
    __resetGrokAuthStateForTest();
    realFetch = globalThis.fetch;
    seedProgrok();
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(fakeHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("a device login saves the session in the app's own file (0600; a folder it has to create is 0700) and leaves progrok alone", async () => {
    const stub = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === DISCOVERY_URL) {
        return jsonResponse(200, { authorization_endpoint: "https://auth.x.ai/oauth2/authorize", token_endpoint: TOKEN_URL, device_authorization_endpoint: DEVICE_URL });
      }
      if (url === DEVICE_URL) return jsonResponse(200, { device_code: "d", user_code: "ABCD-EFGH", verification_uri: "https://x.ai/device", expires_in: 600, interval: 5 });
      if (url === TOKEN_URL) return jsonResponse(200, { access_token: "app-access", refresh_token: "app-refresh", expires_in: 3600 });
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;
    globalThis.fetch = stub;
    await runXaiDeviceLogin({ configDir, fetchImpl: stub, sleep: async () => {}, onUserCode: () => {} });

    assert.equal(grokAuthFilePath(configDir), join(configDir, "grok-auth.json"));
    const saved = JSON.parse(readFileSync(join(configDir, "grok-auth.json"), "utf8")) as { accessToken: string; refreshToken: string };
    assert.deepEqual([saved.accessToken, saved.refreshToken], ["app-access", "app-refresh"]);
    if (process.platform !== "win32") {
      assert.equal(statSync(join(configDir, "grok-auth.json")).mode & 0o777, 0o600);
      assert.equal(statSync(configDir).mode & 0o777, 0o700);
    }
    assert.deepEqual(readdirSync(configDir), ["grok-auth.json"], "no temp file is left behind");
    progrokUntouched();
  });

  it("a refresh rewrites the app's file only", async () => {
    saveGrokCredentials({ accessToken: "app-old", refreshToken: "app-refresh", expiresAt: Date.now() + 60_000, tokenEndpoint: TOKEN_URL }, configDir);
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return jsonResponse(200, { access_token: "app-new", refresh_token: "app-refresh-2", expires_in: 3600 });
    }) as typeof fetch;

    assert.equal(await getGrokAccessToken({ configDir, deps: { sleep: async () => {} } }), "app-new");
    assert.deepEqual(urls, [TOKEN_URL]);
    const stored = JSON.parse(readFileSync(grokAuthFilePath(configDir), "utf8")) as { accessToken: string; refreshToken: string };
    assert.deepEqual([stored.accessToken, stored.refreshToken], ["app-new", "app-refresh-2"]);
    progrokUntouched();
  });

  it("a refresh the account refuses because another process rotated the token first uses the session that process wrote", async () => {
    const rotated = { accessToken: "rotated-access", refreshToken: "rotated-refresh", expiresAt: Date.now() + 3_600_000, tokenEndpoint: TOKEN_URL };
    saveGrokCredentials({ accessToken: "app-old", refreshToken: "spent-refresh", expiresAt: Date.now() - 1_000, tokenEndpoint: TOKEN_URL }, configDir);
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      saveGrokCredentials(rotated, configDir); // the other process finished its refresh while this request was in flight
      return jsonResponse(400, { error: "invalid_grant" });
    }) as typeof fetch;
    assert.equal(await getGrokAccessToken({ configDir, deps: { sleep: async () => {} } }), "rotated-access");
    assert.equal(loadGrokCredentials(configDir)?.refreshToken, "rotated-refresh", "the other process's session stays in the file");
    // No negative memory was left behind, so the rotated session keeps working without another round trip.
    assert.equal(await getGrokAccessToken({ configDir, deps: { sleep: async () => {} } }), "rotated-access");
    assert.equal(calls, 1);
  });

  it("a refusal with no rotated token in the file is still a login-required error", async () => {
    saveGrokCredentials({ accessToken: "app-old", refreshToken: "revoked-refresh", expiresAt: Date.now() - 1_000, tokenEndpoint: TOKEN_URL }, configDir);
    globalThis.fetch = (async () => jsonResponse(400, { error: "invalid_grant" })) as typeof fetch;
    const error = await getGrokAccessToken({ configDir, deps: { sleep: async () => {} } }).catch((e: unknown) => e);
    assert.ok(error instanceof GrokAuthError && error.code === "GROK_AUTH_REQUIRED");
  });

  it("disconnecting removes the app's file and does not sign the progrok CLI out", async () => {
    saveGrokCredentials({ accessToken: "app-access", refreshToken: "app-refresh" }, configDir);
    const app = express();
    app.use(express.json());
    registerAuthRoutes(app, createTestRuntimeContext({ grokAuthConfigDir: configDir }));
    const server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    try {
      const res = await realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth/disconnect`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "grok" }),
      });
      assert.deepEqual(await res.json(), { provider: "grok", removed: true, connected: false });
    } finally {
      await new Promise((r) => server.close(r));
    }
    assert.equal(existsSync(grokAuthFilePath(configDir)), false);
    progrokUntouched();
    clearGrokCredentials(configDir);
    progrokUntouched();
  });

  it("with a login only in ~/.progrok the app is not connected anywhere it asks", async () => {
    // The default location (no config dir given): the fake HOME's app config, which has no Grok file.
    process.env.IMGGEN2_CONFIG_DIR = configDir;
    assert.equal(loadGrokCredentials(), null);
    assert.equal(loadGrokCredentials(configDir), null);
    assert.equal(grokAuthStatus(loadGrokCredentials(configDir)).loggedIn, false);
    const ctx = createTestRuntimeContext({ grokAuthConfigDir: configDir });
    assert.equal(checkImageExecutionAdmission(ctx, { provider: "grok", surface: "classic", referenceCount: 0 })?.code, "GROK_AUTH_REQUIRED");
    const error = await getGrokAccessToken({ configDir }).catch((e: unknown) => e);
    assert.ok(error instanceof GrokAuthError && error.code === "GROK_AUTH_REQUIRED");

    const app = express();
    registerGrokRoutes(app, ctx);
    const server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("http://127.0.0.1")) return realFetch(input, init);
      throw new Error(`unexpected fetch: ${String(input)}`);
    }) as typeof fetch;
    try {
      const body = await (await globalThis.fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/grok/status`)).json() as { status: string; reason?: string; auth: { loggedIn: boolean } };
      assert.deepEqual([body.status, body.reason, body.auth.loggedIn], ["offline", "login_required", false]);
    } finally {
      await new Promise((r) => server.close(r));
    }
    progrokUntouched();
  });

  it("the product code never spells out another program's session or data path (progrok, Grok CLI files, Gemini CLI folder)", () => {
    // Guard lists elsewhere (ui/e2e fixtures, scripts/lib) name the directory to keep it OUT of builds; those are not product paths.
    // The Grok CLI's file is caught both spelled out and as join(home, ".grok", "auth.json").
    const root = join(import.meta.dirname, "..");
    const scanned = ["lib", "routes", "bin", "shared", "ui/src", "desktop","config.ts", "server.ts"];
    const hits: string[] = [];
    const visit = (path: string): void => {
      if (!existsSync(path)) return;
      if (statSync(path).isDirectory()) {
        for (const name of readdirSync(path)) if (name !== "node_modules") visit(join(path, name));
        return;
      }
      if (/\.(?:ts|tsx|mts|mjs|js|json|css|md)$/.test(path) && PRODUCT_FORBIDDEN_SESSION_PATHS.test(readFileSync(path, "utf8"))) hits.push(relative(root, path));
    };
    for (const entry of scanned) visit(join(root, entry));
    assert.deepEqual(hits, []);
  });
});
