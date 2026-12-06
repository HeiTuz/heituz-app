import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { KakaoBridge } from "../lib/kakaotalkBridge.ts";
import { KakaoCli } from "../lib/kakaotalkCli.ts";
import { KakaoStore } from "../lib/kakaotalkStore.ts";

const dir = mkdtempSync(join(tmpdir(), "kakaotalk-routes-"));
process.env.IMGGEN2_CONFIG_DIR = dir;
const { registerKakaoTalkRoutes } = await import("../routes/kakaotalk.ts");
const { createLocalLanAccess } = await import("../lib/localLanAccess.ts");
const { requireRuntimeContext } = await import("../lib/runtimeContext.ts");
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test("HTTP contract exposes status, chats, connect and disconnect behind existing local access guard", async () => {
  const ctx = requireRuntimeContext({ config: { storage: { configDir: dir }, server: { host: "127.0.0.1" } } });
  const bridge = new KakaoBridge(new KakaoStore(dir), new KakaoCli(async args => {
    if (args[0] === "auth") return { account_id: "7", user_id: "7" };
    if (args[0] === "whoami") return { user_id: "7" };
    if (args[0] === "chat") return [{ chat_id: "1", title: "Room", display_name: null, type: 1 }];
    return [];
  }), { session: id => id ?? "new-session", dispatch: async () => ({ reply: "ok", queueId: null }), result: () => null });
  const app = express();
  const access = createLocalLanAccess(ctx);
  app.locals.disposeLocalLanAccess = access.dispose;
  app.use(access.guard);
  app.use((req, _res, next) => {
    const spoofed = req.header("x-test-remote-address");
    Object.defineProperty(req.socket, "remoteAddress", { value: spoofed ?? "127.0.0.1", configurable: true });
    next();
  });
  app.use(express.json());
  registerKakaoTalkRoutes(app, ctx, bridge);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}/api/agent/kakaotalk`;
  try { await exerciseHttp(base); }
  finally {
    app.locals.disposeLocalLanAccess();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

async function exerciseHttp(base: string) {
  const read = await fetch(base);
  assert.deepEqual(await read.json(), { status: "disconnected", enabled: false, chatId: null, sessionId: null, error: null });
  const lan = await fetch(base, { headers: { "x-test-remote-address": "192.168.1.9" } });
  assert.equal(lan.status, 403);
  assert.equal(((await lan.json()) as { error: { code: string } }).error.code, "KAKAOTALK_LOCAL_ONLY");
  assert.deepEqual(await (await fetch(`${base}/chats`)).json(), { chats: [{ id: "1", name: "Room", type: "1" }] });
  const forbidden = await fetch(`${base}/connect`, { method: "POST", headers: { Origin: "https://evil.example", "Content-Type": "application/json" }, body: JSON.stringify({ chatId: "1" }) });
  assert.equal(forbidden.status, 403);
  const invalid = await fetch(`${base}/connect`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: "--help" }) });
  assert.equal(invalid.status, 400);
  const connected = await fetch(`${base}/connect`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: "1" }) });
  assert.deepEqual(await connected.json(), { status: "connected", enabled: true, chatId: "1", sessionId: "new-session", error: null });
  const disconnected = await fetch(`${base}/disconnect`, { method: "POST" });
  assert.deepEqual(await disconnected.json(), { status: "disconnected", enabled: false, chatId: "1", sessionId: "new-session", error: null });
}
