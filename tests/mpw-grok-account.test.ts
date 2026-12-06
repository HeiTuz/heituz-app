/**
 * The Grok account is one of the two accounts the MPW step runs on (decision 19). Its engine reads the same stored session the Grok image
 * lane and the settings card read, so "Grok connected" means the same on every screen and the engine is offered as soon as it is.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import { registerMpwRoutes } from "../routes/mpw.ts";
import { __resetGrokAuthStateForTest, grokAuthFilePath } from "../lib/xaiAuth.ts";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "imggen2-mpw-grok-")); __resetGrokAuthStateForTest(); });
afterEach(() => { rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

function session(extra: Record<string, unknown> = {}) {
  writeFileSync(grokAuthFilePath(home), JSON.stringify({ accessToken: "a", refreshToken: "r", expiresAt: Date.now() + 3_600_000, ...extra }));
}

async function status() {
  const gets = new Map<string, (req: unknown, res: { json(body: unknown): void }) => Promise<void>>();
  const ctx = { oauthReadyState: "ready", oauthTransport: "proxy", grokAuthConfigDir: home, config: { promptBuilder: { backend: "oauth", model: "gpt-6-sol" } } };
  const saved = process.env.IMGGEN2_OFFLINE_PREVIEW;
  delete process.env.IMGGEN2_OFFLINE_PREVIEW;
  try {
    registerMpwRoutes({ get: (path: string, handler: never) => { gets.set(path, handler); }, post() {} } as never, ctx as never);
    let body: { connected: Record<string, boolean>; models: Record<string, string[]> } | undefined;
    await gets.get("/api/mpw/status")!({}, { json(value) { body = value as typeof body; } });
    return body!;
  } finally { if (saved !== undefined) process.env.IMGGEN2_OFFLINE_PREVIEW = saved; }
}

test("with a stored Grok session the Grok engine is connected and offers the Grok text models", async () => {
  session();
  const view = await status();
  assert.equal(view.connected.grok, true);
  assert.ok(view.models.grok!.length > 0);
});

test("with no session, or a session that ended and cannot be renewed, the Grok engine is not connected", async () => {
  assert.equal((await status()).connected.grok, false);
  session({ expiresAt: Date.now() - 1000, refreshToken: undefined });
  assert.equal((await status()).connected.grok, false);
});

test("an expired access token that can be renewed still counts as connected: it renews on the next request", async () => {
  session({ expiresAt: Date.now() - 1000 });
  assert.equal((await status()).connected.grok, true);
});

/** The Grok service as the test's fetch: models answer with `models`, the token endpoint with `token`. */
async function withService(handlers: { models: () => Response; token?: () => Response }, run: () => Promise<void>) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/v1/models")) return handlers.models();
    if (url.endsWith("/oauth2/token") && handlers.token) return handlers.token();
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
  try { await run(); } finally { globalThis.fetch = real; }
}

test("a Grok session the account no longer accepts is not connected, even though the stored file looks fine: the MPW gate stops the run", async () => {
  session({ tokenEndpoint: "https://auth.x.ai/oauth2/token" });
  await withService({ models: () => new Response("nope", { status: 401 }), token: () => Response.json({ error: "invalid_grant" }, { status: 400 }) }, async () => {
    assert.equal((await status()).connected.grok, false);
  });
});

test("a Grok account the service still serves is connected, and an outage does not flip a stored session to 'not connected'", async () => {
  session({ tokenEndpoint: "https://auth.x.ai/oauth2/token" });
  await withService({ models: () => Response.json({ data: [{ id: "grok-imagine-image" }] }) }, async () => {
    assert.equal((await status()).connected.grok, true);
  });
  await withService({ models: () => new Response("busy", { status: 503 }) }, async () => {
    assert.equal((await status()).connected.grok, true);
  });
});

test("the answer is kept for a few seconds, so a status poll does not call the account every time", async () => {
  const { grokAccountReady } = await import("../lib/mpw/imggen2-enhancer.ts");
  session({ tokenEndpoint: "https://auth.x.ai/oauth2/token" });
  let calls = 0, clock = 0;
  await withService({ models: () => { calls++; return Response.json({ data: [{ id: "grok-imagine-image" }] }); } }, async () => {
    const ready = grokAccountReady({ grokAuthConfigDir: home } as never, () => clock);
    assert.equal(await ready(), true);
    clock += 5_000;
    assert.equal(await ready(), true);
    assert.equal(calls, 1);
    clock += 6_000;
    await ready();
    assert.equal(calls, 2);
  });
});
