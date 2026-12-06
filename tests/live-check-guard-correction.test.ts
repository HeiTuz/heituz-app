import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classify } from "../scripts/live-check/matrixOutcome.mjs";
import { Ledger, readLedger } from "../scripts/live-check/matrixLedger.mjs";
import { runMatrix } from "../scripts/live-check/matrixRun.mjs";
import { buildResultsDraft } from "../scripts/live-check/matrixReport.mjs";
import { runPreflight } from "../scripts/live-check/matrixServer.mjs";
import { matrixOf, row, startFakeServer } from "./helpers/fakeLiveServer.ts";

const guarded = () => row("P0-3", { group: "P0", guard: true, body: { provider: "grok" }, costUnits: 0,
  costIfGuardFails: { unit: "image", n: 1 }, judge: { methods: ["guard"], expect: { status: 400, code: "GROK_REF_TOO_MANY" } } });
const refusal = { outcome: "refused", httpStatus: 400, response: { code: "REF_TOO_MANY" } };
test("reference preflight opens only over the verified official cap", async () => {
  const rule = { source: "/api/capabilities", field: "defaultReferenceLimit", official: 16, onFail: "unsafe", onWithinCap: "within" };
  const cases: Array<[Record<string, unknown>, number, string | null]> = [
    [{ limits: { maxRefCount: 16 } }, 17, null],
    [{ limits: { maxRefCount: 16 } }, 16, "within"],
    [{ limits: { maxRefCount: 20 } }, 17, "within"],
    [{ limits: { maxRefCount: 5 } }, 17, "unsafe"],
    [{ limits: { maxRefCount: 16.5 } }, 17, "unsafe"],
    [{}, 17, "unsafe"],
    [{ defaultReferenceLimit: null }, 17, "unsafe"],
  ];
  for (const [body, count, expected] of cases) {
    assert.equal(await runPreflight(async () => Response.json(body), "http://127.0.0.1:1", rule, count), expected);
  }
});

test("only the known earlier reference guard is equivalent; upstream evidence still stops", () => {
  assert.deepEqual(classify(guarded(), refusal, null).words, ["refused", "pass"]);
  assert.equal(classify(guarded(), refusal, { job: { meta: { upstreamReached: true } } }).stop, "guard-leak");
  assert.equal(classify(guarded(), { ...refusal, response: { code: "OTHER" } }, null).stop, "guard-leak");
  assert.equal(classify({ ...guarded(), id: "P0-1" }, refusal, null).stop, "guard-leak");
});

test("a stored common-guard refusal is corrected append-only without a second POST", async () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-receipt-"));
  const server = await startFakeServer();
  const ledgerPath = join(dir, "ledger.jsonl");
  const ledger = new Ledger(ledgerPath);
  const original = { type: "row", phase: "result", rowId: "P0-3", group: "P0", requestId: "original-request", status: "sent", final: true,
    outcome: "leaked", verdicts: ["fail"], counted: { image: 1 }, httpStatus: 400, response: refusal.response, job: { terminal: false } };
  await ledger.append(original);
  try {
    const result = await runMatrix({ matrix: matrixOf([guarded()]), group: "P0", origin: server.origin, limit: { image: 94, video: 19 },
      ledgerPath, fixturesDir: dir, wait: async () => {} });
    assert.equal(result.stopped, null); assert.equal(result.spent.image, 0); assert.equal(server.posts().length, 0);
    const entries = await readLedger(ledgerPath), rows = entries.filter(entry => entry.type === "row");
    assert.equal(rows.length, 2); assert.equal(rows[0].outcome, "leaked"); assert.equal(rows[1].outcome, "refused");
    assert.equal(rows[1].requestId, rows[0].requestId); assert.deepEqual(rows[1].counted, {});
    assert.equal(rows[1].correction.previousOutcome, "leaked");
    assert.match(buildResultsDraft({ matrix: matrixOf([guarded()]), entries, records: [], date: "fixture" }), /센 사용량: 이미지 0장, 영상 0편/);
  } finally { await server.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
