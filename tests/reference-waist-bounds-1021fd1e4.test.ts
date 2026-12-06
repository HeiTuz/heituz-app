import assert from "node:assert/strict";
import { it } from "node:test";
import { waistBounds1021fd1e4 } from "../ui/src/lib/retouch/referenceWaistBounds1021fd1e4.ts";

const f32 = (hex: number): number => new Float32Array(new Uint32Array([hex >>> 0]).buffer)[0];

it("scales the four inputs when +0x1c/w2 and +0x20/w3 are 1", () => {
  const half = f32(0x3f000000);
  const negHalf = f32(0xbf000000);
  const out = waistBounds1021fd1e4({
    in0: 0,
    in4: 0,
    in8: 1,
    inC: 1,
    at1c: 100,
    at20: 50,
    w2: 100,
    w3: 50,
  });
  assert.equal(out.sx, 1);
  assert.equal(out.sy, 1);
  assert.ok(Math.abs(out.out4 - negHalf) < 1e-6);
  assert.ok(Math.abs(out.out5 - negHalf) < 1e-6);
  assert.ok(Math.abs(out.out6 - 1 - half) < 1e-6);
  assert.ok(Math.abs(out.out7 - 1 - half) < 1e-6);
});

it("throws when scvtf of w2 or w3 is 0", () => {
  const base = { in0: 0, in4: 0, in8: 1, inC: 1, at1c: 100, at20: 50, w2: 100, w3: 50 };
  assert.throws(() => waistBounds1021fd1e4({ ...base, w2: 0 }), /0x1021fd1e4 denominator/);
  assert.throws(() => waistBounds1021fd1e4({ ...base, w3: 0 }), /0x1021fd1e4 denominator/);
});
