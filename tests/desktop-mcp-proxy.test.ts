import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { connect, type Socket } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createMcpUpdate } from "../desktop/lib/mcp-update.mjs";
import { InstanceRegistry } from "../desktop/mcp-proxy/registry.mjs";
import { ProxySession } from "../desktop/mcp-proxy/session.mjs";

// The resident proxy keeps the AI tool's
// stdio alive across app updates. Every assertion here observes the real proxy
// process, a real fake child and the real control socket; no timing sleeps.

type Json = Record<string, any>;

const PROXY = join(dirname(fileURLToPath(import.meta.url)), "..", "desktop", "mcp-proxy", "proxy.mjs");

function fakeChildSource(opts: { name: string; tools: string[]; slow?: string; gate?: string; termDelayMs?: number; replayError?: boolean; silentReplay?: boolean; replayDelayMs?: number; log: string }): string {
  return [
    'import { createInterface } from "node:readline";',
    'import { existsSync, appendFileSync } from "node:fs";',
    'const NAME = ' + JSON.stringify(opts.name) + ';',
    'const TOOLS = ' + JSON.stringify(opts.tools) + ';',
    'const SLOW = ' + JSON.stringify(opts.slow ?? null) + ';',
    'const GATE = ' + JSON.stringify(opts.gate ?? null) + ';',
    'const LOG = ' + JSON.stringify(opts.log) + ';',
    'const log = (entry) => appendFileSync(LOG, JSON.stringify(entry) + "\\n");',
    'const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");',
    'const holdUntilReleased = async (id) => {',
    '  while (GATE && !existsSync(GATE)) await new Promise((r) => setTimeout(r, 10));',
    '  send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: NAME }] } });',
    '};',
    'createInterface({ input: process.stdin }).on("line", (line) => {',
    '  let msg; try { msg = JSON.parse(line); } catch { return; }',
    '  log(msg);',
    '  if (msg.id === undefined || msg.method === undefined) return;',
    '  if (msg.method === "initialize" && String(msg.id).startsWith("__proxy_init") && ' + JSON.stringify(opts.silentReplay ?? false) + ') return;',
    '  if (msg.method === "initialize" && String(msg.id).startsWith("__proxy_init") && ' + JSON.stringify((opts.replayDelayMs ?? 0) > 0) + ') setTimeout(() => send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: NAME, version: "1.0.0" } } }), ' + JSON.stringify(opts.replayDelayMs ?? 0) + ');',
    '  else if (msg.method === "initialize" && String(msg.id).startsWith("__proxy_init") && ' + JSON.stringify(opts.replayError ?? false) + ') send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "replay rejected" } });',
    '  else if (msg.method === "initialize") send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: NAME, version: "1.0.0" } } });',
    '  else if (msg.method === "tools/list") send({ jsonrpc: "2.0", id: msg.id, result: { tools: TOOLS.map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } })) } });',
    '  else if (SLOW && msg.method === "tools/call" && msg.params?.name === SLOW) void holdUntilReleased(msg.id);',
    '  else if (msg.method === "tools/call" && msg.params?.name === "hang") return;',
    '  else if (msg.method === "tools/call" && msg.params?.name === "big") send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "x".repeat(msg.params.arguments.bytes) }] } });',
    '  else if (msg.method === "tools/call" && msg.params?.name === "junk") { process.stdout.write("y".repeat(msg.params.arguments.bytes) + "\\n"); send({ jsonrpc: "2.0", id: msg.id, result: {} }); }',
    '  else send({ jsonrpc: "2.0", id: msg.id, result: {} });',
    '});',
    'process.on("SIGTERM", () => setTimeout(() => process.exit(0), ' + JSON.stringify(opts.termDelayMs ?? 0) + '));',
  ].join("\n") + "\n";
}

class ProxyHarness {
  child: ChildProcess;
  responses = new Map<string, Json>();
  notifications: Json[] = [];
  stderr = "";
  exitCode: number | null = null;
  exited: Promise<number | null>;

  constructor(readonly dir: string, readonly appId = "app1") {
    this.child = spawn(process.execPath, [PROXY, "--config", dir, "--app", appId], { stdio: ["pipe", "pipe", "pipe"] });
    let buffer = "";
    this.child.stdout!.on("data", (chunk) => {
      buffer += chunk;
      for (;;) {
        const end = buffer.indexOf("\n");
        if (end < 0) break;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        this.onMessage(JSON.parse(line));
      }
    });
    this.child.stderr!.on("data", (chunk) => { this.stderr += chunk; });
    this.exited = new Promise((resolve) => this.child.on("exit", (code) => { this.exitCode = code; resolve(code); }));
  }

  private onMessage(msg: Json) {
    if (msg.id === undefined) this.notifications.push(msg);
    const key = String(msg.id);
    this.responses.set(key, msg);
  }

  send(msg: Json) { this.child.stdin!.write(JSON.stringify(msg) + "\n"); }
  request(id: number, method: string, params?: Json) { this.send({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }); }
  notify(method: string, params?: Json) { this.send({ jsonrpc: "2.0", method, ...(params ? { params } : {}) }); }

  async waitResponse(id: number | string, what: string): Promise<Json> {
    const key = String(id);
    try { await waitUntil(() => this.responses.has(key), what); }
    catch (error) { throw new Error(String(error) + "; proxy stderr: " + this.stderr); }
    const found = this.responses.get(key);
    if (!found) throw new Error("no response for " + key + " (" + what + "); stderr: " + this.stderr);
    return found;
  }

  closeStdin() { this.child.stdin!.end(); }
}

async function waitUntil(check: () => boolean | Promise<boolean>, what: string, ms = 15000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() >= deadline) throw new Error("timed out waiting for " + what);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const isAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function control(socketPath: string, method: string, params: Json = {}): Promise<Json> {
  return new Promise((resolve, reject) => {
    const socket: Socket = connect(socketPath);
    let buffer = "";
    const done = (fn: () => void) => { clearTimeout(timer); socket.removeAllListeners("data"); socket.removeAllListeners("close"); socket.end(); fn(); };
    const timer = setTimeout(() => { socket.destroy(); reject(new Error(method + " control call timed out")); }, 20000);
    socket.on("connect", () => socket.write(JSON.stringify({ id: 1, method, params }) + "\n"));
    socket.on("data", (chunk) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      const reply = JSON.parse(buffer.slice(0, end));
      done(() => reply.ok ? resolve(reply) : reject(Object.assign(new Error(reply.error?.message ?? method + " failed"), { code: reply.error?.code })));
    });
    socket.on("error", (error) => { clearTimeout(timer); socket.destroy(); reject(error); });
    socket.on("close", () => { clearTimeout(timer); reject(new Error(method + " control socket closed")); });
  });
}

const instancesDir = (dir: string) => join(dir, "mcp", "instances");

function readRecord(dir: string): Json | null {
  const dirPath = instancesDir(dir);
  if (!existsSync(dirPath)) return null;
  const file = readdirSafe(dirPath).find((name) => name.endsWith(".json"));
  return file ? JSON.parse(readFileSync(join(dirPath, file), "utf8")) : null;
}

function readdirSafe(dirPath: string): string[] { try { return readdirSync(dirPath); } catch { return []; } }

async function waitRecord(dir: string): Promise<Json> {
  await waitUntil(() => readRecord(dir) !== null, "instance record");
  return readRecord(dir)!;
}

const readLog = (path: string): Json[] => existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];

function writeLaunch(dir: string, cli: string): void {
  writeFileSync(join(dir, "mcp", "launch.json"), JSON.stringify({
    v: 1, appId: "app1", exe: process.execPath, cli, electron: false, writtenAt: new Date().toISOString(),
  }, null, "  ") + "\n", { mode: 0o600 });
}

function freshDir(termDelayMs = 0, replay: { replayError?: boolean; silentReplay?: boolean; replayDelayMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-mcp-proxy-"));
  mkdirSync(join(dir, "mcp"), { recursive: true });
  const childA = join(dir, "childA.mjs");
  const childB = join(dir, "childB.mjs");
  const gateA = join(dir, "releaseA");
  writeFileSync(childA, fakeChildSource({ name: "fakeA", tools: ["toolA"], slow: "toolA", gate: gateA, termDelayMs, log: join(dir, "logA.jsonl") }));
  writeFileSync(childB, fakeChildSource({ name: "fakeB", tools: ["toolA", "toolB"], ...replay, log: join(dir, "logB.jsonl") }));
  writeLaunch(dir, childA);
  return { dir, childA, childB, gateA, logA: join(dir, "logA.jsonl"), logB: join(dir, "logB.jsonl") };
}

async function startHarness(termDelayMs = 0, replay: { replayError?: boolean; silentReplay?: boolean; replayDelayMs?: number } = {}) {
  const f = freshDir(termDelayMs, replay);
  const harness = new ProxyHarness(f.dir);
  cleanupHarnesses.push(harness);
  const record = await waitRecord(f.dir);
  return { ...f, harness, record, socket: record.socket as string };
}

async function handshake(h: ProxyHarness): Promise<Json> {
  h.request(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  const init = await h.waitResponse(1, "initialize response");
  h.notify("notifications/initialized");
  return init;
}

async function waitActive(socket: string, expected: number, what: string): Promise<void> {
  await waitUntil(async () => (await control(socket, "status")).active === expected, what);
}

let cleanupDirs: Array<string> = [];
let cleanupHarnesses: ProxyHarness[] = [];
afterEach(async () => {
  const harnesses = cleanupHarnesses; cleanupHarnesses = [];
  for (const harness of harnesses) harness.closeStdin();
  await Promise.all(harnesses.map((harness) => harness.exited));
  const dirs = cleanupDirs; cleanupDirs = [];
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("desktop MCP proxy", () => {
  it("relays the client handshake and requests to the child, preserving ids", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    const init = await handshake(f.harness);
    assert.equal(init.result.serverInfo.name, "fakeA");
    f.harness.request(2, "tools/list");
    const list = await f.harness.waitResponse(2, "tools/list response");
    assert.deepEqual(list.result.tools.map((tool: Json) => tool.name), ["toolA"]);
    const log = readLog(f.logA);
    assert.deepEqual(log.map((msg) => msg.id), [1, undefined, 2]);
    assert.equal(log[0]!.method, "initialize");
    assert.equal(log[1]!.method, "notifications/initialized");
  });

  it("drain waits for the active request, terminates the child, never KILLs", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    f.harness.request(5, "tools/call", { name: "toolA", arguments: {} });
    await waitActive(f.socket, 1, "active request tracked");
    const childPid = (await control(f.socket, "status")).childPid as number;
    const draining = control(f.socket, "drain", { leaseMs: 5000 });
    writeFileSync(f.gateA, "go");
    const slow = await f.harness.waitResponse(5, "slow request response");
    assert.equal(slow.result.content[0].text, "fakeA");
    const drained = await draining;
    assert.equal(drained.ok, true);
    const status = await control(f.socket, "status");
    assert.equal(status.state, "drained");
    assert.equal(status.childPid, null);
    assert.equal(status.active, 0);
    await waitUntil(() => !isAlive(childPid), "child terminated by TERM");
  });

  it("resumes after a completed drain lease even if the app never calls resume", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    const firstPid = (await control(f.socket, "status")).childPid as number;
    assert.equal((await control(f.socket, "drain", { leaseMs: 300 })).state, "drained");
    await waitUntil(async () => {
      const status = await control(f.socket, "status");
      return status.state === "ready" && status.childPid !== null && status.childPid !== firstPid;
    }, "automatic resume after the drained lease");
    f.harness.request(9, "tools/list");
    assert.deepEqual((await f.harness.waitResponse(9, "request after automatic resume")).result.tools.map((tool: Json) => tool.name), ["toolA"]);
  });

  it("waits for a stopping child when resume races drain", async () => {
    const f = await startHarness(200);
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    const draining = control(f.socket, "drain", { leaseMs: 5000 });
    await waitUntil(async () => (await control(f.socket, "status")).state === "draining", "child stopping");
    const resuming = control(f.socket, "resume", {});
    assert.equal((await draining).state, "drained");
    assert.equal((await resuming).state, "ready");
    assert.equal((await control(f.socket, "status")).state, "ready");
    f.harness.request(9, "tools/list");
    await f.harness.waitResponse(9, "request after drain and resume race");
  });

  it("waits for resume before draining again", async () => {
    const f = await startHarness(0, { replayDelayMs: 200 });
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    assert.equal((await control(f.socket, "drain", { leaseMs: 5000 })).state, "drained");
    writeLaunch(f.dir, f.childB);
    const resuming = control(f.socket, "resume", {});
    await waitUntil(async () => (await control(f.socket, "status")).state === "resuming", "resume in progress");
    const draining = control(f.socket, "drain", { leaseMs: 5000 });
    assert.equal((await resuming).state, "ready");
    assert.equal((await draining).state, "drained");
    assert.equal((await control(f.socket, "status")).childPid, null);
    assert.equal((await control(f.socket, "resume", {})).state, "ready");
  });

  it("can drain a session whose child has already gone", async () => {
    const f = freshDir();
    cleanupDirs.push(f.dir);
    const session = new ProxySession({ configDir: f.dir, appId: "app1", nonce: "n", sendClient: () => {}, onState: () => {} });
    assert.equal((await session.drain(5000)).state, "drained");
    await session.close();
  });

  it("does not spawn a child after close during resume", async () => {
    const f = freshDir();
    cleanupDirs.push(f.dir);
    const session = new ProxySession({ configDir: f.dir, appId: "app1", nonce: "n", sendClient: () => {}, onState: () => {} });
    let release!: (launch: Json) => void;
    const launch = new Promise<Json>((resolve) => { release = resolve; });
    let spawned = 0;
    session.loadLaunch = () => launch;
    session.spawn = () => { spawned += 1; };
    const resuming = session.resume();
    const rejected = assert.rejects(resuming, /proxy closed/);
    await session.close();
    release({ appId: "app1", exe: process.execPath, cli: f.childA, electron: false });
    await rejected;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(spawned, 0);
    assert.equal(session.child, null);
  });

  it("allows resume to recover after a failed child launch", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    assert.equal((await control(f.socket, "drain", { leaseMs: 5000 })).state, "drained");
    writeLaunch(f.dir, join(f.dir, "missing.mjs"));
    await assert.rejects(control(f.socket, "resume", {}));
    writeLaunch(f.dir, f.childB);
    assert.equal((await control(f.socket, "resume", {})).state, "ready");
    f.harness.request(9, "tools/list");
    assert.deepEqual((await f.harness.waitResponse(9, "request after retrying resume")).result.tools.map((tool: Json) => tool.name), ["toolA", "toolB"]);
  });

  it("rejects an initialize replay error and allows a clean retry", async () => {
    const f = await startHarness(0, { replayError: true });
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    assert.equal((await control(f.socket, "drain", { leaseMs: 5000 })).state, "drained");
    writeLaunch(f.dir, f.childB);
    await assert.rejects(control(f.socket, "resume", {}), /replay rejected/);
    assert.equal((await control(f.socket, "status")).state, "failed");
    writeLaunch(f.dir, f.childA);
    assert.equal((await control(f.socket, "resume", {})).state, "ready");
  });

  it("times out a silent initialize replay and allows a clean retry", async () => {
    const f = await startHarness(0, { silentReplay: true });
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    assert.equal((await control(f.socket, "drain", { leaseMs: 5000 })).state, "drained");
    writeLaunch(f.dir, f.childB);
    await assert.rejects(control(f.socket, "resume", {}), /replay timed out/);
    assert.equal((await control(f.socket, "status")).state, "failed");
    writeLaunch(f.dir, f.childA);
    assert.equal((await control(f.socket, "resume", {})).state, "ready");
  });

  it("fails requests after an unexpected child exit and recovers on resume", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    const childPid = (await control(f.socket, "status")).childPid as number;
    process.kill(childPid, "SIGTERM");
    await waitUntil(async () => (await control(f.socket, "status")).state === "failed", "unexpected child exit");
    f.harness.request(9, "tools/list");
    assert.match((await f.harness.waitResponse(9, "request without a child")).error.message, /not running/);
    assert.equal((await control(f.socket, "resume", {})).state, "ready");
    f.harness.request(10, "tools/list");
    await f.harness.waitResponse(10, "request after recovering an unexpected exit");
  });

  it("cleans the instance when startup rejects a launch for another app", async () => {
    const f = freshDir();
    cleanupDirs.push(f.dir);
    const launch = JSON.parse(readFileSync(join(f.dir, "mcp", "launch.json"), "utf8"));
    writeFileSync(join(f.dir, "mcp", "launch.json"), JSON.stringify({ ...launch, appId: "other" }));
    const harness = new ProxyHarness(f.dir);
    cleanupHarnesses.push(harness);
    assert.equal(await harness.exited, 1);
    assert.match(harness.stderr, /appId does not match/);
    assert.equal(readRecord(f.dir), null);
  });

  it("keeps writing instance updates after a transient registry failure", async () => {
    const f = freshDir();
    cleanupDirs.push(f.dir);
    const registry = new InstanceRegistry(f.dir, "app1", "nonce", "/tmp/unused.sock");
    await assert.rejects(registry.update({ state: "starting" }));
    mkdirSync(instancesDir(f.dir), { recursive: true });
    await registry.update({ state: "ready" });
    assert.equal(readRecord(f.dir)?.state, "ready");
    await registry.remove();
    assert.equal(readRecord(f.dir), null);
  });

  it("queues requests during drain, honors cancellation, answers ping, flushes after resume", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    f.harness.request(5, "tools/call", { name: "toolA", arguments: {} });
    await waitActive(f.socket, 1, "active request tracked");
    const draining = control(f.socket, "drain", { leaseMs: 5000 });
    await waitUntil(async () => (await control(f.socket, "status")).state === "draining", "draining before queued requests");
    f.harness.request(10, "tools/list");
    f.harness.request(11, "ping");
    f.harness.request(12, "tools/list");
    f.harness.notify("notifications/cancelled", { requestId: 10 });
    f.harness.notify("notifications/cancelled", { requestId: 5 });
    const ping = await f.harness.waitResponse(11, "ping during drain");
    assert.ok(ping.result, "ping answered by the proxy itself");
    await waitUntil(() => readLog(f.logA).some((msg) => msg.method === "notifications/cancelled" && msg.params?.requestId === 5), "active cancellation forwarded");
    assert.equal((await draining).ok, true, "cancelling the last active request completes the drain");
    writeLaunch(f.dir, f.childB);
    assert.equal((await control(f.socket, "resume", {})).ok, true);
    const flushed = await f.harness.waitResponse(12, "queued request flushed after resume");
    assert.deepEqual(flushed.result.tools.map((tool: Json) => tool.name), ["toolA", "toolB"]);
    assert.equal(readLog(f.logB).some((msg) => msg.id === 10), false, "cancelled request never reaches the child");
  });

  it("drains at once when the only active request was cancelled and never answered", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    f.harness.request(5, "tools/call", { name: "hang", arguments: {} });
    await waitActive(f.socket, 1, "hanging request tracked");
    f.harness.notify("notifications/cancelled", { requestId: 5 });
    await waitActive(f.socket, 0, "cancelled request leaves pending");
    const drained = await control(f.socket, "drain", { leaseMs: 600_000 });
    assert.equal(drained.ok, true);
    assert.equal((await control(f.socket, "status")).state, "drained");
  });

  it("completes a draining drain when the last active request is cancelled", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    f.harness.request(5, "tools/call", { name: "hang", arguments: {} });
    await waitActive(f.socket, 1, "hanging request tracked");
    const draining = control(f.socket, "drain", { leaseMs: 600_000 });
    await waitUntil(async () => (await control(f.socket, "status")).state === "draining", "draining");
    f.harness.notify("notifications/cancelled", { requestId: 5 });
    assert.equal((await draining).ok, true);
  });

  it("relays a 20 MiB response line and survives an oversize line", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    const bytes = 20 * 1024 * 1024;
    f.harness.request(6, "tools/call", { name: "big", arguments: { bytes } });
    const big = await f.harness.waitResponse(6, "20 MiB response");
    assert.equal(big.result.content[0].text.length, bytes);
    f.harness.request(7, "tools/call", { name: "junk", arguments: { bytes: 65 * 1024 * 1024 } });
    assert.deepEqual((await f.harness.waitResponse(7, "response after oversize line")).result, {});
    f.harness.request(8, "tools/list");
    assert.ok((await f.harness.waitResponse(8, "next request")).result.tools);
    assert.match(f.harness.stderr, /line dropped/);
    assert.notEqual((await control(f.socket, "status")).state, "failed");
  });

  it("replays the handshake with a proxy-owned id and swallows its response", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    f.harness.request(5, "tools/call", { name: "toolA", arguments: {} });
    await waitActive(f.socket, 1, "active request tracked");
    writeFileSync(f.gateA, "go");
    const draining = control(f.socket, "drain", { leaseMs: 5000 });
    await f.harness.waitResponse(5, "slow request response");
    assert.equal((await draining).ok, true);
    writeLaunch(f.dir, f.childB);
    assert.equal((await control(f.socket, "resume", {})).ok, true);
    f.harness.request(20, "tools/list");
    await f.harness.waitResponse(20, "tools/list after resume");
    const log = readLog(f.logB);
    assert.equal(log[0]!.method, "initialize");
    assert.notEqual(log[0]!.id, 1);
    assert.ok(String(log[0]!.id).startsWith("__proxy_init"), "replayed initialize uses a proxy-owned id");
    assert.equal(log[1]!.method, "notifications/initialized");
    assert.equal(log.some((msg) => msg.method === "notifications/tools/list_changed"), false, "list_changed is not sent to the child");
    assert.equal(f.harness.notifications.some((msg) => msg.method === "notifications/tools/list_changed"), true, "the client is told to refresh tools");
    assert.equal([...f.harness.responses.keys()].some((id) => String(id).startsWith("__proxy_init")), false, "replayed initialize response is swallowed");
  });

  it("expires the drain lease without killing the child and recovers", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    f.harness.request(5, "tools/call", { name: "toolA", arguments: {} });
    await waitActive(f.socket, 1, "active request tracked");
    const childPid = (await control(f.socket, "status")).childPid as number;
    await assert.rejects(control(f.socket, "drain", { leaseMs: 300 }), (error: Json) => error.code === "drain_timeout");
    const status = await control(f.socket, "status");
    assert.equal(status.state, "ready");
    assert.equal(status.childPid, childPid, "the child is left running, never killed");
    writeFileSync(f.gateA, "go");
    const slow = await f.harness.waitResponse(5, "slow request still answered by the original child");
    assert.equal(slow.result.content[0].text, "fakeA");
    f.harness.request(20, "tools/list");
    const list = await f.harness.waitResponse(20, "follow-up request after lease expiry");
    assert.deepEqual(list.result.tools.map((tool: Json) => tool.name), ["toolA"]);
  });

  it("rejects control calls bound to another appId and leaves the child running", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    const hello = await control(f.socket, "hello", {});
    assert.equal(hello.proto, 1);
    assert.equal(hello.appId, "app1");
    assert.equal(hello.nonce, f.record.nonce);
    assert.equal(hello.pid, f.harness.child.pid);
    const childPid = hello.childPid as number;
    await assert.rejects(control(f.socket, "drain", { leaseMs: 1000, appId: "other" }), (error: Json) => error.code === "app_mismatch");
    await assert.rejects(control(f.socket, "resume", { appId: "other" }), (error: Json) => error.code === "app_mismatch");
    const status = await control(f.socket, "status");
    assert.equal(status.childPid, childPid, "the child survives foreign app control");
  });

  it("cleans up the child, socket and record when the client stdin closes", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    const childPid = (await control(f.socket, "status")).childPid as number;
    f.harness.closeStdin();
    await waitUntil(() => !isAlive(childPid), "child terminated on EOF");
    await waitUntil(() => readRecord(f.dir) === null, "instance record removed");
    await waitUntil(() => !existsSync(f.socket), "control socket removed");
    assert.equal(readLog(f.logA).some((msg) => msg.method === "initialize"), true, "the child had a session");
  });

  it("settles an active drain and exits when the client disconnects", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    f.harness.request(5, "tools/call", { name: "toolA", arguments: {} });
    await waitActive(f.socket, 1, "active request before disconnect");
    const draining = control(f.socket, "drain", { leaseMs: 5000 });
    f.harness.closeStdin();
    await assert.rejects(draining);
    await waitUntil(() => f.harness.exitCode !== null, "proxy exit with an active control socket");
    assert.equal(f.harness.exitCode, 0);
  });

  it("uses a numeric exit status for SIGTERM cleanup", async () => {
    const f = await startHarness();
    cleanupDirs.push(f.dir);
    await handshake(f.harness);
    process.kill(f.harness.child.pid!, "SIGTERM");
    assert.equal(await f.harness.exited, 143);
    assert.equal(readRecord(f.dir), null);
  });

  it("keeps one MCP SDK client connection across a child swap", async () => {
    const f = freshDir();
    cleanupDirs.push(f.dir);
    const transport = new StdioClientTransport({ command: process.execPath, args: [PROXY, "--config", f.dir, "--app", "app1"] });
    let closed = false;
    transport.onclose = () => { closed = true; };
    const client = new Client({ name: "t", version: "1.0.0" });
    await client.connect(transport);
    const socket = (await waitRecord(f.dir)).socket as string;
    const first = await client.listTools();
    assert.deepEqual(first.tools.map((tool) => tool.name), ["toolA"]);
    const slow = client.callTool({ name: "toolA", arguments: {} });
    await Promise.race([
      waitActive(socket, 1, "active request tracked from SDK client"),
      slow.then(() => { throw new Error("SDK slow call completed before it was tracked"); },
        (error) => { throw error; }),
    ]);
    const update = createMcpUpdate({ configDir: f.dir, appId: "app1", logger: console });
    const draining = update.drain(5000);
    writeFileSync(f.gateA, "go");
    const slowResult = (await slow) as Json;
    assert.equal(slowResult.content[0].text, "fakeA");
    await draining;
    writeLaunch(f.dir, f.childB);
    await update.resume();
    const second = await client.listTools();
    assert.deepEqual(second.tools.map((tool) => tool.name), ["toolA", "toolB"]);
    assert.equal(closed, false, "the client transport stayed open across the child swap");
    await client.close();
  });
});
