import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * G16: the bundle-C option normalization changed what a ledger attempt of a model that
 * is no longer offered reports when it is looked up again. The attempt keeps the quality it was sent with: the ledger is never
 * re-normalized. (The stale-plan-hash refusal this file used to pin was nano-banana-2's; that model is gone, and the golden hashes
 * of the model the lane still runs live in tests/model-controls-hash-parity.test.ts.)
 */

test("an attempt sent before the change keeps the quality it was sent with when it is looked up again (G16: the ledger is not re-normalized)", async () => {
  const { sidecarSourceOfAttempt } = await import("../lib/fal/lookup.ts");
  // The snapshot of an NB2 attempt submitted under the old rule, which kept quality "low" in its params.
  const attempt = { id: "att-legacy", provider: "fal", model: "nano-banana-2", outputNodeId: "n_out",
    requestSnapshot: { params: { provider: "fal", model: "nano-banana-2", quality: "low", size: "fal:1:1:1K", prompt: "p" } } };
  const receipt = { context: { parentNodeId: null, sessionId: null, clientNodeId: "c", elementRevisions: {}, refsCount: 0 }, jobRequestId: "job" };
  const source = sidecarSourceOfAttempt(attempt as never, receipt as never);
  assert.equal(source.quality, "low", "the recorded quality is what the lookup reports, whatever the lane takes now");
  assert.equal(source.model, "nano-banana-2", "the model of a past attempt is kept, retired or not");
});
