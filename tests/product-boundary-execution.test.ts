import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import type { CoreProviderId } from "../lib/providers/registry.ts";
import type { ExecutionSurface } from "../lib/providers/execution/types.ts";
import { executionTestProcess } from "./_executionTestProcess.ts";
import { openBoundaryProbe, requestFor, type BoundaryProbe } from "./_executionBoundaryProbe.ts";

const SURFACES: ExecutionSurface[] = ["classic", "node", "edit", "multimode"];
const BLOCKED: Record<string, string> = {
  api: "PRODUCT_BYOK_UNAVAILABLE", "grok-api": "PRODUCT_BYOK_UNAVAILABLE", "gemini-api": "PRODUCT_BYOK_UNAVAILABLE",
  atlascloud: "PRODUCT_BYOK_UNAVAILABLE", minimax: "PRODUCT_BYOK_UNAVAILABLE", nai: "PRODUCT_BYOK_UNAVAILABLE",
  agy: "PRODUCT_LANE_UNAVAILABLE", comfy: "PRODUCT_LANE_UNAVAILABLE", fal: "PRODUCT_CREDIT_UNAVAILABLE",
};

if (executionTestProcess(import.meta.url)) {
  let probe: BoundaryProbe;
  before(async () => { probe = await openBoundaryProbe(); });
  after(async () => { await probe?.close(); });

  for (const surface of SURFACES) {
    for (const [lane, code] of Object.entries(BLOCKED)) {
      test(surface + "/" + lane + ": a product refuses before any transport is called", async () => {
        probe.reset();
        probe.ctx.distribution = "product";
        await assert.rejects(probe.prepareImageExecution(probe.ctx, requestFor(surface, lane as CoreProviderId, probe.source)),
          { status: 409, code });
        assert.deepEqual(probe.calls, []);
      });
    }
    for (const lane of ["oauth", "grok"] as const) {
      test(surface + "/" + lane + ": a product still runs the subscription lane", async () => {
        probe.reset();
        probe.ctx.distribution = "product";
        const result = await (await probe.prepareImageExecution(probe.ctx, requestFor(surface, lane, probe.source))).execute();
        assert.ok(probe.calls.length > 0);
        assert.equal(result.kind, surface === "multimode" ? "sequence" : "single");
      });
    }
  }

  test("a development context runs the lanes a product refuses", async () => {
    probe.reset();
    probe.ctx.distribution = "development";
    for (const lane of ["api", "grok-api", "gemini-api", "atlascloud", "minimax", "agy"] as const) {
      const before = probe.calls.length;
      await (await probe.prepareImageExecution(probe.ctx, requestFor("classic", lane, probe.source))).execute();
      assert.ok(probe.calls.length > before, lane);
    }
  });
}
