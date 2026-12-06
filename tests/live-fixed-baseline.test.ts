import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixGradeBaseline } from "../scripts/live-check/fix-grade-baseline.mjs";
import { VerdictStore } from "../scripts/live-check/matrixVerdicts.mjs";
import { K_INITIAL, requestScale } from "../scripts/live-check/matrixGrade.mjs";
import { readLedger } from "../scripts/live-check/matrixLedger.mjs";

test("approved baseline stays fixed across restart while A5 scale remains separate", async () => {
  const root = mkdtempSync(join(tmpdir(), "fixed-grade-"));
  const path = join(root, "verdicts.jsonl");
  const row = { id: "A5", lane: "gpt-oauth", body: { size: "1824x1024" } };
  try {
    const store = await VerdictStore.open(path);
    await store.append({ rowId: "A5", verdicts: ["accepted", "pass", "k-drift"], calibration: { lane: "gpt", k: 0.918, drifted: true }, measures: { images: [{ w: 1674, h: 940 }] } });
    await fixGradeBaseline(root, { rows: [row] });
    const restored = await VerdictStore.open(path);
    assert.equal(restored.kOf("gpt"), K_INITIAL.gpt);
    assert.deepEqual(restored.unacknowledgedDrift(), []);
    assert.ok(Math.abs(restored.get("A5").measures.requestScale[0].equivalentScale - 0.917866) < 0.000001);
    assert.deepEqual(restored.get("A5").verdicts, ["accepted", "pass"]);
    const before = await readLedger(path);
    assert.equal(before[0].calibration.drifted, true);
    await fixGradeBaseline(root, { rows: [row] });
    assert.deepEqual(await readLedger(path), before);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("pixel scaling records both axes without changing the resolution grade", () => {
  assert.deepEqual(requestScale({ body: { size: "1360x1024" } }, 1445, 1088), {
    requestedSize: "1360x1024", kind: "pixels", x: 1.0625, y: 1.0625, area: 1.12890625, equivalentScale: 1.0625,
  });
});
