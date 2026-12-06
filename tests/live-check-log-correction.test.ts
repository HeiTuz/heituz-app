import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { correctLogVerdicts } from "../scripts/live-check/correct-log-verdicts.mjs";
import { Ledger, readLedger } from "../scripts/live-check/matrixLedger.mjs";

test("log correction preserves receipt charges, keeps originals, and is idempotent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "log-correction-"));
  try {
    const ledgerPath = join(dir, "ledger.jsonl"), verdictPath = join(dir, "verdicts.jsonl");
    const receipt = { type: "row", phase: "result", rowId: "B32", requestId: "original", outcome: "accepted", counted: { image: 1 },
      verdicts: ["accepted", "fail"], job: { meta: { plannerPrompts: 1 } } };
    const original = JSON.stringify(receipt) + "\n";
    await writeFile(ledgerPath, original);
    await writeFile(verdictPath, JSON.stringify({ rowId: "B32", verdicts: ["fail"], gates: [{ method: "log", state: "fail" }], measures: {}, at: "before" }) + "\n");
    const matrix = { rows: [{ id: "B32", judge: { expect: { payloadHasQuality: false } } }] };
    await correctLogVerdicts(dir, matrix);
    const once = await readFile(ledgerPath, "utf8");
    assert.ok(once.startsWith(original));
    const ledger = new Ledger(ledgerPath, await readLedger(ledgerPath));
    assert.deepEqual(ledger.latest.get("B32").verdicts, ["accepted", "accepted-only"]);
    assert.equal(ledger.charges.get("original").image, 1);
    assert.equal((await readLedger(verdictPath)).length, 2);
    await correctLogVerdicts(dir, matrix);
    assert.equal(await readFile(ledgerPath, "utf8"), once);
    assert.equal((await readLedger(verdictPath)).length, 2);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
