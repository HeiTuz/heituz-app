import { EventEmitter } from "node:events";
import { createWriteStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { defaultConfigDir } from "../../lib/appPaths.js";
import { dirname, join } from "node:path";
import { desktopRuntimeEnv } from "./runtime-env.mjs";
import { parseStatus, parseStop, runBundledCli } from "./runtime-cli.mjs";
import { BLOCKED_HINTS, decideStartup, takeoverBlocker } from "./startup-decision.mjs";
import { takeOver } from "./takeover.mjs";
import { isImgGen2Health } from "../../lib/appIdentity.js";
import { phoneAuthHeaders } from "./phone-access.mjs";
import { startedWithOf } from "./settings-pending.mjs";

const RUNNING_RE = /HeiTuz server running at (https?:\/\/[^\s]+)/i;
const STOP_INTENT_PREFIX = "IMGGEN2_STOP_INTENT ";
const STOP_GRACE_MS = 5_000;
const HEALTH_TIMEOUT_MS = 1_500;
const CRASH_WINDOW_MS = 60_000;
const MAX_CRASH_RESTARTS = 3;
const SERVICE_WAIT_MS = 20_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function probeHealth(url, timeoutMs = HEALTH_TIMEOUT_MS) {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const body = await res.json();
    return body && body.ok && isImgGen2Health(body) ? body : null;
  } catch {
    return null;
  }
}

/** "refused" only for a refused connection; a timeout or any answer is not silence. */
export async function probeListener(url, timeoutMs = 3_000) {
  try {
    await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return "answered";
  } catch (error) {
    return (error?.cause?.code ?? error?.code) === "ECONNREFUSED" ? "refused" : "answered";
  }
}

/**
 * Ask the server to shut itself down via POST /api/admin/stop using the nonce
 * from its advertise file. Needed on Windows, where child.kill() is a hard
 * TerminateProcess and would skip the server's own teardown.
 */
async function requestAdminStop(pid, configDir, log, timeoutMs = 2_500, auth = {}) {
  const file = join(configDir || defaultConfigDir(), "server.json");
  try {
    const entry = JSON.parse(readFileSync(file, "utf-8"));
    if (entry.pid !== pid) return fail(`advertise pid ${entry.pid} != child pid ${pid}`);
    if (!entry.adminNonce || !entry.url) return fail("advertise file lacks adminNonce/url");
    const res = await fetch(`${String(entry.url).replace(/\/$/, "")}/api/admin/stop`, {
      method: "POST",
      signal: AbortSignal.timeout(timeoutMs),
      // With phone access on, the server wants its LAN token on every API call, this one included.
      headers: { "x-imggen2-admin-nonce": entry.adminNonce, connection: "close", ...auth },
    });
    return res.status === 202 || fail(`admin stop returned HTTP ${res.status}`);
  } catch (err) {
    return fail(`${file}: ${err.message}`);
  }

  function fail(reason) {
    log(`[desktop] graceful stop unavailable (${reason}); falling back to signals`);
    return false;
  }
}

function findOnPath(cmd) {
  const probe = process.platform === "win32" ? "where" : "which";
  const r = spawnSync(probe, [cmd], { encoding: "utf-8", windowsHide: true });
  if (r.status !== 0) return null;
  const first = String(r.stdout || "").split(/\r?\n/).find((l) => l.trim());
  return first ? first.trim() : null;
}

/**
 * Windows has no signals: child.kill() is a bare TerminateProcess on the top
 * process and would orphan the server's own children. taskkill /T /F reaches
 * the whole tree of the owned child (the pattern cli-jaw uses in jaw-spawn).
 */
export function killProcessTree(pid, { platform = process.platform, spawnSyncFn = spawnSync } = {}) {
  if (platform !== "win32") return false;
  const r = spawnSyncFn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  return !r.error && r.status === 0;
}

/**
 * Packaged builds run the server on Electron's bundled Node
 * (ELECTRON_RUN_AS_NODE) so no system Node is required. Dev runs prefer a
 * system `node` so the repo's native modules stay built for the system ABI.
 */
export function resolveNodeCommand({ nodeBinary, isPackaged }) {
  if (nodeBinary) return { bin: nodeBinary, env: {} };
  if (!isPackaged) {
    const systemNode = findOnPath("node");
    if (systemNode) return { bin: systemNode, env: {} };
  }
  return { bin: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } };
}

/**
 * Owns the desktop's relationship with "the HeiTuz server": asks the bundled CLI
 * what already runs (devlog/_plan/260929_background_runtime/030), then attaches
 * to it, asks, takes it over, or starts the bundled server — and restarts only
 * a bundled child that crashed, never one that was stopped on request.
 */
export class ServerSupervisor extends EventEmitter {
  constructor({ rootDir, logFile, isPackaged, origin = "user", askTakeover = null, spawnFn = spawn, runCli = null, probe = probeListener, killTreeFn = killProcessTree, stopGraceMs = STOP_GRACE_MS, cloudBridge = null, hintText = null, takeoverGuard = null, edition = "product" }) {
    super();
    // Asked before either startup takeover stops the other server (use-bundled-guard.mjs createStartupTakeoverGuard); none: no check.
    this.takeoverGuard = takeoverGuard;
    // A blocked start's hint key (startup-decision.mjs BLOCKED_HINTS) to the line shown to the user, in the app's language.
    this.hintText = hintText ?? (() => null);
    this.cloudBridge = cloudBridge;
    Object.assign(this, { rootDir, logFile, isPackaged, origin, edition, spawnFn, probe, killTreeFn, stopGraceMs });
    this.askTakeover = askTakeover ?? (async () => ({ approve: false }));
    this.checkCli = !runCli;
    this.runCli = runCli ?? ((args, settings) => runBundledCli({
      rootDir, args, env: desktopRuntimeEnv(settings, { edition }), command: resolveNodeCommand({ nodeBinary: settings.nodeBinary, isPackaged }),
    }));
    Object.assign(this, { child: null, state: "stopped", url: null, external: false, lastError: null, crashTimes: [], stopping: false, logStream: null, configDir: "", stopAuth: {} });
    Object.assign(this, { ownership: null, guest: null, guestStatus: null, note: null, stoppedBy: null, childBootId: null, generation: 0, hint: null });
    this.stopRun = null;
  }

  #setState(state, extra = {}) {
    this.state = state;
    // The hint belongs to the blocked start that set it; any other state change drops it.
    this.hint = null;
    Object.assign(this, extra);
    this.emit("status", this.snapshot());
  }

  snapshot() {
    const { state, url, external, lastError, ownership, guest, note, stoppedBy, hint } = this;
    return { state, url, external, pid: this.child?.pid ?? null, lastError, ownership, guest, note, stoppedBy, hint };
  }

  #log(line) {
    if (!this.logStream) {
      mkdirSync(dirname(this.logFile), { recursive: true });
      this.logStream = createWriteStream(this.logFile, { flags: "a" });
    }
    this.logStream.write(line.endsWith("\n") ? line : `${line}\n`);
    this.emit("log", line);
  }

  async #resolve(settings) {
    if (this.checkCli && !existsSync(join(this.rootDir, "bin", "imggen2.js"))) {
      return { ok: false, reason: "the bundled CLI (bin/imggen2.js) is missing; run npm run build:cli" };
    }
    return parseStatus(await this.runCli(["status", "--runtime", "--json", "--port", String(settings.port)], settings));
  }

  #decide(parsed, settings) {
    return decideStartup({ parsed, bundledRoot: this.rootDir, existingServer: settings.existingServer, origin: this.origin });
  }

  async start(settings) {
    if (this.child || this.state === "starting") return;
    const gen = ++this.generation;
    this.stopping = false;
    this.lastError = null;
    this.#setState("starting", { url: null, external: false, ownership: null, guest: null, note: null, stoppedBy: null });
    if (process.env.IMGGEN2_OFFLINE_PREVIEW === "1") return this.#spawn(settings, gen);
    let parsed = await this.#resolve(settings);
    if (gen !== this.generation) return;
    let decision = this.#decide(parsed, settings);
    if (decision.action === "wait-service") ({ parsed, decision } = await this.#waitForService(settings, gen));
    if (gen !== this.generation) return;
    this.#log(`[desktop] startup: ${decision.action}${decision.reason ? ` — ${decision.reason}` : ""}`);
    await this.#apply(decision, parsed, settings, gen);
  }

  /** A login service is active but not answering yet: give it time instead of racing it. */
  async #waitForService(settings, gen) {
    const deadline = Date.now() + SERVICE_WAIT_MS;
    while (Date.now() < deadline && gen === this.generation) {
      await sleep(1_000);
      const parsed = await this.#resolve(settings);
      const decision = this.#decide(parsed, settings);
      if (decision.action !== "wait-service") return { parsed, decision };
    }
    return { parsed: null, decision: { action: "blocked", reason: "the login service is running but its server is not answering yet — wait, or stop it with 'heituz service stop'", hint: BLOCKED_HINTS.serviceWait } };
  }

  async #apply(decision, parsed, settings, gen) {
    const status = parsed?.status;
    if (decision.action === "start") return this.#spawn(settings, gen);
    if (decision.action === "attach-bundled") return this.#attach(status, "bundled");
    if (decision.action === "attach-guest") return this.#attach(status, "guest", decision.reason ?? null);
    if (decision.action === "takeover") return this.#guardedTakeOver(status, settings, gen);
    if (decision.action === "ask") {
      const answer = await this.askTakeover(status);
      if (gen !== this.generation) return;
      return answer?.approve ? this.#guardedTakeOver(status, settings, gen) : this.#attach(status, "guest");
    }
    this.lastError = decision.reason ?? "the HeiTuz runtime could not be resolved";
    this.#setState("error", { url: null, hint: decision.hint ? this.#hintLine(decision.hint) : null });
  }

  #hintLine(key) {
    try {
      return this.hintText(key) || null;
    } catch {
      return null;
    }
  }

  #attach(status, ownership, note = null) {
    const r = status.runtime;
    this.guestStatus = ownership === "guest" ? status : null;
    const guest = ownership === "guest"
      ? { pid: r.pid, launcher: r.launcher, version: r.version, url: r.url, serviceManaged: status.serviceOwnership === "managed", takeoverBlocker: takeoverBlocker(status) }
      : null;
    this.#log(`[desktop] attaching (${ownership}) to HeiTuz at ${r.url} (pid ${r.pid}, launcher ${r.launcher ?? "not reported"})`);
    this.#setState("running", { url: String(r.url).replace(/\/$/, ""), external: ownership === "guest", ownership, guest, note });
  }

  /**
   * A takeover decided at startup (the `existingServer: "takeover"` setting, or yes in the startup question): the server is
   * not stopped while it generates or cannot be checked. The app attaches to it instead (`note` says so), as it does when the
   * user keeps the server in the startup question. A guard that throws counts as a refusal. The guard's notice for the user is
 * sent only after that server was looked at again and the app attached to it.
   */
  async #guardedTakeOver(status, settings, gen) {
    if (!this.takeoverGuard) return this.#takeOver(status, settings, gen);
    let verdict;
    try {
      verdict = await this.takeoverGuard(status);
    } catch (error) {
      this.#log(`[desktop] startup takeover check failed: ${error instanceof Error ? error.message : String(error)}`);
      verdict = { ok: false, reason: "unknown" };
    }
    if (gen !== this.generation) return;
    if (verdict?.ok === true) return this.#takeOver(status, settings, gen);
    const reason = verdict?.reason ?? "unknown";
    this.#log(`[desktop] startup takeover not done (${reason}); keeping the running server`);
    const note = reason === "declined" ? null : `Kept the running server: it is generating, or HeiTuz could not check whether it is (${reason}), so it was not replaced.`;
    // The check may have failed because that server just went away: look again before attaching to it.
    const after = await this.#resolve(settings);
    if (gen !== this.generation) return;
    // The look itself failed (a slow or briefly failing status command): the server answered a moment ago, so keep it
    // rather than end in an error state with a running generation left behind (the failed takeover path keeps it too).
    if (!after.ok) {
      this.#log(`[desktop] startup takeover: could not look again (${after.reason}); keeping the running server`);
      this.#attach(status, "guest", note);
      return this.#tellKept(verdict);
    }
    const decision = this.#decide(after, settings);
    if (decision.action === "start" || decision.action === "attach-bundled" || decision.action === "blocked" || decision.action === "wait-service") {
      return this.#apply(decision, after, settings, gen);
    }
    this.#attach(after.status, "guest", note);
    return this.#tellKept(verdict);
  }

  /** The refusal notice ("kept that server") goes out only once the app really attached to it; a failing notice is only logged. */
  #tellKept(verdict) {
    if (typeof verdict?.notice !== "function") return;
    try {
      void Promise.resolve(verdict.notice()).catch((error) => this.#log(`[desktop] startup takeover notice failed: ${error instanceof Error ? error.message : String(error)}`));
    } catch (error) {
      this.#log(`[desktop] startup takeover notice failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async #takeOver(status, settings, gen) {
    this.#setState("starting", { url: null, external: false, ownership: null, guest: null, note: "Switching to the bundled server…" });
    const result = await takeOver({
      approved: status,
      resolve: () => this.#resolve(settings),
      stop: async (args) => parseStop(await this.runCli(args, settings)),
      probe: (url) => this.probe(url),
      cancelled: () => gen !== this.generation,
    });
    if (gen !== this.generation) return;
    if (result.ok) {
      this.#log("[desktop] takeover: the other server stopped; starting the bundled server");
      return this.#spawn(settings, gen);
    }
    this.#log(`[desktop] takeover failed: ${result.reason}`);
    this.lastError = `Could not switch to the bundled server: ${result.reason}`;
    const after = await this.#resolve(settings);
    if (gen !== this.generation) return;
    if (after.ok && after.status.liveness === "live") return this.#attach(after.status, "guest", this.lastError);
    this.#setState("error", { url: null, note: null });
  }

  /** Tray / settings action: replace the attached native server with the bundled one. */
  async useBundledServer(settings) {
    if (this.ownership !== "guest" || !this.guestStatus || this.state === "starting") return;
    const gen = ++this.generation;
    this.stopping = false;
    await this.#takeOver(this.guestStatus, settings, gen);
  }

  /** Every async path carries the generation it began in; stop() and a newer start() retire it. */
  #spawn(settings, gen) {
    if (gen !== this.generation || this.stopping || this.child) return;
    const { bin, env: nodeEnv } = resolveNodeCommand({ nodeBinary: settings.nodeBinary, isPackaged: this.isPackaged });
    const env = { ...desktopRuntimeEnv(settings, { forServer: true, edition: this.edition }), ...nodeEnv };
    const serverPath = join(this.rootDir, "server.js");
    this.configDir = settings.configDir || "";
    this.startedWith = startedWithOf(settings);
    this.stopAuth = phoneAuthHeaders(settings);
    this.#log(`[desktop] starting server: ${bin} ${serverPath} (port ${settings.port}, boot ${env.IMGGEN2_BOOT_ID})`);
    let child;
    try {
      child = this.spawnFn(bin, [serverPath], { cwd: this.rootDir, env, stdio: ["ignore", "pipe", "pipe", ...(this.cloudBridge ? ["ipc"] : [])], windowsHide: true });
      this.cloudBridge?.(child);
    } catch (err) {
      this.lastError = err.message;
      this.#log(`[desktop] spawn failed: ${err.message}`);
      this.#setState("error");
      return;
    }
    this.#track(child, { bootId: env.IMGGEN2_BOOT_ID, buf: "", stopIntent: false }, settings, gen);
  }

  #track(child, own, settings, gen) {
    this.child = child;
    this.childBootId = own.bootId;
    child.stdout.on("data", (buf) => this.#onStdout(child, own, buf));
    child.stderr.on("data", (buf) => { for (const line of String(buf).split(/\r?\n/)) this.#onLine(child, own, line, false); });
    child.on("error", (err) => {
      if (this.child !== child) return;
      this.lastError = err.message;
      // A kill that fails while stop() drains this child raises "error" on a
      // process that may still be alive: keep it so start() cannot spawn a second
      // server on the same port. Only a confirmed exit releases it.
      if (this.stopRun?.child === child && child.pid !== undefined) {
        this.#log(`[desktop] kill error while stopping: ${err.message}`);
        return;
      }
      this.#log(`[desktop] spawn error: ${err.message}`);
      this.child = null;
      this.#setState("error");
    });
    child.once("exit", (code, signal) => this.#afterStdout(child, () => this.#onExit(child, own, code, signal, settings, gen)));
    const isStarting = () => this.child === child && this.state === "starting" && gen === this.generation && !this.stopping;
    void (async () => {
      const url = `http://127.0.0.1:${settings.port}`;
      while (isStarting()) {
        const health = await probeHealth(url);
        if (!isStarting()) return;
        if (health?.bootId === own.bootId) {
          this.#log(`[desktop] server ready via health at ${url} (boot ${own.bootId})`);
          return this.#setState("running", { url, external: false, ownership: "bundled", guest: null, note: null });
        }
        await sleep(250);
      }
    })();
  }
  /** The exit event can beat the last stdout chunk; the stop-intent line may be in it. */
  #afterStdout(child, fn) {
    let done = false;
    const once = () => { if (!done) { done = true; fn(); } };
    if (!child.stdout || child.stdout.readableEnded) return once();
    const timer = setTimeout(once, 500);
    child.stdout.once("end", () => { clearTimeout(timer); once(); });
  }
  #onStdout(child, own, buf) {
    own.buf += String(buf);
    const lines = own.buf.split(/\r?\n/);
    own.buf = lines.pop() ?? "";
    for (const line of lines) this.#onLine(child, own, line, true);
  }
  /** Only a complete stdout line from this child, naming this child's boot, is a stop intent. */
  #onLine(child, own, line, completeStdoutLine) {
    if (!line) return;
    this.#log(line);
    if (completeStdoutLine && line === `${STOP_INTENT_PREFIX}${own.bootId}`) own.stopIntent = true;
    const m = line.match(RUNNING_RE);
    if (m && this.child === child && this.state === "starting") {
      this.#setState("running", { url: m[1].replace(/\/$/, ""), external: false, ownership: "bundled", guest: null, note: null });
      void this.#confirmBoot(own.bootId);
    }
  }
  async #confirmBoot(bootId) {
    const health = await probeHealth(this.url);
    if (health?.bootId && health.bootId !== bootId) {
      this.#log(`[desktop] warning: ${this.url} reports boot ${health.bootId}, expected ${bootId}`);
    }
  }
  #onExit(child, own, code, signal, settings, gen) {
    // An unterminated fragment is logged but never read as a stop intent.
    if (own.buf) this.#onLine(child, own, own.buf, false);
    own.buf = "";
    this.#log(`[desktop] server exited code=${code} signal=${signal}`);
    if (this.child !== child) return;
    this.child = null;
    if (this.stopping || gen !== this.generation) return this.#setState("stopped", { url: null, ownership: null });
    if (own.stopIntent && code === 0 && !signal) {
      this.lastError = null;
      this.#log("[desktop] the server was stopped on request (heituz stop); not restarting it");
      return this.#setState("stopped", { url: null, ownership: null, stoppedBy: "cli" });
    }
    if (process.env.IMGGEN2_OFFLINE_PREVIEW === "1") {
      this.lastError = "Offline preview server exited; automatic restart disabled.";
      return this.#setState("error", { url: null, ownership: null });
    }
    const now = Date.now();
    this.crashTimes = this.crashTimes.filter((t) => now - t < CRASH_WINDOW_MS);
    this.crashTimes.push(now);
    if (this.crashTimes.length > MAX_CRASH_RESTARTS) {
      this.lastError = `server crashed ${this.crashTimes.length} times in ${CRASH_WINDOW_MS / 1000}s (code ${code})`;
      return this.#setState("error", { url: null, ownership: null });
    }
    this.#setState("starting", { url: null });
    setTimeout(() => this.#spawn(settings, gen), 1_000);
  }

  async #stopChild(child) {
    const graceful = await requestAdminStop(child.pid, this.configDir, (line) => this.#log(line), undefined, this.stopAuth);
    await new Promise((resolve, reject) => {
      let settled = false;
      let forceTimer = null;
      let finalTimer = null;
      const cleanup = () => {
        clearTimeout(forceTimer);
        clearTimeout(finalTimer);
        child.off("exit", finish);
      };
      const finish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const fail = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("server did not exit"));
      };
      const force = () => {
        if (settled) return;
        if (child.exitCode !== null || child.signalCode !== null) return finish();
        if (!this.killTreeFn(child.pid)) { try { child.kill("SIGKILL"); } catch { /* best-effort */ } }
        finalTimer = setTimeout(fail, this.stopGraceMs);
      };
      child.once("exit", finish);
      if (child.exitCode !== null || child.signalCode !== null) return finish();
      if (!graceful && this.killTreeFn(child.pid)) {
        finalTimer = setTimeout(fail, this.stopGraceMs);
        return;
      }
      if (!graceful) { try { child.kill("SIGTERM"); } catch { /* force below */ } }
      forceTimer = setTimeout(force, this.stopGraceMs);
    });
  }

  stop() {
    const child = this.child;
    if (this.stopRun?.child === child) return this.stopRun.promise;
    this.generation++;
    this.stopping = true;
    if (!child) {
      this.#setState("stopped", { url: null, external: false, ownership: null, guest: null });
      return Promise.resolve();
    }
    const promise = this.#stopChild(child).then(() => {
      if (this.child === child) this.child = null;
      this.#setState("stopped", { url: null, external: false, ownership: null, guest: null });
    }).catch((error) => {
      this.#setState("error", { lastError: error.message });
      throw error;
    }).finally(() => {
      if (this.stopRun?.promise === promise) this.stopRun = null;
    });
    this.stopRun = { child, promise };
    return promise;
  }

  async restart(settings) {
    try {
      await this.stop();
    } catch (error) {
      // stop() already put the supervisor in "error" with the reason; tray, menu,
      // IPC and settings callers fire and forget, so a rejection here would be an
      // unhandled rejection in the main process.
      this.#log(`[desktop] restart aborted: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    this.crashTimes = [];
    await this.start(settings);
  }

  dispose() {
    this.generation++;
    this.logStream?.end();
    this.logStream = null;
  }
}
