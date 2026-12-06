/**
 * Lane cooldown: what an account's image lane does after it answered 429.
 *
 * The key is "lane + account" (GPT OAuth: the ChatGPT account id; Grok: the xAI session's account id; Grok API: the first 12 hex
 * characters of the key's sha256, so the key itself never sits in a map key). A new account is a new key, so a cooldown never
 * outlives a switch of accounts, and nothing here moves work to another account. State is in memory only.
 *
 * How long a 429 blocks:
 *   - a transient limit blocks for its `retryAfterMs`, capped at `maxWaitMs` (config `maxDelayMs`);
 *   - a permanent limit (usage cap, 5-hour or weekly window) blocks until the reset the answer named (`resetsInMs`);
 *   - an answer without any time never blocks the account for a made-up period. It only stops the rest of the same job, and the
 *     user's next job is sent (one user action, one POST).
 * A blocked render is not sent: it fails as LANE_COOLDOWN (429) with the time left. A success lifts nothing: a render is admitted only
 * while no hold stands, so any hold present when it succeeds was learned by a render that was in flight beside it, and is newer.
 * A hold ends by its clock, by a login change (clearLaneCooldown / clearLaneCooldowns), or by the account changing (a new key).
 *
 * MUST stay a leaf module: node:crypto only.
 */
import { createHash } from "node:crypto";

export const LANE_COOLDOWN_CODE = "LANE_COOLDOWN";

export type CooldownLane = "oauth" | "grok" | "grok-api";

const holds = new Map<string, number>();
let clock: () => number = Date.now;

export function laneCooldownKey(lane: CooldownLane, identity: string): string {
  return `${lane}:${identity}`;
}

/** The stand-in for an API key in a cooldown key. */
export function apiKeyIdentity(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 12);
}

/** Forget the cooldown of one account. */
export function clearLaneCooldown(key: string): void {
  holds.delete(key);
}

/** Forget every cooldown of a lane: its login changed (login, logout, restart), so what was learned about the old session is stale. */
export function clearLaneCooldowns(lane: CooldownLane): void {
  for (const key of holds.keys()) if (key.startsWith(`${lane}:`)) holds.delete(key);
}

/** Test seam: a fake clock (null restores Date.now) and an empty map. */
export function resetLaneCooldownForTests(now: (() => number) | null = null): void {
  holds.clear();
  clock = now ?? Date.now;
}

function cooldownError(retryAfterMs: number | undefined): Error {
  return Object.assign(new Error("The account's image lane is cooling down after a rate limit; nothing was sent."), {
    code: LANE_COOLDOWN_CODE, status: 429, outcome: "failed" as const,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs: Math.ceil(retryAfterMs) }),
  });
}

interface RateLimitFacts {
  /** The block time in ms; undefined when the answer named none. */
  waitMs: number | undefined;
}

const finite = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined);

/** The 429 facts an error carries. The normalized failure keeps the transport's fields on its cause, so the chain is read. */
function rateLimitFacts(error: unknown, maxWaitMs: number): RateLimitFacts | null {
  let limited = false;
  let kind: unknown;
  let retryAfterMs: number | undefined;
  let resetsInMs: number | undefined;
  let level: unknown = error;
  for (let depth = 0; depth < 4 && level && typeof level === "object"; depth++) {
    const fields = level as Record<string, unknown>;
    if (fields.status === 429 || fields.rateLimit === "transient" || fields.rateLimit === "permanent") limited = true;
    kind ??= fields.rateLimit;
    retryAfterMs ??= finite(fields.retryAfterMs);
    resetsInMs ??= finite(fields.resetsInMs);
    level = fields.cause;
  }
  if (!limited) return null;
  const waitMs = kind === "permanent" ? resetsInMs : retryAfterMs === undefined ? undefined : Math.min(retryAfterMs, maxWaitMs);
  return { waitMs: waitMs !== undefined && waitMs > 0 ? waitMs : undefined };
}

export interface LaneGate {
  /** Runs one render that sends a request: refuses it (LANE_COOLDOWN) while the account or this job is cooling down, and learns from how it ended. */
  guard<T>(send: () => Promise<T>): Promise<T>;
}

export const OPEN_LANE_GATE: LaneGate = { guard: (send) => send() };

/**
 * One gate per job: the account's cooldown is shared, the "stop the rest of this job" flag is the job's own.
 *
 * A job's renders start together, so none would be left to stop when the first 429 arrived. The first render therefore goes alone:
 * the others wait for how it ended and are sent (together again) only if the lane let it through. That costs a job of n renders one
 * render's time before the rest start; a job of one render pays nothing.
 */
export function createLaneGate(key: string, maxWaitMs: number): LaneGate {
  let jobStopped = false;
  let firstRender: Promise<void> | null = null;
  const admit = () => {
    const until = holds.get(key);
    if (until !== undefined) {
      const left = until - clock();
      if (left > 0) throw cooldownError(left);
      holds.delete(key);
    }
    if (jobStopped) throw cooldownError(undefined);
  };
  const learn = (error: unknown) => {
    const facts = rateLimitFacts(error, maxWaitMs);
    if (!facts) return;
    if (facts.waitMs === undefined) { jobStopped = true; return; }
    holds.set(key, Math.max(holds.get(key) ?? 0, clock() + facts.waitMs));
  };
  const sendOnce = async <T>(send: () => Promise<T>): Promise<T> => {
    admit();
    try {
      return await send();
    } catch (error) {
      learn(error);
      throw error;
    }
  };
  return {
    async guard(send) {
      if (firstRender) {
        await firstRender;
        return sendOnce(send);
      }
      let end!: () => void;
      firstRender = new Promise<void>((resolve) => { end = resolve; });
      try {
        return await sendOnce(send);
      } finally {
        end();
      }
    },
  };
}
