import { execFile } from "node:child_process";
import { readFile, readdir, unlink } from "node:fs/promises";
import { connect as defaultConnect } from "node:net";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_DRAIN_LEASE_MS = 600_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_RESUME_TIMEOUT_MS = 30_000;
const DEFAULT_TERMINATE_TIMEOUT_MS = 10_000;
const DEFAULT_POLL_INTERVAL_MS = 100;

// Socket errors that mean "nothing lives on this path any more", so the
// instance record is stale: remove the record, never signal its PID.
const STALE_CONNECT_CODES = new Set(["ECONNREFUSED", "ENOENT", "EACCES", "EPERM", "ENOTDIR", "ELOOP"]);

class McpControlError extends Error {
  constructor(code, message) {
    super(message ?? "mcp control request failed");
    this.code = code ?? "mcp_control_error";
  }
}

let nextRequestId = 0;

/** One JSON-line request/reply round trip on an open control socket. */
function request(socket, method, params, timeoutMs) {
  const id = ++nextRequestId;
  return new Promise((resolve, reject) => {
    let buffer = "";
    const decoder = new StringDecoder("utf8");
    let settled = false;
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener?.("data", onData);
      socket.removeListener?.("error", onError);
      socket.removeListener?.("close", onClose);
      settle(value);
    };
    const onData = (chunk) => {
      const from = buffer.length;
      buffer += decoder.write(chunk);
      let start = 0;
      let end = buffer.indexOf("\n", from);
      while (end >= 0) {
        const line = buffer.slice(start, end);
        start = end + 1;
        end = buffer.indexOf("\n", start);
        if (!line.trim()) continue;
        let reply;
        try { reply = JSON.parse(line); } catch { continue; }
        if (reply?.id !== id) continue;
        if (reply.ok) finish(resolve, reply);
        else finish(reject, new McpControlError(reply.error?.code, reply.error?.message));
        return;
      }
      buffer = buffer.slice(start);
    };
    const onError = (error) => finish(reject, error);
    const onClose = () => finish(reject, new Error(`mcp control ${method} socket closed`));
    const timer = setTimeout(() => {
      finish(reject, new Error(`mcp control ${method} timed out after ${timeoutMs}ms`));
      socket.destroy?.();
    }, timeoutMs);
    socket.on?.("data", onData);
    socket.on?.("error", onError);
    socket.once?.("close", onClose);
    socket.write(JSON.stringify({ id, method, params }) + "\n");
  });
}

const isStaleConnectError = (error) => STALE_CONNECT_CODES.has(error?.code);
const isStale = (error) => error?.staleInstance === true || isStaleConnectError(error);

async function removeStaleRecord(fs, file, logger) {
  try {
    await fs.unlink(file);
  } catch (error) {
    if (error?.code !== "ENOENT") logger.error?.(`[mcp-update] failed to remove stale instance record ${file}: ${error?.message ?? error}`);
  }
}

/**
 * Reads mcp/instances/*.json. Returns the records owned by this appId plus
 * every parseable record's PID pair, so legacy termination can spare all
 * proxies and their children regardless of which app owns them.
 */
async function loadInstances(deps) {
  const { configDir, appId, fs, logger } = deps;
  const dir = join(configDir, "mcp", "instances");
  let names;
  try {
    names = await fs.readdir(dir);
  } catch {
    return { ours: [], owned: [] };
  }
  const ours = [];
  const owned = [];
  const staleFiles = [];
  for (const name of names.filter((entry) => entry.endsWith(".json")).sort()) {
    const file = join(dir, name);
    let record;
    try {
      record = JSON.parse(await fs.readFile(file, "utf8"));
    } catch {
      continue; // Unreadable or not JSON: it cannot be attributed to this app, leave it alone.
    }
    if (Number.isFinite(record?.pid)) owned.push(record.pid);
    if (Number.isFinite(record?.childPid)) owned.push(record.childPid);
    if (record?.appId !== appId) continue; // Another app's instance: never touched.
    if (!Number.isFinite(record.pid) || typeof record.nonce !== "string" || !record.nonce || typeof record.socket !== "string" || !record.socket) {
      staleFiles.push(file);
      continue;
    }
    ours.push({ ...record, file });
  }
  await Promise.all(staleFiles.map((file) => removeStaleRecord(fs, file, logger)));
  return { ours, owned };
}

/** hello validates the protocol and that this socket belongs to this instance. */
async function callInstance(deps, instance, method, params) {
  const socket = deps.connect(instance.socket);
  try {
    const hello = await request(socket, "hello", {}, deps.requestTimeoutMs);
    if (hello.proto !== 1 || hello.nonce !== instance.nonce || hello.appId !== instance.appId) {
      const why = hello.proto !== 1 ? "protocol" : hello.nonce !== instance.nonce ? "nonce" : "appId";
      const stale = new Error(`instance ${instance.file} answered hello with a different ${why}`);
      stale.staleInstance = true;
      throw stale;
    }
    const timeoutMs = method === "drain"
      ? Math.max(deps.requestTimeoutMs, Number(params?.leaseMs) + 5_000)
      : Math.max(deps.requestTimeoutMs, DEFAULT_RESUME_TIMEOUT_MS);
    return await request(socket, method, params, timeoutMs);
  } finally {
    socket.end?.();
  }
}

/** Runs one control request; a stale instance only loses its record file. */
async function controlInstance(deps, instance, method, params) {
  try {
    return await callInstance(deps, instance, method, params);
  } catch (error) {
    if (!isStale(error)) throw error;
    await removeStaleRecord(deps.fs, instance.file, deps.logger);
    return undefined;
  }
}

/** Best-effort resume across instances: log failures, keep recovering the rest, never throw. */
async function resumeInstances(deps, instances) {
  const results = await Promise.allSettled(instances.map((instance) => controlInstance(deps, instance, "resume", {})));
  for (let at = 0; at < results.length; at += 1) {
    const result = results[at];
    if (result.status !== "rejected") continue;
    const reason = result.reason;
    if (isStale(reason)) await removeStaleRecord(deps.fs, instances[at].file, deps.logger);
    else deps.logger.error?.(`[mcp-update] resume failed for instance ${instances[at].nonce}: ${reason?.message ?? reason}`);
  }
}

async function readLaunch(deps) {
  try {
    const launch = JSON.parse(await deps.fs.readFile(join(deps.configDir, "mcp", "launch.json"), "utf8"));
    return typeof launch?.exe === "string" && launch.exe && typeof launch.cli === "string" && launch.cli ? launch : null;
  } catch {
    return null;
  }
}

function parsePsLines(output) {
  const entries = [];
  for (const rawLine of output.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const split = line.search(/\s/);
    if (split < 0) continue;
    const pid = Number(line.slice(0, split));
    if (!Number.isFinite(pid) || pid <= 0) continue;
    entries.push({ pid, command: line.slice(split + 1).trim() });
  }
  return entries;
}

/** A legacy direct process runs this bundle's exe and cli with the "mcp" argument last. */
const matchesLegacyCommand = (command, launch) => command === `${launch.exe} ${launch.cli} mcp`;

async function waitExit(deps, pid) {
  const deadline = Date.now() + deps.terminateTimeoutMs;
  while (deps.isAlive(pid)) {
    if (Date.now() >= deadline) throw new Error(`legacy MCP process ${pid} did not exit after SIGTERM within ${deps.terminateTimeoutMs}ms`);
    await deps.delay(deps.pollIntervalMs);
  }
}

/** Terminates the legacy direct MCP processes of this bundle: re-verify, SIGTERM, wait. Never KILL. */
async function terminateLegacy(deps, owned) {
  const launch = await readLaunch(deps);
  if (!launch) return;
  const spare = new Set(owned);
  const snapshot = parsePsLines(await deps.ps());
  const candidates = snapshot.filter((entry) => matchesLegacyCommand(entry.command, launch) && !spare.has(entry.pid)).map((entry) => entry.pid);
  for (const pid of candidates) {
    // The PID may have exited or been reused since the snapshot: only signal while it still matches.
    const recheck = parsePsLines(await deps.ps()).find((entry) => entry.pid === pid);
    if (!recheck || !matchesLegacyCommand(recheck.command, launch)) continue;
    try {
      deps.kill(pid, "SIGTERM");
    } catch (error) {
      if (error?.code !== "ESRCH") throw error;
      continue; // It exited between the recheck and the signal.
    }
    await waitExit(deps, pid);
  }
}

const defaultFs = { readFile, readdir, unlink };
const defaultPs = async () => (await execFileAsync("ps", ["-ww", "-axo", "pid=,command="])).stdout;
const defaultKill = (pid, signal) => process.kill(pid, signal);
const defaultIsAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
};
const defaultDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Drains and resumes the MCP instances owned by this app around an in-app
 * update, and terminates this bundle's legacy direct MCP processes.
 * drain() resolves when every instance is drained and legacy processes are
 * gone, and throws (after resuming what it drained) when an instance refuses;
 * resume() always resolves, doing a best-effort recovery of every instance.
 * Options: {configDir, appId, logger, fs, connect, ps, kill, isAlive, delay,
 * drainLeaseMs, requestTimeoutMs, terminateTimeoutMs, pollIntervalMs}.
 */
export function createMcpUpdate(options) {
  const {
    configDir,
    appId,
    logger = console,
    fs = defaultFs,
    connect = defaultConnect,
    ps = defaultPs,
    kill = defaultKill,
    isAlive = defaultIsAlive,
    delay = defaultDelay,
    drainLeaseMs = DEFAULT_DRAIN_LEASE_MS,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    terminateTimeoutMs = DEFAULT_TERMINATE_TIMEOUT_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  } = options ?? {};
  if (!configDir || !appId) throw new TypeError("createMcpUpdate requires configDir and appId");
  const deps = { configDir, appId, logger, fs, connect, ps, kill, isAlive, delay, requestTimeoutMs, terminateTimeoutMs, pollIntervalMs };

  return {
    async drain(leaseMs = drainLeaseMs) {
      const { ours, owned } = await loadInstances(deps);
      const results = await Promise.allSettled(ours.map((instance) => controlInstance(deps, instance, "drain", { leaseMs })));
      const firstFailure = results.find((result) => result.status === "rejected");
      if (firstFailure) {
        // Undo the partial drain so the update can abort without wedging the instances.
        const drained = ours.filter((_, at) => results[at].status === "fulfilled");
        await resumeInstances(deps, drained);
        throw firstFailure.reason;
      }
      await terminateLegacy(deps, owned);
    },
    async resume() {
      const { ours } = await loadInstances(deps);
      await resumeInstances(deps, ours);
    },
  };
}
