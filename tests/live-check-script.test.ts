import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  ACCOUNT_APPROVAL, STEPS, followJob, parseArgs, planText, submitOnce, validateRun,
} from "../scripts/live-check/liveCalls.mjs";

const script = fileURLToPath(new URL("../scripts/live-check/run-live-calls.mjs", import.meta.url));

describe("track E live-call script", () => {
  it("prints the plan and exits 0 without --yes (dry run)", () => {
    const run = spawnSync(process.execPath, [script, "--server", "http://127.0.0.1:1", "--step", "chatgpt-1"], { encoding: "utf8" });
    assert.equal(run.status, 0);
    assert.match(run.stdout, /드라이런/);
    for (const step of STEPS) assert.match(run.stdout, new RegExp(step.id));
  });

  it("refuses to run without a single named step, the exact approval phrase, a loopback server, or a ref", () => {
    assert.throws(() => validateRun(parseArgs(["--yes", "--server", "http://127.0.0.1:9"])), /STEP_REQUIRED/);
    assert.throws(() => validateRun(parseArgs(["--yes", "--server", "http://127.0.0.1:9", "--step", "chatgpt-1"])), /APPROVAL_REQUIRED/);
    assert.throws(() => validateRun(parseArgs(["--yes", "--server", "https://example.com", "--step", "chatgpt-1", "--approval", ACCOUNT_APPROVAL])), /NOT_LOOPBACK/);
    assert.throws(() => validateRun(parseArgs(["--yes", "--server", "http://127.0.0.1:9", "--step", "chatgpt-ref", "--approval", ACCOUNT_APPROVAL])), /REF_REQUIRED/);
    assert.equal(validateRun(parseArgs(["--yes", "--server", "http://localhost:9/x", "--step", "grok-1", "--approval", ACCOUNT_APPROVAL])).origin, "http://localhost:9");
    assert.doesNotMatch(planText(), /Studio product photograph/);
  });

  for (const [label, reply, outcome] of [
    ["accepted", () => Response.json({ requestId: "x" }, { status: 202 }), "accepted"],
    ["refused", () => Response.json({ code: "OAUTH_MODEL_UNAVAILABLE" }, { status: 409 }), "refused"],
    ["5xx", () => new Response("bad gateway", { status: 502 }), "unknown"],
    ["network", () => { throw Object.assign(new TypeError("fetch failed"), { code: "ECONNRESET" }); }, "unknown"],
  ] as const) {
    it(`sends exactly one POST and never resends (${label})`, async () => {
      const calls: string[] = [];
      const fetchImpl = async (url: string) => { calls.push(url); return reply(); };
      const result = await submitOnce({ fetchImpl, origin: "http://127.0.0.1:9", step: STEPS[0] });
      assert.equal(result.outcome, outcome);
      assert.deepEqual(calls, ["http://127.0.0.1:9/api/generate"]);
    });
  }

  it("follows the job with GETs only and stops at the bound without a terminal state", async () => {
    const methods: string[] = [];
    let waits = 0;
    const urls: string[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => { urls.push(url); methods.push(init?.method ?? "GET"); return Response.json({ terminalJobs: [] }); };
    const result = await followJob({ fetchImpl, origin: "http://127.0.0.1:9", requestId: "r1", attempts: 3, wait: async () => { waits += 1; } });
    assert.equal(result.terminal, false);
    assert.deepEqual(methods, ["GET", "GET", "GET"]);
    assert.deepEqual(urls, Array(3).fill("http://127.0.0.1:9/api/inflight?includeTerminal=1"));
    assert.equal(waits, 3);
    const done = await followJob({ fetchImpl: async () => Response.json({ terminalJobs: [{ requestId: "r1", status: "succeeded" }] }),
      origin: "http://127.0.0.1:9", requestId: "r1", wait: async () => { throw Error("must not wait"); } });
    assert.equal(done.terminal, true);
  });

  it("names the attempt in doubt only when the operator passes --supersede", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchImpl = async (_url: string, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return Response.json({}, { status: 202 }); };
    await submitOnce({ fetchImpl, origin: "http://127.0.0.1:9", step: STEPS[0] });
    await submitOnce({ fetchImpl, origin: "http://127.0.0.1:9", step: STEPS[0], supersede: "att_1" });
    assert.equal("supersedesAttemptId" in bodies[0]!, false);
    assert.equal(bodies[1]!.supersedesAttemptId, "att_1");
    assert.equal(parseArgs(["--supersede", "att_1"]).supersede, "att_1");
  });

  it("records a server that goes away mid-job as not terminal instead of throwing", async () => {
    let calls = 0;
    const fetchImpl = async () => { calls += 1; throw Object.assign(Error("fetch failed"), { cause: { code: "ECONNREFUSED" } }); };
    const result = await followJob({ fetchImpl, origin: "http://127.0.0.1:9", requestId: "r1", wait: async () => { throw Error("must not wait"); } });
    assert.equal(result.terminal, false);
    assert.equal(result.error, "ECONNREFUSED");
    assert.equal(calls, 1);
  });
});
