import assert from "node:assert/strict";
import { it } from "node:test";
import { skinTextureWarpedRegion } from "../ui/src/lib/retouch/skinTextureWarp.ts";
import { skinTextureStrength } from "../ui/src/lib/retouch/skinTexturePipeline.ts";

const region = { left: .2, top: .2, width: .3, height: .4 };
function field(shift: number) {
  const width = 128, height = 128, data = new Float32Array(width * height * 2);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = (y * width + x) * 2;
    data[index] = (x + .5) / width - shift;
    data[index + 1] = (y + .5) / height;
  }
  return { width, height, data };
}

it("keeps an unwarped or locally identity region unchanged", () => {
  assert.equal(skinTextureWarpedRegion(region, null), region);
  assert.equal(skinTextureWarpedRegion(region, field(0)), region);
});

it("follows a translated backward field and keeps the crop in frame", () => {
  const moved = skinTextureWarpedRegion(region, field(.15));
  assert.ok(Math.abs(moved.left - .35) <= 2 / 128);
  assert.ok(Math.abs(moved.top - .2) <= 2 / 128);
  assert.ok(moved.left >= 0 && moved.top >= 0 && moved.left + moved.width <= 1 && moved.top + moved.height <= 1);
});

it("maps the signed texture endpoints and retains the shader dead zone", () => {
  assert.equal(skinTextureStrength(-100), .49);
  assert.equal(skinTextureStrength(100), 1);
  assert.equal(skinTextureStrength(0), 0);
  assert.ok(skinTextureStrength(-2) < .01);
  assert.equal(skinTextureStrength(1), .01);
  assert.ok(skinTextureStrength(-3) > .01);
});
