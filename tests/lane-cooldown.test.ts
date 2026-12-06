// Lane cooldown rules (lib/laneCooldown.ts) without a server: what a 429 blocks, for how long, and what lifts it.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  apiKeyIdentity, clearLaneCooldown, clearLaneCooldowns, createLaneGate, laneCooldownKey, LANE_COOLDOWN_CODE, resetLaneCooldownForTests,
} from "../lib/laneCooldown.js";
import { oauthRateLimitFields, parseResetsInMs } from "../lib/oauthRateLimit.js";

const MAX_WAIT = 45_000;
let now = 0;
beforeEach(() => { now = 1_000_000; resetLaneCooldownForTests(() => now); });

const limited = (fields: Record<string, unknown>) => Object.assign(new Error("429"), { status: 429, ...fields });
const send = (outcome: unknown) => async () => { if (outcome instanceof Error) throw outcome; return outcome; };
const cooldownOf = (error: unknown) => error as { code: string; status: number; retryAfterMs?: number };

async function refused(run: Promise<unknown>) {
  try { await run; } catch (error) { return cooldownOf(error); }
  return assert.fail("expected the render to be refused");
}

describe("lane cooldown gate", () => {
  it("holds the key for a transient limit's wait, capped at the configured maximum", async () => {
    const key = laneCooldownKey("oauth", "acct-1");
    await assert.rejects(createLaneGate(key, MAX_WAIT).guard(send(limited({ rateLimit: "transient", retryAfterMs: 3_600_000 }))));
    const blocked = await refused(createLaneGate(key, MAX_WAIT).guard(send("sent")));
    assert.equal(blocked.code, LANE_COOLDOWN_CODE);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.retryAfterMs, MAX_WAIT);
    now += MAX_WAIT;
    assert.equal(await createLaneGate(key, MAX_WAIT).guard(send("sent")), "sent");
  });

  it("holds the key until a permanent limit's reset, which the maximum does not cap", async () => {
    const key = laneCooldownKey("oauth", "acct-1");
    await assert.rejects(createLaneGate(key, MAX_WAIT).guard(send(limited({ rateLimit: "permanent", resetsInMs: 7_200_000 }))));
    assert.equal((await refused(createLaneGate(key, MAX_WAIT).guard(send("sent")))).retryAfterMs, 7_200_000);
  });

  it("reads the limit from the cause of a normalized failure, and any 429 counts, classified or not", async () => {
    const key = laneCooldownKey("grok", "xai-1");
    const normalized = Object.assign(new Error("failed"), { status: 429, code: "OAUTH_RATE_LIMITED", cause: { rateLimit: "transient", retryAfterMs: 5_000 } });
    await assert.rejects(createLaneGate(key, MAX_WAIT).guard(send(normalized)));
    assert.equal((await refused(createLaneGate(key, MAX_WAIT).guard(send("sent")))).retryAfterMs, 5_000);
    clearLaneCooldown(key);
    await assert.rejects(createLaneGate(key, MAX_WAIT).guard(send(limited({ code: "GROK_RATE_LIMITED", retryAfterMs: 2_000 }))));
    assert.equal((await refused(createLaneGate(key, MAX_WAIT).guard(send("sent")))).retryAfterMs, 2_000);
  });

  it("a limit that names no time stops only its own job, and the next job is sent", async () => {
    const key = laneCooldownKey("oauth", "acct-1");
    const job = createLaneGate(key, MAX_WAIT);
    await assert.rejects(job.guard(send(limited({ rateLimit: "permanent" }))));
    const rest = await refused(job.guard(send("sent")));
    assert.equal(rest.code, LANE_COOLDOWN_CODE);
    assert.equal(rest.retryAfterMs, undefined);
    assert.equal(await createLaneGate(key, MAX_WAIT).guard(send("sent")), "sent");
  });

  it("errors that are not a 429 hold nothing", async () => {
    const key = laneCooldownKey("oauth", "acct-1");
    await assert.rejects(createLaneGate(key, MAX_WAIT).guard(send(Object.assign(new Error("moderation"), { status: 422 }))));
    await assert.rejects(createLaneGate(key, MAX_WAIT).guard(send(limited({ retryAfterMs: 0 }))), /429/);
    assert.equal(await createLaneGate(key, MAX_WAIT).guard(send("sent")), "sent");
  });

  it("keys are per lane and account; clearLaneCooldown and clearLaneCooldowns lift a hold", async () => {
    const a = laneCooldownKey("oauth", "acct-a");
    const b = laneCooldownKey("oauth", "acct-b");
    const grok = laneCooldownKey("grok", "acct-a");
    for (const key of [a, grok]) await assert.rejects(createLaneGate(key, MAX_WAIT).guard(send(limited({ retryAfterMs: 30_000 }))));
    assert.equal(await createLaneGate(b, MAX_WAIT).guard(send("sent")), "sent");
    clearLaneCooldowns("oauth");
    assert.equal(await createLaneGate(a, MAX_WAIT).guard(send("sent")), "sent");
    assert.equal((await refused(createLaneGate(grok, MAX_WAIT).guard(send("sent")))).code, LANE_COOLDOWN_CODE);
    clearLaneCooldown(grok);
    assert.equal(await createLaneGate(grok, MAX_WAIT).guard(send("sent")), "sent");
  });

  it("a render already in flight that succeeds does not lift the hold another render set", async () => {
    const key = laneCooldownKey("oauth", "acct-1");
    let finish!: (value: string) => void;
    const inFlight = createLaneGate(key, MAX_WAIT).guard(() => new Promise<string>((resolve) => { finish = resolve; }));
    await assert.rejects(createLaneGate(key, MAX_WAIT).guard(send(limited({ retryAfterMs: 30_000 }))));
    assert.equal((await refused(createLaneGate(key, MAX_WAIT).guard(send("sent")))).code, LANE_COOLDOWN_CODE);
    finish("image");
    assert.equal(await inFlight, "image");
    assert.equal((await refused(createLaneGate(key, MAX_WAIT).guard(send("sent")))).code, LANE_COOLDOWN_CODE);
    now += 30_000;
    assert.equal(await createLaneGate(key, MAX_WAIT).guard(send("sent")), "sent");
  });

  it("the first render of a job goes alone; the others follow it together once it got through", async () => {
    const gate = createLaneGate(laneCooldownKey("oauth", "acct-1"), MAX_WAIT);
    const started: string[] = [];
    let finishFirst!: () => void;
    const first = gate.guard(async () => { started.push("first"); await new Promise<void>((resolve) => { finishFirst = resolve; }); });
    const others = ["second", "third"].map((name) => gate.guard(async () => { started.push(name); }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(started, ["first"]);
    finishFirst();
    await Promise.all([first, ...others]);
    assert.deepEqual(started, ["first", "second", "third"]);
  });

  it("keys never contain an API key: only the first 12 hex characters of its sha256", () => {
    const identity = apiKeyIdentity("xai-secret-key");
    assert.match(identity, /^[0-9a-f]{12}$/);
    assert.ok(!laneCooldownKey("grok-api", identity).includes("secret"));
  });
});

describe("a usage cap's reset time", () => {
  const at = Date.parse("2026-10-14T12:00:00Z");
  it("is read from resets_in_seconds or resets_at in the error body", () => {
    assert.equal(parseResetsInMs(JSON.stringify({ error: { type: "usage_limit_reached", resets_in_seconds: 3600 } }), at), 3_600_000);
    assert.equal(parseResetsInMs(JSON.stringify({ error: { resets_at: (at + 90_000) / 1000 } }), at), 90_000);
    assert.equal(parseResetsInMs(JSON.stringify({ error: { resets_at: "2026-10-14T13:00:00Z" } }), at), 3_600_000);
    assert.equal(parseResetsInMs(JSON.stringify({ resets_in_seconds: 5 }), at), 5_000);
  });

  it("reads a resets_at of 1e12 or more as epoch milliseconds, and refuses a reset further out than a weekly window", () => {
    assert.equal(parseResetsInMs(JSON.stringify({ error: { resets_at: at + 90_000 } }), at), 90_000);
    assert.equal(parseResetsInMs(JSON.stringify({ error: { resets_in_seconds: 8 * 24 * 3600 } }), at), 8 * 24 * 3_600_000);
    for (const error of [{ resets_in_seconds: 8 * 24 * 3600 + 1 }, { resets_at: (at + 9 * 24 * 3_600_000) / 1000 }, { resets_at: "2030-01-01T00:00:00Z" }, { resets_in_seconds: 1e12 }]) {
      assert.equal(parseResetsInMs(JSON.stringify({ error }), at), undefined, JSON.stringify(error));
    }
  });

  it("is undefined when the body names none, is not JSON, or holds nonsense", () => {
    for (const body of [undefined, "", "not json", "{}", JSON.stringify({ error: { resets_in_seconds: -1 } }), JSON.stringify({ error: { resets_at: "soon" } })]) {
      assert.equal(parseResetsInMs(body, at), undefined, String(body));
    }
  });

  it("rides on a permanent limit only, and only from the body (a Retry-After on a usage cap is not a reset)", () => {
    const text = "The usage limit has been reached usage_limit_reached";
    const body = JSON.stringify({ error: { resets_in_seconds: 60 } });
    assert.deepEqual(oauthRateLimitFields(429, text, new Headers(), MAX_WAIT, body), { rateLimit: "permanent", resetsInMs: 60_000 });
    assert.deepEqual(oauthRateLimitFields(429, text, new Headers({ "retry-after": "120" }), MAX_WAIT, "{}"), { rateLimit: "permanent" });
    assert.deepEqual(oauthRateLimitFields(429, text, new Headers(), MAX_WAIT, "{}"), { rateLimit: "permanent" });
    assert.deepEqual(oauthRateLimitFields(429, "Rate limit reached. Please try again in 7.5s", new Headers(), MAX_WAIT, body), { rateLimit: "transient", retryAfterMs: 7500 });
  });
});
