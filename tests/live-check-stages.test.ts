import { after, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runMatrix } from "../scripts/live-check/matrixRun.mjs";
import { FOUR_K_APPROVAL, stageRows } from "../scripts/live-check/matrixStages.mjs";
import { quotaDelta } from "../scripts/live-check/matrixQuota.mjs";
import { classify } from "../scripts/live-check/matrixOutcome.mjs";
import { checkLiveServer } from "../scripts/live-check/matrixAuth.mjs";
import { matrixOf, row, startFakeServer } from "./helpers/fakeLiveServer.ts";

const root = mkdtempSync(join(tmpdir(), "matrix-stage-"));
it("video preflight checks Grok even without provider and preserves rate-limit evidence", async () => {
  const calls: string[] = [], entries: object[] = [];
  const result = await checkLiveServer({ requireLiveServer: true, health: { liveCheck: true, runtime: { oauth: { mode: "native" } } },
    rows: [{ endpoint: "/api/video/generate", body: {} }], origin: "http://127.0.0.1:1",
    fetchImpl: async (url: string) => { calls.push(url); return Response.json({ status: "error", reason: "HTTP 429", auth: { loggedIn: true, health: "healthy", email: "not-for-receipts" } }); },
    ledger: { append: async (entry: object) => { entries.push(entry); } } });
  assert.deepEqual(calls, ["http://127.0.0.1:1/api/grok/status"]);
  assert.equal(result?.reason, "rate-limit"); assert.ok(result && "httpStatus" in result); assert.equal(result.httpStatus, 429);
  assert.equal(JSON.stringify(entries).includes("not-for-receipts"), false);
});
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
let next = 0;
function args(origin: string, rows: object[]) {
  return { origin, matrix: matrixOf(rows), group: "A", limit: { image: 94, video: 19 },
    ledgerPath: join(root, String(next++), "ledger.jsonl"), fixturesDir: root,
    wait: async () => {}, followAttempts: { image: 1, video: 1 } };
}

it("4k stops persist across restart and other stages until explicit receipt-bound approval", async () => {
  const server = await startFakeServer();
  const input = args(server.origin, [row("A17"), row("A21"), row("B16", { group: "B" })]);
  try {
    await assert.rejects(runMatrix({ ...input, after4k: FOUR_K_APPROVAL }), /RECEIPT_REQUIRED/);
    assert.equal(server.posts().length, 0);
    assert.equal((await runMatrix(input)).stopped?.reason, "four-k-review");
    assert.deepEqual(server.posts().map(call => call.tag), ["A17"]);
    assert.equal((await runMatrix({ ...input, stage: "probe" })).stopped?.reason, "four-k-review");
    assert.equal(server.posts().length, 1);
    assert.equal((await runMatrix({ ...input, after4k: FOUR_K_APPROVAL })).stopped, null);
    assert.deepEqual(server.posts().map(call => call.tag), ["A17", "A21"]);
  } finally { await server.close(); }
});

it("an unknown in A blocks C without a video POST", async () => {
  const server = await startFakeServer({ scenario: tag => tag === "A1" ? { job: null } : {} });
  try {
    const input = args(server.origin, [row("A1"), row("C1", { group: "C", costUnit: "video" })]);
    assert.equal((await runMatrix(input)).stopped?.reason, "unknown");
    assert.equal((await runMatrix({ ...input, group: "C" })).stopped?.reason, "blocked-unknown");
    assert.equal(server.posts("C1").length, 0);
  } finally { await server.close(); }
});

it("actual CLI preflight rejects a non-live server before generation", async () => {
  const server = await startFakeServer({ health: { liveCheck: false } });
  try {
    const result = await runMatrix({ ...args(server.origin, [row("A1")]), requireLiveServer: true });
    assert.equal(result.stopped?.reason, "server-not-ready");
    assert.equal(server.posts().length, 0);
  } finally { await server.close(); }
});

it("stage order interleaves provider rows exactly and quota deltas reject reset boundaries", () => {
  assert.deepEqual(stageRows([row("A18"), row("B19", { group: "B" }), row("A16")], "2k").map(item => item.id), ["A16", "A18", "B19"]);
  const before = { available: true, windows: [{ label: "5h", percent: 10, resetsAt: "same" }] };
  assert.equal(quotaDelta(before, { available: true, windows: [{ label: "5h", percent: 12, resetsAt: "same" }] })?.[0]?.deltaPercentagePoints, 2);
  assert.equal(quotaDelta(before, { available: true, windows: [{ label: "5h", percent: 1, resetsAt: "new" }] })?.[0]?.deltaPercentagePoints, null);
});

it("upstream 403 and 429 remain stops even when the app wraps them as 500", () => {
  for (const status of [403, 429]) {
    const result = classify(row("A1"), { outcome: "accepted", httpStatus: 202 }, { terminal: true,
      job: { status: "error", httpStatus: 500, meta: { upstreamHttpStatus: status, retryAfterMs: 2000 } } });
    assert.equal(result.stop, status === 403 ? "auth" : "rate-limit");
    assert.equal(result.httpStatus, status);
    assert.equal(result.retryAfter, "2");
  }
});
