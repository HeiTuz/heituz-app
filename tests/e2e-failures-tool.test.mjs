import test from "node:test";
import assert from "node:assert/strict";
import { compare, normalise, parseLog } from "../scripts/ui/e2e-failures.mjs";

// scripts/ui/e2e-failures.mjs turns the runner's per-spec logs into counts and a failure list and judges "new failures" against a baseline list.

test("names are matched as `spec.ts › title` with the e2e/ prefix, the line and column and the duration removed", () => {
  assert.equal(normalise("e2e/library-viewer.spec.ts:108:3 › keeps a big picture (30.0s)"), "library-viewer.spec.ts › keeps a big picture");
  assert.equal(normalise("library-viewer.spec.ts › keeps a big picture"), "library-viewer.spec.ts › keeps a big picture");
  assert.equal(normalise("a.spec.ts:1:1 › takes 629ms (629ms)"), "a.spec.ts › takes 629ms");
});

test("a log gives its counts and its failed lines once each", () => {
  const log = [
    "  ✓   1 e2e/a.spec.ts:5:1 › fine (1.0s)",
    "  ✘   2 e2e/a.spec.ts:9:1 › broken one (629ms)",
    "  ✘   3 [chromium] › e2e/a.spec.ts:12:1 › broken two (1.2s)",
    "  ✘   3 [chromium] › e2e/a.spec.ts:12:1 › broken two (1.2s)",
    "  2 failed", "  1 passed (3.1s)",
  ].join("\n");
  const parsed = parseLog(log);
  assert.deepEqual([parsed.passed, parsed.failed, parsed.summarised], [1, 2, true]);
  assert.deepEqual(parsed.failures, ["a.spec.ts › broken one", "a.spec.ts › broken two"]);
  assert.equal(parseLog("Error: server did not start").summarised, false, "a log with no summary is reported, not counted as clean");
});

test("compare separates new failures from the ones the baseline already had and from what got fixed", () => {
  const result = compare(["a.spec.ts › old", "b.spec.ts › new"], ["a.spec.ts › old", "c.spec.ts › fixed"]);
  assert.deepEqual(result, { newFailures: ["b.spec.ts › new"], stillFailing: ["a.spec.ts › old"], fixedSinceBaseline: ["c.spec.ts › fixed"] });
});
