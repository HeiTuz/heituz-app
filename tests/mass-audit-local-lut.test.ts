import assert from "node:assert/strict";
import { test } from "node:test";
import { LocalPipeline } from "../ui/src/lib/retouch/localPipeline.ts";
import { createLocalAdjustment } from "../ui/src/lib/retouch/localRecipe.ts";
import { DEFAULT_RECIPE } from "../ui/src/lib/retouch/recipe.ts";

test("R1: local luma LUT uploads lifted black and saturated channels without wrapping", () => {
  let uploaded: Uint8Array = new Uint8Array();
  // Only the WebGL transport is fake; the real pipeline computes every LUT entry.
  const gl = new Proxy<WebGL2RenderingContext>(Object.create(null), {
    get(_target, key) {
      if (key === "texImage3D") return (...args: unknown[]) => {
        const data = args.at(-1);
        assert.ok(data instanceof Uint8Array);
        uploaded = data;
      };
      if (typeof key === "string" && key === key.toUpperCase()) return 1;
      if (typeof key === "string" && key.startsWith("create")) return () => ({});
      return () => 1;
    },
  });
  const local = createLocalAdjustment("radial", "r1");
  local.curves = { ...DEFAULT_RECIPE.curves, luma: [{ x: 0, y: 0.2 }, { x: 1, y: 1 }] };
  const pipeline = new LocalPipeline(gl);
  try {
    pipeline.prepare(2, 1);
    pipeline.run([local], 2, 1);
    const pixels = [[0, 0, 0], [63, 0, 0], [0, 63, 0], [0, 0, 63], [63, 63, 63]].map(([r, g, b]) => {
      const i = ((b * 64 + g) * 64 + r) * 4;
      return [...uploaded.subarray(i, i + 4)];
    });
    assert.deepEqual(pixels, [
      [51, 51, 51, 255], [255, 0, 0, 255], [0, 255, 0, 255],
      [0, 0, 255, 255], [255, 255, 255, 255],
    ]);
  } finally {
    pipeline.dispose();
  }
});
