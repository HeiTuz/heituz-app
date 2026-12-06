import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createMcpUpdate } from "../desktop/lib/mcp-update.mjs";

type Reply = { [key: string]: unknown };
type Request = { id: number; method: string; params: unknown };

class FakeSocket {
  writes: string[] = [];
  dataHandlers: ((chunk: unknown) => void)[] = [];
  errorHandlers: ((error: Error) => void)[] = [];
  ended = false;
  destroyed = false;
  script: ((request: Request) => Reply | null) | null = null;

  on(event: string, handler: (value: any) => void) {
    (event === "data" ? this.dataHandlers : this.errorHandlers).push(handler);
    return this;
  }

  removeListener(event: string, handler: (value: any) => void) {
    const handlers = event === "data" ? this.dataHandlers : this.errorHandlers;
    const at = handlers.indexOf(handler);
    if (at >= 0) handlers.splice(at, 1);
    return this;
  }

  write(data: string) {
    this.writes.push(data);
    for (const line of data.split("\n")) {
      if (!line.trim()) continue;
      const request = JSON.parse(line) as Request;
      const reply = this.script?.(request);
      if (reply) this.reply({ ...reply, id: request.id });
    }
  }

  reply(reply: Reply) {
    const chunk = Buffer.from(JSON.stringify(reply) + "\n");
    for (const handler of [...this.dataHandlers]) handler(chunk);
  }

  fail(code: string) {
    const error = new Error(`fake socket error ${code}`) as Error & { code?: string };
    error.code = code;
    for (const handler of [...this.errorHandlers]) handler(error);
  }

  end() { this.ended = true; }
  destroy() { this.destroyed = true; }
}

const ok = (extra: Reply = {}): Reply => ({ ok: true, ...extra });
const refused = (message: string): Reply => ({ ok: false, error: { code: "busy", message } });

type InstanceSeed = { nonce: string; pid: number; appId: string; socket: string; childPid?: number };

async function makeConfigDir(instances: InstanceSeed[], launch?: { exe: string; cli: string }) {
  const configDir = await mkdtemp(join(tmpdir(), "imggen2-mcp-update-"));
  await mkdir(join(configDir, "mcp", "instances"), { recursive: true });
  for (const instance of instances) {
    await writeFile(join(configDir, "mcp", "instances", instance.nonce + ".json"), JSON.stringify(instance));
  }
  if (launch) await writeFile(join(configDir, "mcp", "launch.json"), JSON.stringify(launch));
  return configDir;
}

function harness(configDir: string, options: {
  sockets?: Map<string, FakeSocket>;
  psLines?: string[];
  alive?: (pid: number) => boolean;
  terminateTimeoutMs?: number;
} = {}) {
  const connects: string[] = [];
  const killed: { pid: number; signal: string }[] = [];
  const errors: string[] = [];
  const sockets = options.sockets ?? new Map();
  const psLines = options.psLines ?? [];
  const alive = options.alive ?? (() => false);
  const update = createMcpUpdate({
    configDir,
    appId: "appA",
    logger: { error: (value: unknown) => errors.push(String(value)) },
    fs: { readFile, readdir, unlink: rm } as any,
    connect: (socketPath: string) => {
      connects.push(socketPath);
      const socket = sockets.get(socketPath);
      if (!socket) throw Object.assign(new Error("no listener"), { code: "ECONNREFUSED" });
      return socket as any;
    },
    ps: async () => psLines.join("\n"),
    kill: (pid: number, signal: string) => { killed.push({ pid, signal }); },
    isAlive: (pid: number) => alive(pid),
    delay: async () => {},
    requestTimeoutMs: 500,
    terminateTimeoutMs: 5_000,
    ...(options.terminateTimeoutMs === undefined ? {} : { terminateTimeoutMs: options.terminateTimeoutMs }),
  });
  return { update, connects, killed, errors };
}

const recordFile = (configDir: string, nonce: string) => join(configDir, "mcp", "instances", nonce + ".json");
const exists = async (path: string) => {
  try { await readFile(path, "utf8"); return true; } catch { return false; }
};

const drainRequests = (socket: FakeSocket) => socket.writes.flatMap((data) => data.split("\n").filter(Boolean)).map((line) => JSON.parse(line) as Request);

describe("desktop mcp-update drain", () => {
  it("sends hello, then drain, and waits for the drain response", async () => {
    const socket = new FakeSocket();
    socket.script = (request) => request.method === "hello"
      ? ok({ proto: 1, nonce: "n1", appId: "appA" })
      : ok();
    const configDir = await makeConfigDir([{ nonce: "n1", pid: 111, appId: "appA", socket: "/fake/n1.sock", childPid: 700 }]);
    const { update, connects, killed } = harness(configDir, { sockets: new Map([["/fake/n1.sock", socket]]) });

    await update.drain(1_500);

    assert.deepEqual(connects, ["/fake/n1.sock"]);
    const requests = drainRequests(socket);
    assert.deepEqual(requests.map((request) => request.method), ["hello", "drain"]);
    assert.deepEqual(requests[1]?.params, { leaseMs: 1_500 });
    assert.deepEqual(killed, []);
    assert.equal(await exists(recordFile(configDir, "n1")), true);
    assert.equal(socket.ended, true);
  });

  it("resumes the drained instance and then throws when another instance refuses to drain", async () => {
    const good = new FakeSocket();
    good.script = (request) => request.method === "hello" ? ok({ proto: 1, nonce: "n1", appId: "appA" }) : ok();
    const busy = new FakeSocket();
    busy.script = (request) => request.method === "hello"
      ? ok({ proto: 1, nonce: "n2", appId: "appA" })
      : refused("MCP still busy");
    const configDir = await makeConfigDir([
      { nonce: "n1", pid: 111, appId: "appA", socket: "/fake/n1.sock", childPid: 700 },
      { nonce: "n2", pid: 222, appId: "appA", socket: "/fake/n2.sock", childPid: 701 },
    ], { exe: "/app/electron", cli: "/app/cli.js" });
    const { update, killed } = harness(configDir, {
      sockets: new Map([["/fake/n1.sock", good], ["/fake/n2.sock", busy]]),
      psLines: [" 800 /app/electron /app/cli.js mcp"],
    });

    await assert.rejects(update.drain(), /MCP still busy/);

    assert.deepEqual(drainRequests(good).map((request) => request.method), ["hello", "drain", "hello", "resume"], "the drained instance is resumed before the error propagates");
    assert.deepEqual(killed, [], "an update that will abort must not terminate legacy processes");
    assert.equal(await exists(recordFile(configDir, "n1")), true);
    assert.equal(await exists(recordFile(configDir, "n2")), true);
  });

  it("controls only instances with the same appId and leaves other records untouched", async () => {
    const ours = new FakeSocket();
    ours.script = (request) => request.method === "hello" ? ok({ proto: 1, nonce: "n1", appId: "appA" }) : ok();
    const other = new FakeSocket();
    other.script = () => { throw new Error("must not be connected"); };
    const configDir = await makeConfigDir([
      { nonce: "n1", pid: 111, appId: "appA", socket: "/fake/n1.sock" },
      { nonce: "n9", pid: 999, appId: "appB", socket: "/fake/n9.sock" },
    ]);
    await writeFile(recordFile(configDir, "junk"), "{ not json");
    const { update, connects } = harness(configDir, { sockets: new Map([["/fake/n1.sock", ours], ["/fake/n9.sock", other]]) });

    await update.drain();

    assert.deepEqual(connects, ["/fake/n1.sock"]);
    assert.equal(await exists(recordFile(configDir, "n9")), true, "another app's record is never removed");
    assert.equal(await exists(recordFile(configDir, "junk")), true, "an unattributable record is never removed");
  });

  it("removes a stale record without signalling its pid", async () => {
    const configDir = await makeConfigDir([{ nonce: "n1", pid: 4242, appId: "appA", socket: "/fake/missing.sock" }]);
    const { update, connects, killed } = harness(configDir);

    await update.drain();

    assert.deepEqual(connects, ["/fake/missing.sock"]);
    assert.deepEqual(killed, []);
    assert.equal(await exists(recordFile(configDir, "n1")), false);
  });

  it("removes the record and skips the control request when hello does not match", async () => {
    const wrongProto = new FakeSocket();
    wrongProto.script = () => ok({ proto: 2, nonce: "n1", appId: "appA" });
    const wrongNonce = new FakeSocket();
    wrongNonce.script = () => ok({ proto: 1, nonce: "other", appId: "appA" });
    const configDir = await makeConfigDir([
      { nonce: "n1", pid: 111, appId: "appA", socket: "/fake/n1.sock" },
      { nonce: "n2", pid: 222, appId: "appA", socket: "/fake/n2.sock" },
    ]);
    const { update, connects, killed } = harness(configDir, { sockets: new Map([["/fake/n1.sock", wrongProto], ["/fake/n2.sock", wrongNonce]]) });

    await update.drain();

    assert.deepEqual(connects, ["/fake/n1.sock", "/fake/n2.sock"]);
    for (const socket of [wrongProto, wrongNonce]) {
      assert.deepEqual(drainRequests(socket).map((request) => request.method), ["hello"], "nothing is drained past a failed hello");
    }
    assert.deepEqual(killed, []);
    assert.equal(await exists(recordFile(configDir, "n1")), false);
    assert.equal(await exists(recordFile(configDir, "n2")), false);
  });

  it("treats a socket error arriving after connect as a stale record", async () => {
    const socket = new FakeSocket();
    socket.script = () => {
      queueMicrotask(() => socket.fail("ECONNREFUSED"));
      return null;
    };
    const configDir = await makeConfigDir([{ nonce: "n1", pid: 111, appId: "appA", socket: "/fake/n1.sock" }]);
    const { update, killed } = harness(configDir, { sockets: new Map([["/fake/n1.sock", socket]]) });

    await update.drain();

    assert.deepEqual(killed, []);
    assert.equal(await exists(recordFile(configDir, "n1")), false);
  });
});

describe("desktop mcp-update legacy direct processes", () => {
  const electron = "/app/electron";
  const cli = "/app/cli.js";

  it("terminates only ps lines with both bundle paths ending in ' mcp'", async () => {
    const socket = new FakeSocket();
    socket.script = (request) => request.method === "hello" ? ok({ proto: 1, nonce: "n1", appId: "appA" }) : ok();
    const configDir = await makeConfigDir([
      { nonce: "n1", pid: 111, appId: "appA", socket: "/fake/n1.sock", childPid: 700 },
      { nonce: "n9", pid: 999, appId: "appB", socket: "/fake/n9.sock", childPid: 701 },
    ], { exe: electron, cli });
    const { update, killed } = harness(configDir, {
      sockets: new Map([["/fake/n1.sock", socket]]),
      psLines: [
        " 800 /app/electron /app/cli.js mcp",
        " 801 /app/electron /app/cli.js serve",
        " 802 /other/electron /app/cli.js mcp",
        " 803 /app/electron /app/cli.js mcp2",
        " 700 /app/electron /app/cli.js mcp",
        " 701 /app/electron /app/cli.js mcp",
        " 111 node /proxy/mcp-proxy.mjs",
      ],
    });

    await update.drain();

    assert.deepEqual(killed, [{ pid: 800, signal: "SIGTERM" }], "proxy instances, proxy children and other apps' children are spared");
    assert.equal(await exists(recordFile(configDir, "n9")), true, "another app's instance is never controlled");
  });

  it("re-verifies the pid command before signalling and skips a changed or vanished process", async () => {
    const configDir = await makeConfigDir([], { exe: electron, cli });
    let snapshot = 0;
    const noKill = (pid: number) => { throw new Error(`must not signal ${pid}`); };
    const flaky = createMcpUpdate({
      configDir, appId: "appA",
      logger: { error: () => {} },
      fs: { readFile, readdir, unlink: rm } as any,
      connect: () => { throw Object.assign(new Error("no listener"), { code: "ECONNREFUSED" }); },
      ps: async () => (snapshot += 1) === 1
        ? " 801 /app/electron /app/cli.js serve\n 802 /app/electron /app/cli.js mcp"
        : " 801 /app/electron /app/cli.js serve\n 802 /app/electron /app/cli.js serve",
      kill: noKill,
      isAlive: () => false,
      delay: async () => {},
    });
    await flaky.drain();

    // The recheck must observe the process table again, not reuse the first snapshot.
    const killed: { pid: number; signal: string }[] = [];
    const stable = createMcpUpdate({
      configDir, appId: "appA",
      logger: { error: () => {} },
      fs: { readFile, readdir, unlink: rm } as any,
      connect: () => { throw Object.assign(new Error("no listener"), { code: "ECONNREFUSED" }); },
      ps: async () => " 803 /app/electron /app/cli.js mcp",
      kill: (pid: number, signal: string) => { killed.push({ pid, signal }); },
      isAlive: () => false,
      delay: async () => {},
    });
    await stable.drain();

    assert.deepEqual(killed, [{ pid: 803, signal: "SIGTERM" }]);
    assert.equal(snapshot, 2, "the changed process was skipped after a fresh recheck");
  });

  it("waits for the SIGTERM exit and never sends KILL", async () => {
    const configDir = await makeConfigDir([], { exe: electron, cli });
    const { update, killed } = harness(configDir, {
      psLines: [" 800 /app/electron /app/cli.js mcp"],
      alive: () => true,
      terminateTimeoutMs: 50,
    });

    await assert.rejects(update.drain(), /800 did not exit after SIGTERM/);

    assert.deepEqual(killed, [{ pid: 800, signal: "SIGTERM" }]);
  });

  it("finishes once the terminated process is observed to exit", async () => {
    const configDir = await makeConfigDir([], { exe: electron, cli });
    let exited = false;
    const killed: { pid: number; signal: string }[] = [];
    const update = createMcpUpdate({
      configDir, appId: "appA",
      logger: { error: () => {} },
      fs: { readFile, readdir, unlink: rm } as any,
      connect: () => { throw Object.assign(new Error("no listener"), { code: "ECONNREFUSED" }); },
      ps: async () => " 800 /app/electron /app/cli.js mcp",
      kill: (pid: number, signal: string) => { exited = true; killed.push({ pid, signal }); },
      isAlive: () => !exited,
      delay: async () => {},
    });

    await update.drain();

    assert.deepEqual(killed, [{ pid: 800, signal: "SIGTERM" }]);
  });
});

describe("desktop mcp-update resume", () => {
  it("resumes every instance, logs failures and still resolves", async () => {
    const good = new FakeSocket();
    good.script = (request) => request.method === "hello" ? ok({ proto: 1, nonce: "n1", appId: "appA" }) : ok();
    const broken = new FakeSocket();
    broken.script = (request) => request.method === "hello" ? ok({ proto: 1, nonce: "n2", appId: "appA" }) : refused("child restart failed");
    const configDir = await makeConfigDir([
      { nonce: "n1", pid: 111, appId: "appA", socket: "/fake/n1.sock" },
      { nonce: "n2", pid: 222, appId: "appA", socket: "/fake/n2.sock" },
    ]);
    const { update, errors } = harness(configDir, { sockets: new Map([["/fake/n1.sock", good], ["/fake/n2.sock", broken]]) });

    await update.resume();

    assert.deepEqual(drainRequests(good).map((request) => request.method), ["hello", "resume"]);
    assert.deepEqual(drainRequests(broken).map((request) => request.method), ["hello", "resume"]);
    assert.equal(errors.some((error) => error.includes("resume failed for instance n2") && error.includes("child restart failed")), true);
    assert.equal(await exists(recordFile(configDir, "n1")), true);
    assert.equal(await exists(recordFile(configDir, "n2")), true);
  });
});
