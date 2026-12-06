import type { LoginErrorCode } from "../../../lib/loginErrors";
import { fetchApi } from "./api-core";
import { getLanAuthEpoch, isLanSessionLocked } from "./lanSession";

/**
 * One account login (ChatGPT, Grok) as the connection screen runs it: ask the server to start, show the code or the browser page,
 * ask now and then whether the user approved it, and say why it ended if it did not. The screen only draws the state; this holds
 * the rules, so they can be tested without a screen: one login at a time per button, a stale answer after cancel or a locked LAN
 * session is dropped, and a failure is always a code the screen can put in the user's language.
 *
 * Creating the client starts nothing.
 */
export type LoginProvider = "codex" | "grok";
export type LoginFlow = "browser" | "device";
export type AccountLoginState =
  | { readonly phase: "idle" }
  | { readonly phase: "starting" }
  | { readonly phase: "waiting"; readonly sessionId: string; readonly flow: LoginFlow; readonly userCode?: string; readonly verificationUrl?: string }
  | { readonly phase: "complete" }
  | { readonly phase: "error"; readonly code: LoginErrorCode };

/** How long to wait between two questions about the approval. */
export const LOGIN_POLL_MS = 3000;

export interface LoginTimers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface AccountLoginDeps {
  /** Replaced in tests, so no test waits on a clock. */
  readonly timers?: LoginTimers;
  readonly request?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Opens the approval page. The default is a new window/tab; the desktop shell sends it to the system browser. */
  readonly openUrl?: (url: string) => void;
  readonly onComplete?: () => void;
}

interface StartBody { sessionId: string; userCode?: string; verificationUrl: string; flow?: LoginFlow }
interface PollBody { status: "pending" | "complete" | "error" | "expired"; code?: LoginErrorCode }

const SESSION_ID = /^[a-f0-9]{8,64}$/;
const CODES: ReadonlySet<string> = new Set(["LOGIN_PORT_BUSY", "LOGIN_DEVICE_DISABLED", "LOGIN_EXPIRED", "LOGIN_DENIED", "LOGIN_CANCELED", "LOGIN_NETWORK", "LOGIN_SERVICE_UNAVAILABLE", "LOGIN_FAILED"]);
const asCode = (value: unknown): LoginErrorCode => (typeof value === "string" && CODES.has(value) ? value as LoginErrorCode : "LOGIN_FAILED");

/**
 * The ChatGPT browser login calls back to localhost:1455 on the server machine, so it only works when this browser runs there.
 * Anywhere else (LAN) the device code is the only path. Grok always uses the device code.
 */
export function defaultLoginFlow(provider: LoginProvider, hostname: string): LoginFlow {
  if (provider === "grok") return "device";
  const host = hostname.replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1" ? "browser" : "device";
}

class AccountLoginClient {
  state: AccountLoginState = { phase: "idle" };
  private generation = 0;
  private disposed = false;
  private pollTimer: unknown = null;
  private readonly request: NonNullable<AccountLoginDeps["request"]>;

  constructor(private readonly provider: LoginProvider, private readonly onState: (state: AccountLoginState) => void, private readonly deps: AccountLoginDeps) {
    this.request = deps.request ?? fetchApi;
  }

  /** The phase as it is now (publishing in between changes it, which control-flow analysis cannot see through a property). */
  private phaseNow(): AccountLoginState["phase"] {
    return this.state.phase;
  }

  /** After a login starts waiting, asks about it every LOGIN_POLL_MS until it is approved, refused or ended: one question per answer, never two at once. */
  private schedulePoll(): void {
    this.stopPolling();
    const timers = this.deps.timers ?? { set: (run, ms) => setTimeout(run, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
    this.pollTimer = timers.set(() => { this.pollTimer = null; void this.poll(); }, LOGIN_POLL_MS);
  }

  private stopPolling(): void {
    if (this.pollTimer === null) return;
    (this.deps.timers ?? { clear: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) }).clear(this.pollTimer);
    this.pollTimer = null;
  }

  private publish(next: AccountLoginState): void {
    if (next.phase !== "waiting") this.stopPolling();
    this.state = next;
    if (!this.disposed) this.onState(next);
  }

  /** The server login dies with the LAN session; an answer that arrives after that must not move the screen. */
  private stale(attempt: number, epoch: number): boolean {
    return this.disposed || attempt !== this.generation || isLanSessionLocked() || epoch !== getLanAuthEpoch();
  }

  async start(flow: LoginFlow): Promise<void> {
    if (this.disposed || this.state.phase === "starting" || isLanSessionLocked()) return;
    const attempt = ++this.generation, epoch = getLanAuthEpoch();
    this.publish({ phase: "starting" });
    try {
      const res = await this.request("/api/auth/switch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: this.provider, flow }) });
      const body = await res.json().catch(() => ({})) as Partial<StartBody> & { code?: unknown };
      if (this.stale(attempt, epoch)) { if (this.phaseNow() === "starting") this.publish({ phase: "idle" }); return; }
      if (!res.ok || typeof body.sessionId !== "string" || !SESSION_ID.test(body.sessionId) || typeof body.verificationUrl !== "string") {
        return this.publish({ phase: "error", code: asCode(body.code) });
      }
      this.publish({ phase: "waiting", sessionId: body.sessionId, flow: body.flow ?? flow,
        ...(body.userCode ? { userCode: body.userCode } : {}), verificationUrl: body.verificationUrl });
      this.deps.openUrl?.(body.verificationUrl);
      this.schedulePoll();
    } catch (error) {
      if ((error as { code?: string } | null)?.code === "LAN_TOKEN_REQUIRED") return this.publish({ phase: "idle" });
      if (!this.stale(attempt, epoch)) this.publish({ phase: "error", code: "LOGIN_NETWORK" });
    }
  }

  async poll(): Promise<void> {
    if (this.state.phase !== "waiting") return;
    const attempt = this.generation, epoch = getLanAuthEpoch(), id = this.state.sessionId;
    try {
      const body = await (await this.request(`/api/auth/switch/${id}`)).json() as PollBody;
      const now = this.state;
      if (this.stale(attempt, epoch) || now.phase !== "waiting" || now.sessionId !== id) return;
      if (body.status === "complete") { this.publish({ phase: "complete" }); this.deps.onComplete?.(); }
      else if (body.status === "error") this.publish({ phase: "error", code: asCode(body.code) });
      else if (body.status === "expired") this.publish({ phase: "error", code: "LOGIN_EXPIRED" });
      else this.schedulePoll();
    } catch {
      // One failed read is not a verdict on the login: ask again after the wait.
      if (!this.disposed && attempt === this.generation && this.state.phase === "waiting") this.schedulePoll();
    }
  }

  /** Ends a login that is waiting (the page or the code stays open on the user's side, but approving it now does nothing). */
  async cancel(): Promise<void> {
    const id = this.state.phase === "waiting" ? this.state.sessionId : null;
    ++this.generation;
    this.publish({ phase: "idle" });
    if (id) await this.request(`/api/auth/switch/${id}`, { method: "DELETE" }).catch(() => undefined);
  }

  reset(): void {
    ++this.generation;
    this.publish({ phase: "idle" });
  }

  dispose(): void {
    this.stopPolling();
    this.disposed = true;
    ++this.generation;
  }
}

export type { AccountLoginClient };

export function createAccountLoginClient(provider: LoginProvider, onState: (state: AccountLoginState) => void, deps: AccountLoginDeps = {}): AccountLoginClient {
  return new AccountLoginClient(provider, onState, deps);
}
