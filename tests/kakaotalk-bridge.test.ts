import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KakaoBridge } from "../lib/kakaotalkBridge.ts";
import { KakaoCli, KakaoError, type KakaoExecutor } from "../lib/kakaotalkCli.ts";
import { KakaoStore } from "../lib/kakaotalkStore.ts";
import type { KakaoAgent } from "../lib/kakaotalkAgent.ts";

const root = mkdtempSync(join(tmpdir(), "kakaotalk-bridge-"));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
let sequence = 0;
function message(id: string, text = "/heituz hello", author = 7, type = 1) {
  return { log_id: id, author_id: author, type, message: text };
}
function fixture() {
  const dir = join(root, String(++sequence));
  const store = new KakaoStore(dir);
  const calls: string[][] = [];
  const dispatched: string[] = [];
  const responses = { messages: [message("10")], owner: "7", sendFails: false, chats: true, reply: "", queueId: null as string | null };
  const execute: KakaoExecutor = async args => {
    calls.push([...args]);
    if (args[0] === "auth") return { account_id: "7", user_id: "7" };
    if (args[0] === "whoami") return { user_id: responses.owner };
    if (args[0] === "chat") return responses.chats ? [{ chat_id: "1", type: "MemoChat", title: "my room", display_name: null }] : [];
    if (args[1] === "list") return responses.messages;
    if (responses.sendFails) throw new Error("secret-token and private message");
    return { success: true, chat_id: "1", log_id: "99" };
  };
  const agent: KakaoAgent = {
    session: id => id ?? "session-1",
    dispatch: async (id, prompt) => { dispatched.push(`${id}:${prompt}`); return { reply: "answer", queueId: responses.queueId }; },
    result: () => responses.reply || null,
  };
  const cli = new KakaoCli(execute);
  const bridge = new KakaoBridge(store, cli, agent);
  return { bridge, store, cli, agent, responses, dispatched, calls, dir };
}

test("stored credentials alone remain disconnected", async () => {
  const f = fixture();
  assert.equal((await f.bridge.inspect()).status, "disconnected");
  assert.deepEqual(f.calls, [["auth", "status"]]);
});

test("connect verifies owner and room, seeds cursor and atomically stores restricted settings", async () => {
  const f = fixture();
  const status = await f.bridge.connect("1", "chosen-session");
  assert.equal(status.status, "connected");
  assert.equal(status.sessionId, "chosen-session");
  assert.equal(f.store.load().binding?.cursor, "10");
  assert.equal(statSync(join(f.dir, "kakaotalk.json")).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(f.dir, "kakaotalk.json"), "utf8").includes("hello"), false);
});

test("unknown room and mismatched owner never enable", async () => {
  const f = fixture();
  f.responses.chats = false;
  assert.equal((await f.bridge.connect("1")).error, "CHAT_NOT_FOUND");
  f.responses.chats = true;
  f.responses.owner = "8";
  assert.equal((await f.bridge.connect("1")).error, "ACCOUNT_MISMATCH");
  assert.equal(f.store.load().enabled, false);
});

test("poll only dispatches owner text commands newer than seed, rejecting echoes and duplicates", async () => {
  const f = fixture();
  await f.bridge.connect("1");
  f.responses.messages = [message("10"), message("11", "/heituz stranger", 9), message("12", "hello"),
    message("13", "[HeiTuz] /heituz echo"), message("14", "/heituz sticker", 7, 2),
    message("15", "/heituz /question why?"), message("15", "/heituz /question why?")];
  await f.bridge.tick();
  await f.bridge.tick();
  assert.deepEqual(f.dispatched, ["session-1:/question why?"]);
  assert.equal(f.calls.filter(args => args[1] === "send").length, 1);
  assert.equal(f.store.load().binding?.cursor, "15");
});

test("restart resumes durable cursor without replay", async () => {
  const f = fixture();
  await f.bridge.connect("1");
  f.responses.messages = [message("11")];
  await f.bridge.tick();
  const resumed = new KakaoBridge(f.store, f.cli, f.agent);
  assert.equal(resumed.status().status, "disconnected");
  await resumed.tick();
  assert.equal(f.dispatched.length, 1);
  assert.equal(resumed.status().status, "connected");
});

test("uncertain send disables durable binding and never retries", async () => {
  const f = fixture();
  await f.bridge.connect("1");
  f.responses.messages = [message("11")];
  f.responses.sendFails = true;
  await f.bridge.tick();
  await f.bridge.tick();
  const resumed = new KakaoBridge(f.store, f.cli, f.agent);
  await resumed.tick();
  assert.equal(f.calls.filter(args => args[1] === "send").length, 1);
  assert.equal(f.bridge.status().error, "SEND_UNCONFIRMED");
  assert.equal(JSON.stringify(f.bridge.status()).includes("secret"), false);
  assert.equal(f.store.load().enabled, false);
});

test("full message window fails closed without skipping undispatched commands", async () => {
  const f = fixture();
  await f.bridge.connect("1");
  f.responses.messages = Array.from({ length: 50 }, (_, index) => message(String(index + 11)));
  await f.bridge.tick();
  assert.equal(f.bridge.status().error, "MESSAGE_WINDOW_FULL");
  assert.equal(f.dispatched.length, 0);
  assert.equal(f.store.load().binding?.cursor, "10");
});

test("queue completion is delivered once through persisted pending IDs", async () => {
  const f = fixture();
  await f.bridge.connect("1");
  f.responses.queueId = "queue-1";
  f.responses.messages = [message("11")];
  await f.bridge.tick();
  assert.deepEqual(f.store.load().binding?.pending, ["queue-1"]);
  f.responses.reply = "completed";
  const resumed = new KakaoBridge(f.store, f.cli, f.agent);
  await resumed.tick();
  await resumed.tick();
  assert.equal(f.calls.filter(args => args[1] === "send").length, 2);
  assert.deepEqual(f.store.load().binding?.pending, []);
});

test("disconnect and stop block further polling and transmission", async () => {
  const f = fixture();
  await f.bridge.connect("1");
  f.bridge.disconnect();
  assert.equal((await f.bridge.inspect()).status, "disconnected");
  const count = f.calls.length;
  await f.bridge.tick();
  f.bridge.stop();
  await f.bridge.tick();
  assert.equal(f.calls.length, count);
  assert.equal(f.store.load().enabled, false);
});

test("single flight prevents parallel dispatch and disconnect suppresses late replies", async () => {
  const f = fixture();
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  f.agent.dispatch = async () => { started?.(); await wait; return { reply: "late", queueId: null }; };
  await f.bridge.connect("1");
  f.responses.messages = [message("11")];
  const tick = f.bridge.tick();
  await entered;
  await f.bridge.tick();
  f.bridge.disconnect();
  release?.();
  await tick;
  assert.equal(f.calls.filter(args => args[1] === "send").length, 0);
  assert.equal(f.bridge.status().status, "disconnected");
});

test("missing binary and absent credentials get distinct states", async () => {
  for (const code of ["NOT_INSTALLED", "NOT_AUTHENTICATED"]) {
    const f = fixture();
    const bridge = new KakaoBridge(f.store, new KakaoCli(async () => { throw new KakaoError(code); }), f.agent);
    assert.equal((await bridge.inspect()).status, code === "NOT_INSTALLED" ? "not-installed" : "not-authenticated");
  }
});

test("an error state is probed again by inspect and recovers once the CLI answers", async () => {
  const f = fixture();
  await f.bridge.connect("1");
  f.responses.owner = "8";
  f.responses.messages = [message("11")];
  await f.bridge.tick();
  assert.equal(f.bridge.status().error, "ACCOUNT_MISMATCH");
  f.responses.owner = "7";
  assert.equal((await f.bridge.inspect()).status, "disconnected");
  assert.equal(f.bridge.status().error, null);
  assert.equal(await f.bridge.connect("1") ? f.bridge.status().status : "", "connected");
});

test("invalid persisted settings fail closed", () => {
  const f = fixture();
  f.store.save({ enabled: false, binding: null });
  writeFileSync(join(f.dir, "kakaotalk.json"), "invalid");
  const bridge = new KakaoBridge(f.store, f.cli, f.agent);
  assert.equal(bridge.status().error, "INVALID_SETTINGS");
  assert.equal(bridge.status().enabled, false);
});

test("completed generation uploads only dispatcher files and never repeats after an uncertain upload", async () => {
  const f = fixture();
  await f.bridge.connect("1");
  f.responses.queueId = "queue-1";
  f.responses.messages = [message("11")];
  await f.bridge.tick();
  f.agent.files = () => ["/fixture/generated/image.png"];
  f.responses.reply = "completed";
  await f.bridge.tick();
  await f.bridge.tick();
  assert.deepEqual(f.calls.filter(args => args[1] === "upload"), [
    ["message", "upload", "1", "/fixture/generated/image.png", "--account", "7"],
  ]);
});

test("cursor write failure prevents dispatch", async () => {
  const f = fixture();
  await f.bridge.connect("1");
  f.responses.messages = [message("11")];
  f.store.save = () => { throw new Error("disk full"); };
  await f.bridge.tick();
  assert.equal(f.dispatched.length, 0);
  assert.equal(f.bridge.status().error, "SETTINGS_WRITE_FAILED");
});
