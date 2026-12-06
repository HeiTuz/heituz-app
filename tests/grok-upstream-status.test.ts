import assert from "node:assert/strict";
import { test } from "node:test";
import { grokStageError } from "../lib/grokImageCore.ts";

/** A 5xx or 408 from Grok is answered as 502 by the route; the actual status stays on the error and in its message for the ledger. */
test("an upstream error keeps the status Grok actually answered", () => {
  for (const status of [500, 503, 408]) {
    const error = grokStageError("planner", "Image generation failed. Please try again later.", status) as Error & { status: number; code: string; upstreamStatus: number };
    assert.equal(error.status, 502);
    assert.equal(error.code, "GROK_UPSTREAM_ERROR");
    assert.equal(error.upstreamStatus, status);
    assert.match(error.message, new RegExp(`\\(HTTP ${status}\\)`));
  }
});
