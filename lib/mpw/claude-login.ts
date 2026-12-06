import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { claudeAccountReady } from "./claude-readiness.js";
import { findClaudeCli } from "./claude-cli.js";

export type ClaudeLoginStatus = "pending" | "complete" | "error" | "canceled" | "expired";
export type ClaudeLoginView = { sessionId: string; status: ClaudeLoginStatus; code?: string };
type Session = { id: string; status: ClaudeLoginStatus; code?: string; child: ChildProcess | null; timer: unknown; killTimer: unknown };

export interface ClaudeLoginDeps {
  resolveExecutable?: () => string | null | undefined;
  spawnProcess?: typeof spawn;
  isReady?: (executable: string) => Promise<boolean>;
  timeoutMs?: number;
  killGraceMs?: number;
  schedule?: (callback: () => void, ms: number) => unknown;
  unschedule?: (timer: unknown) => void;
}

/**
 * Signing in to Claude Code is the official CLI's own flow (`claude auth login --claudeai`): it opens the browser and keeps the login
 * itself. This app never receives a token, never copies one and never falls back to an API key; it only learns the outcome from
 * `claude auth status --json`. One session at a time; nothing is run by construction or by a status read.
 */
export function createClaudeAccountLogin({ resolveExecutable = findClaudeCli, spawnProcess = spawn, isReady = claudeAccountReady,
  timeoutMs = 120_000, killGraceMs = 1000, schedule = (callback, ms) => setTimeout(callback, ms),
  unschedule = (timer) => clearTimeout(timer as NodeJS.Timeout) }: ClaudeLoginDeps = {}) {
  let session: Session | null = null, liveChild: ChildProcess | null = null, disposed = false;
  const view = (value: Session): ClaudeLoginView => ({ sessionId: value.id, status: value.status, ...(value.code ? { code: value.code } : {}) });
  const unref = (timer: unknown) => { (timer as { unref?: () => void } | undefined)?.unref?.(); };
  const terminate = (value: Session) => {
    const child = value.child;
    if (!child || liveChild !== child) return;
    child.kill("SIGTERM");
    value.killTimer = schedule(() => { if (liveChild === child) child.kill("SIGKILL"); }, killGraceMs);
    unref(value.killTimer);
  };
  const end = (value: Session, status: ClaudeLoginStatus, code?: string) => {
    if (value.status !== "pending") return;
    value.status = status;
    if (code) value.code = code;
    unschedule(value.timer);
  };
  const status = (id: string): ClaudeLoginView => session?.id === id ? view(session) : { sessionId: id, status: "expired" };
  const run = (value: Session, executable: string) => {
    const child = spawnProcess(executable, ["auth", "login", "--claudeai"], {
      shell: false, cwd: tmpdir(), stdio: ["ignore", "ignore", "ignore"],
      env: { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" },
    });
    value.child = liveChild = child;
    child.once("error", () => { end(value, "error", "CLAUDE_LOGIN_FAILED"); if (liveChild === child) liveChild = null; });
    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- the returned promise lets a caller of the listener await the readiness check; nothing in it rejects
    child.once("close", async (code) => {
      unschedule(value.killTimer);
      if (liveChild === child) liveChild = null;
      if (value.status !== "pending") return;
      if (code !== 0) { end(value, "error", "CLAUDE_LOGIN_FAILED"); return; }
      let ready = false;
      try { ready = await isReady(executable); } catch { /* Never return the official command's output or error. */ }
      end(value, ready === true ? "complete" : "error", ready === true ? undefined : "CLAUDE_LOGIN_UNVERIFIED");
    });
    value.timer = schedule(() => { end(value, "expired", "CLAUDE_LOGIN_TIMEOUT"); terminate(value); }, timeoutMs);
    unref(value.timer);
  };
  return {
    start({ explicitRequest }: { explicitRequest?: boolean } = {}): ClaudeLoginView | { status: "error"; code: string } {
      if (explicitRequest !== true || disposed) return { status: "error", code: "CLAUDE_LOGIN_REQUEST_REQUIRED" };
      if (liveChild || session?.status === "pending") return view(session!);
      const value: Session = session = { id: randomUUID(), status: "pending", child: null, timer: null, killTimer: null };
      try {
        const executable = resolveExecutable();
        if (!executable) end(value, "error", "CLAUDE_LOGIN_UNAVAILABLE");
        else run(value, executable);
      } catch { end(value, "error", "CLAUDE_LOGIN_FAILED"); }
      return view(value);
    },
    status,
    cancel(id: string): ClaudeLoginView {
      if (session?.id !== id) return status(id);
      if (session.status === "pending") { end(session, "canceled"); terminate(session); }
      return view(session);
    },
    dispose() { disposed = true; if (session?.status === "pending") { end(session, "canceled"); terminate(session); } },
  };
}
export type ClaudeAccountLogin = ReturnType<typeof createClaudeAccountLogin>;
