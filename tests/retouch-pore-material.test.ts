import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSkinPoreMaterial } from "../ui/src/lib/retouch/skinPoreMaterial.ts";

describe("skin pore material", () => {
  it("generates nondegenerate material at the smallest valid size", () => {
    const material = buildSkinPoreMaterial({ size: 8, seed: 1 });
    const gray = Array.from({ length: 64 }, (_, index) => material[index * 4]);
    assert.ok(Math.min(...gray) > 0 && Math.max(...gray) < 255);
    assert.ok(Math.max(...gray) > Math.min(...gray));
  });

  it("generates deterministic grayscale RGBA bytes from size and seed", () => {
    const material = buildSkinPoreMaterial({ size: 96, seed: 314159 });
    assert.deepEqual(material, buildSkinPoreMaterial({ size: 96, seed: 314159 }));
    assert.equal(material.length, 96 * 96 * 4);
    for (let offset = 0; offset < material.length; offset += 4) {
      assert.equal(material[offset], material[offset + 1]);
      assert.equal(material[offset], material[offset + 2]);
      assert.equal(material[offset + 3], 255);
      assert.ok(material[offset] >= 33 && material[offset] <= 211);
    }
    assert.notDeepEqual(material, buildSkinPoreMaterial({ size: 96, seed: 314160 }));
  });

  it("matches the requested material statistics within tolerance", () => {
    const material = buildSkinPoreMaterial({ size: 192, seed: 271828 });
    const values = new Uint8Array(material.length / 4);
    for (let pixel = 0; pixel < values.length; pixel += 1) values[pixel] = material[pixel * 4];
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
    assert.ok(Math.abs(mean - 121.6743) <= 2, `mean ${mean}`);
    assert.ok(Math.abs(Math.sqrt(variance) - 20.8982) <= 3, `std ${Math.sqrt(variance)}`);
  });

  it("rejects sizes outside the supported range and non-integer inputs", () => {
    for (const size of [7, 2049, 8.5, Number.NaN]) {
      assert.throws(() => buildSkinPoreMaterial({ size, seed: 1 }), RangeError);
    }
    assert.equal(buildSkinPoreMaterial({ size: 8, seed: 1 }).length, 8 * 8 * 4);
    assert.equal(buildSkinPoreMaterial({ size: 2048, seed: 1 }).length, 2048 * 2048 * 4);
  });

  it("rejects seeds that are not finite integers", () => {
    for (const seed of [1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => buildSkinPoreMaterial({ size: 8, seed }), RangeError);
    }
  });
});
