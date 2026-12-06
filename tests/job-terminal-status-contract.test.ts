// Terminal-status boundary (roadmap 050).
//
// The success vocabulary is split: finishJob defaults to "completed" while
// other producers write "done". normalizeTerminalStatus is the one seam that
// collapses every spelling, so a producer calling finishJob(requestId)
// without a status cannot strand a consumer.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeTerminalStatus, isTerminalSuccess, TERMINAL_SUCCESS } from "../lib/jobStatus.ts";

describe("terminal status normalization", () => {
  it("collapses every success spelling that reaches the snapshot", () => {
    for (const spelling of ["done", "completed", "complete", "COMPLETED", " done "]) {
      assert.equal(normalizeTerminalStatus(spelling), "done", `${spelling} must count as success`);
      assert.equal(isTerminalSuccess(spelling), true);
    }
    assert.equal(TERMINAL_SUCCESS, "done");
  });

  it("keeps failure spellings out of the success bucket", () => {
    assert.equal(normalizeTerminalStatus("error"), "error");
    assert.equal(normalizeTerminalStatus("failed"), "error");
    assert.equal(normalizeTerminalStatus("canceled"), "canceled");
    assert.equal(normalizeTerminalStatus("cancelled"), "canceled");
    for (const spelling of ["error", "failed", "canceled"]) {
      assert.equal(isTerminalSuccess(spelling), false);
    }
  });

  it("refuses unknown values instead of guessing success", () => {
    for (const value of ["weird", "", null, undefined, 42, {}]) {
      assert.equal(normalizeTerminalStatus(value), "unknown");
      assert.equal(isTerminalSuccess(value), false);
    }
  });
});
