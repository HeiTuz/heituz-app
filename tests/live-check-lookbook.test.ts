import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkBudget, recordingFetch, summarize } from "../scripts/live-check/lookbookCheck.mjs";

describe("lookbook check", () => {
  it("refuses a live run without --max-images or above it", () => {
    assert.throws(() => checkBudget([1, 2, 3], Number.NaN), /MAX_IMAGES_REQUIRED/);
    assert.throws(() => checkBudget([1, 2, 3], 5), /MAX_IMAGES_EXCEEDED/);
    assert.equal(checkBudget([1, 2, 3], 6), 6);
  });

  it("summarizes per step and finds the first failure", () => {
    const { perStep, firstFailure } = summarize([
      { step: 1, ok: true }, { step: 2, ok: true }, { step: 2, ok: false, error: "FAL_AUTH_REJECTED" }, { step: 3, ok: false, error: "x" },
    ]);
    assert.deepEqual(perStep, [{ step: 1, ok: 1, failed: 0 }, { step: 2, ok: 1, failed: 1 }, { step: 3, ok: 0, failed: 1 }]);
    assert.equal(firstFailure?.error, "FAL_AUTH_REJECTED");
  });

  it("records the raw answer without the key and still hands the body on", async () => {
    const rows: Record<string, unknown>[] = [];
    const fake = (async () => new Response(JSON.stringify({ code: 401, msg: "denied" }), { status: 200 })) as unknown as typeof fetch;
    const wrapped = recordingFetch(fake, (row: Record<string, unknown>) => rows.push(row), () => ({ step: 2, index: 1 }));
    const response = await wrapped("https://api.kie.ai/api/v1/jobs/createTask", { headers: { Authorization: "Bearer secret" } });
    assert.equal((await response.json() as { code: number }).code, 401);
    assert.deepEqual({ ...rows[0], ms: 0 }, { type: "http", step: 2, index: 1, stage: "create", httpStatus: 200, code: 401, msg: "denied", ms: 0 });
    assert.doesNotMatch(JSON.stringify(rows), /secret/);
  });
});
