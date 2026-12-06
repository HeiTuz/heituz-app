import { spawn } from "node:child_process";
import { createLineReader, writeMessage } from "./rpc.mjs";
import { readLaunch } from "./registry.mjs";

const CHILD_EXIT_TIMEOUT_MS = 5_000;
const HANDSHAKE_TIMEOUT_MS = 10_000;

export class ProxySession {
  constructor({ configDir, appId, nonce, sendClient, onState }) {
    this.configDir = configDir;
    this.appId = appId;
    this.nonce = nonce;
    this.sendClient = sendClient;
    this.onState = onState;
    this.state = "starting";
    this.child = null;
    this.pending = new Set();
    this.queue = [];
    this.initialize = null;
    this.initialized = null;
    this.replayId = null;
    this.replaySequence = 0;
    this.drainWaiter = null;
    this.resumeWaiter = null;
    this.leaseTimer = null;
    this.exitTimer = null;
    this.replayTimer = null;
    this.stopping = false;
    this.closing = false;
  }

  status() {
    return { proto: 1, nonce: this.nonce, pid: process.pid, appId: this.appId,
      state: this.state, active: this.pending.size, queued: this.queue.length,
      childPid: this.child?.pid ?? null };
  }

  report() { this.onState(this.status()); }

  async start() {
    this.spawn(await this.loadLaunch());
    this.state = "ready";
    this.report();
  }

  async loadLaunch() {
    const launch = await readLaunch(this.configDir);
    if (launch.appId !== this.appId) throw new Error("MCP launch appId does not match this proxy");
    return launch;
  }

  spawn(launch) {
    const env = { ...process.env };
    if (launch.electron) env.ELECTRON_RUN_AS_NODE = "1";
    this.stopping = false;
    clearTimeout(this.replayTimer);
    this.replayId = null;
    const child = spawn(launch.exe, [launch.cli, "mcp"], { env, stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    child.stdout.on("data", createLineReader((msg) => {
      if (this.child === child) this.onChild(msg);
    }, (error) => process.stderr.write(`MCP child stdout line dropped: ${error.message}\n`)));
    child.stderr.on("data", (chunk) => process.stderr.write(chunk));
    child.stdin.on("error", (error) => this.fail(error, child));
    child.on("error", (error) => this.fail(error, child));
    child.on("exit", () => this.onChildExit(child));
    this.report();
  }

  onClient(msg) {
    if (msg.method === "initialize" && !this.initialize) this.initialize = msg;
    if (msg.method === "notifications/initialized") this.initialized = msg;
    if (this.state === "draining" || this.state === "drained" || this.state === "resuming") {
      this.queueClient(msg);
      return;
    }
    this.forward(msg);
  }

  queueClient(msg) {
    if (msg.method === "ping" && msg.id !== undefined) {
      this.sendClient({ jsonrpc: "2.0", id: msg.id, result: {} });
      return;
    }
    if (msg.method === "notifications/cancelled") {
      const requestId = msg.params?.requestId;
      this.queue = this.queue.filter((entry) => entry.id !== requestId);
      if (this.pending.has(requestId)) {
        // SDK servers never answer a cancelled request; a late response is still relayed and ignored by the client.
        if (this.child) writeMessage(this.child.stdin, msg);
        this.pending.delete(requestId);
        if (this.state === "draining" && this.pending.size === 0) this.stopChild();
      }
    } else this.queue.push(msg);
    this.report();
  }

  rejectClient(msg, error) {
    if (msg.id !== undefined && msg.method) {
      this.sendClient({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: error.message } });
    }
  }

  forward(msg) {
    if (!this.child || this.state === "failed") {
      this.rejectClient(msg, new Error("MCP child is not running"));
      return;
    }
    if (msg.id !== undefined && msg.method) this.pending.add(msg.id);
    writeMessage(this.child.stdin, msg);
    if (msg.method === "notifications/cancelled") this.pending.delete(msg.params?.requestId);
    this.report();
  }

  onChild(msg) {
    if (this.replayId !== null && msg.id === this.replayId) {
      clearTimeout(this.replayTimer);
      this.replayId = null;
      if (msg.error) {
        this.fail(new Error(msg.error.message ?? "MCP initialize replay failed"));
        return;
      }
      writeMessage(this.child.stdin, this.initialized);
      this.sendClient({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
      this.completeResume();
      return;
    }
    // Server-to-client requests have their own id space and must not complete a client request.
    if (msg.id !== undefined && !msg.method) this.pending.delete(msg.id);
    this.sendClient(msg);
    if (this.state === "draining" && this.pending.size === 0) this.stopChild();
    this.report();
  }

  flush() {
    const queued = this.queue;
    this.queue = [];
    for (const msg of queued) this.forward(msg);
    this.report();
  }

  drain(leaseMs) {
    if (this.drainWaiter) return this.drainWaiter.promise;
    if (this.resumeWaiter || this.state === "resuming") return this.resume().then(() => this.drain(leaseMs));
    if (this.state === "drained") return Promise.resolve(this.status());
    this.state = "draining";
    this.report();
    const waiter = this.drainWaiter = this.waiter();
    this.leaseTimer = setTimeout(() => this.expireDrain(), leaseMs);
    if (this.pending.size === 0) this.stopChild();
    return waiter.promise;
  }

  stopChild() {
    if (!this.child) return this.finishDrain();
    if (this.stopping) return;
    this.stopping = true;
    try { this.child.kill("SIGTERM"); }
    catch (error) { this.fail(error, this.child); return; }
    this.exitTimer = setTimeout(() => this.fail(new Error("MCP child did not exit after SIGTERM")), CHILD_EXIT_TIMEOUT_MS);
  }

  onChildExit(child) {
    if (this.child !== child) return;
    clearTimeout(this.exitTimer);
    if (this.stopping) {
      this.child = null;
      this.stopping = false;
      this.finishDrain();
      if (this.resumeWaiter) void this.beginResume();
      return;
    }
    if (!this.closing) this.fail(new Error("MCP child exited unexpectedly"), child);
    else this.child = null;
  }

  finishDrain() {
    this.state = "drained";
    this.report();
    this.drainWaiter?.resolve(this.status());
    this.drainWaiter = null;
  }

  expireDrain() {
    this.leaseTimer = null;
    const waiter = this.drainWaiter;
    this.drainWaiter = null;
    const error = new Error("MCP drain lease expired");
    error.code = "drain_timeout";
    waiter?.reject(error);
    if (this.state === "drained" || this.stopping) {
      void this.resume().catch(() => {});
      return;
    }
    this.state = "ready";
    this.flush();
    this.report();
  }

  resume() {
    clearTimeout(this.leaseTimer);
    this.leaseTimer = null;
    if (this.resumeWaiter) return this.resumeWaiter.promise;
    if (this.stopping) {
      this.state = "resuming";
      this.resumeWaiter = this.waiter();
      this.report();
      return this.resumeWaiter.promise;
    }
    if (this.child && this.state !== "drained" && this.state !== "failed") {
      this.state = "ready";
      this.flush();
      return Promise.resolve(this.status());
    }
    this.state = "resuming";
    this.resumeWaiter = this.waiter();
    this.report();
    void this.beginResume();
    return this.resumeWaiter.promise;
  }

  async beginResume() {
    try {
      const launch = await this.loadLaunch();
      if (this.closing) return;
      this.spawn(launch);
      if (!this.initialize || !this.initialized) {
        this.completeResume();
        return;
      }
      this.replayId = "__proxy_init" + (++this.replaySequence);
      this.replayTimer = setTimeout(() => this.fail(new Error("MCP initialize replay timed out")), HANDSHAKE_TIMEOUT_MS);
      writeMessage(this.child.stdin, { ...this.initialize, id: this.replayId });
    } catch (error) { this.fail(error); }
  }

  completeResume() {
    clearTimeout(this.replayTimer);
    this.state = "ready";
    this.flush();
    const waiter = this.resumeWaiter;
    this.resumeWaiter = null;
    waiter?.resolve(this.status());
    this.report();
  }

  async close() {
    if (this.closing) return;
    this.closing = true;
    clearTimeout(this.leaseTimer);
    clearTimeout(this.exitTimer);
    clearTimeout(this.replayTimer);
    const error = new Error("MCP proxy closed");
    error.code = "proxy_closed";
    this.drainWaiter?.reject(error);
    this.drainWaiter = null;
    this.resumeWaiter?.reject(error);
    this.resumeWaiter = null;
    this.pending.clear();
    this.queue = [];
    this.child?.kill("SIGTERM");
  }

  fail(error, child = this.child) {
    if (child && this.child !== child) return;
    const activeChild = this.child;
    this.child = null;
    if (activeChild?.exitCode === null) {
      try { activeChild.kill("SIGTERM"); }
      catch { /* The failing child may already have exited. */ }
    }
    this.stopping = false;
    clearTimeout(this.exitTimer);
    clearTimeout(this.replayTimer);
    this.replayId = null;
    this.state = "failed";
    for (const id of this.pending) {
      this.sendClient({ jsonrpc: "2.0", id, error: { code: -32000, message: error.message } });
    }
    this.pending.clear();
    for (const msg of this.queue) this.rejectClient(msg, error);
    this.queue = [];
    this.drainWaiter?.reject(error);
    this.drainWaiter = null;
    this.resumeWaiter?.reject(error);
    this.resumeWaiter = null;
    this.report();
  }

  waiter() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  }
}
