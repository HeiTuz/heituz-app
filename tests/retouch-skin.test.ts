import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DetectionResult, Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { SEGMENT_CLASSES } from "../ui/src/lib/retouch/detectTypes.ts";
import { DEFAULT_RECIPE, isRecipeNeutral, readRecipe, resetSection } from "../ui/src/lib/retouch/recipe.ts";
import { BROW_LEFT, BROW_RIGHT, EYE_LEFT, EYE_RIGHT, FACE_OVAL, LIPS_INNER, LIPS_OUTER, mouthOpen } from "../ui/src/lib/retouch/skinGeometry.ts";
import { buildSkinMasks } from "../ui/src/lib/retouch/skinMask.ts";
import { MIN_DETAIL_KEEP, smoothPixel, brightenEyes, whitenTeeth, toneChroma, type Rgb } from "../ui/src/lib/retouch/skinMath.ts";
import { buildSkinBase, composeSkinPack } from "../ui/src/lib/retouch/skinPack.ts";
import { DEFAULT_SKIN, SKIN_SUPPORTED_KEYS, normalizeSkin, skinActive } from "../ui/src/lib/retouch/skinRecipe.ts";
import { detectBlemishes, rasterFix, ringFill } from "../ui/src/lib/retouch/skinSpots.ts";
import { newPlane } from "../ui/src/lib/retouch/skinGeometry.ts";

function onRing(points: Landmark[], indices: number[], cx: number, cy: number, rx: number, ry: number) {
  indices.forEach((index, k) => {
    const a = (k / indices.length) * Math.PI * 2;
    points[index] = { x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry, z: 0 };
  });
}

/** A face on a 1:1 picture: oval 0.4 wide, eyes at y 0.42, mouth at y 0.66; mouthGap is the lip opening in image fractions. */
function face(mouthGap: number): Landmark[] {
  const points: Landmark[] = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  onRing(points, FACE_OVAL, 0.5, 0.5, 0.2, 0.28);
  onRing(points, EYE_RIGHT, 0.42, 0.42, 0.04, 0.018);
  onRing(points, EYE_LEFT, 0.58, 0.42, 0.04, 0.018);
  onRing(points, BROW_RIGHT, 0.42, 0.37, 0.05, 0.008);
  onRing(points, BROW_LEFT, 0.58, 0.37, 0.05, 0.008);
  onRing(points, LIPS_OUTER, 0.5, 0.66, 0.07, 0.03);
  onRing(points, LIPS_INNER, 0.5, 0.66, 0.05, mouthGap / 2);
  points[13] = { x: 0.5, y: 0.66 - mouthGap / 2, z: 0 };
  points[14] = { x: 0.5, y: 0.66 + mouthGap / 2, z: 0 };
  points[98] = { x: 0.47, y: 0.56, z: 0 };
  points[327] = { x: 0.53, y: 0.56, z: 0 };
  points[2] = { x: 0.5, y: 0.57, z: 0 };
  return points;
}

function detection(mouthGap = 0.0): DetectionResult {
  const size = 256;
  const classes = SEGMENT_CLASSES.map(() => new Float32Array(size * size));
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const inside = ((x / size - 0.5) / 0.22) ** 2 + ((y / size - 0.5) / 0.3) ** 2 < 1;
    classes[inside ? 3 : 0][y * size + x] = 1;
  }
  return {
    imageId: "skin", original: { width: 1024, height: 1024 }, input: { width: 1024, height: 1024 },
    kinds: ["face", "segmentation"], faces: [face(mouthGap)], poses: null, segmentation: { width: size, height: size, classes },
  };
}

const at = (plane: { data: Float32Array; width: number }, x: number, y: number) => plane.data[Math.round(y * plane.width) * plane.width + Math.round(x * plane.width)];

describe("skin recipe", () => {
  it("defaults every skin slider to 0 and keeps a fresh recipe neutral", () => {
    assert.deepEqual(DEFAULT_RECIPE.skin, DEFAULT_SKIN);
    for (const key of SKIN_SUPPORTED_KEYS) assert.equal(DEFAULT_SKIN[key], 0);
    assert.equal(skinActive(DEFAULT_SKIN), false);
    assert.equal(isRecipeNeutral(DEFAULT_RECIPE), true);
    assert.equal(isRecipeNeutral({ ...DEFAULT_RECIPE, skin: { ...DEFAULT_SKIN, spots: [[{ x: 0.5, y: 0.5, r: 0.01 }]] } }), false);
    assert.deepEqual(resetSection({ ...DEFAULT_RECIPE, skin: { ...DEFAULT_SKIN, smooth: 40 } }, "skin").skin, DEFAULT_SKIN);
  });

  it("reads a recipe saved before the skin section existed and repairs damaged values", () => {
    const { skin: _skin, ...old } = DEFAULT_RECIPE;
    const loaded = readRecipe(old);
    assert.deepEqual(loaded.skin, DEFAULT_SKIN);
    assert.deepEqual(loaded.color, DEFAULT_RECIPE.color);
    const damaged = normalizeSkin({ smooth: 500, tone: "x", scope: "bogus", selected: -3, spots: [[{ x: 2, y: 0.5, r: 0.01 }, null], 7] });
    assert.equal(damaged.smooth, 100);
    assert.equal(damaged.tone, 0);
    assert.equal(damaged.scope, "face");
    assert.equal(damaged.selected, 0);
    assert.deepEqual(damaged.spots, [[{ x: 1, y: 0.5, r: 0.01 }]]);
  });
});

describe("skin mask", () => {
  const masks = buildSkinMasks(detection(), 0, "face", 256, 256);

  it("is 0 on eyes, brows, lips, nostrils and the background, and about 1 on open skin", () => {
    for (const [x, y] of [[0.42, 0.42], [0.58, 0.42], [0.42, 0.37], [0.58, 0.37], [0.5, 0.66], [0.47, 0.56], [0.1, 0.1], [0.9, 0.5]]) {
      assert.ok(at(masks.skin, x, y) < 0.02, `protected ${x},${y} = ${at(masks.skin, x, y)}`);
    }
    for (const [x, y] of [[0.4, 0.54], [0.6, 0.54], [0.5, 0.3], [0.5, 0.74]]) {
      assert.ok(at(masks.skin, x, y) > 0.95, `skin ${x},${y} = ${at(masks.skin, x, y)}`);
    }
  });

  it("changes smoothly: no neighbouring pixels differ by more than a quarter", () => {
    const { data, width, height } = masks.skin;
    let worst = 0;
    for (let y = 0; y < height; y += 1) for (let x = 0; x + 1 < width; x += 1) {
      worst = Math.max(worst, Math.abs(data[y * width + x] - data[y * width + x + 1]));
      if (y + 1 < height) worst = Math.max(worst, Math.abs(data[y * width + x] - data[(y + 1) * width + x]));
    }
    assert.ok(worst <= 0.25, `largest step ${worst}`);
  });

  it("covers the eye openings and the band under them, and only the band", () => {
    assert.ok(at(masks.eye, 0.42, 0.42) > 0.9);
    assert.ok(at(masks.eye, 0.5, 0.5) === 0);
    assert.ok(at(masks.circles, 0.42, 0.47) > 0.5);
    assert.ok(at(masks.circles, 0.42, 0.3) === 0);
  });

  it("keeps teeth off while the mouth is closed and on while it is open", () => {
    const closed = detection(0.002);
    assert.equal(mouthOpen(closed.faces![0], closed), false);
    assert.equal(buildSkinMasks(closed, 0, "face", 128, 128).teeth.data.some((v) => v > 0), false);
    const open = detection(0.05);
    assert.equal(mouthOpen(open.faces![0], open), true);
    const teeth = buildSkinMasks(open, 0, "face", 128, 128);
    assert.ok(at(teeth.teeth, 0.5, 0.66) > 0.5);
    assert.equal(at(teeth.teeth, 0.5, 0.5), 0);
  });

  it("selects the requested face and gives nothing without a face", () => {
    const empty = buildSkinMasks({ ...detection(), faces: [] }, 0, "face", 64, 64);
    assert.equal(empty.faceWidth, 0);
    assert.ok(empty.skin.data.every((v) => v === 0));
    assert.ok(buildSkinMasks(detection(), 3, "face", 64, 64).skin.data.every((v) => v === 0));
  });
});

describe("skin maths", () => {
  it("returns the pixel unchanged at strength 0, for every 8-bit value", () => {
    for (let v = 0; v < 256; v += 1) {
      const c: Rgb = [v / 255, (255 - v) / 255, (v * 7 % 256) / 255];
      const blur: Rgb = [0.4, 0.5, 0.3];
      for (const out of [smoothPixel(c, blur, 0, 1), toneChroma(c, blur, blur, 0, 1), brightenEyes(c, 0, 1), whitenTeeth(c, 0, 0, 1), smoothPixel(c, blur, 1, 0)]) {
        assert.deepEqual(out.map((x) => Math.round(x * 255)), c.map((x) => Math.round(x * 255)));
      }
    }
  });

  it("keeps at least 30 percent of the fine detail at the maximum slider", () => {
    const blur: Rgb = [0.5, 0.5, 0.5];
    const c: Rgb = [0.52, 0.52, 0.52];
    const out = smoothPixel(c, blur, 1, 1);
    const kept = (out[0] - blur[0]) / (c[0] - blur[0]);
    assert.ok(kept >= MIN_DETAIL_KEEP - 1e-9 && kept < 0.35, `kept ${kept}`);
    const edge = smoothPixel([0.8, 0.8, 0.8], blur, 1, 1);
    assert.ok(Math.abs(edge[0] - 0.8) < 1e-9, "a strong edge stays whole");
  });

  it("moves colour toward the skin average without changing brightness", () => {
    const luma = (c: Rgb) => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
    const red: Rgb = [0.8, 0.5, 0.45];
    const mean: Rgb = [0.7, 0.55, 0.5];
    const out = toneChroma(red, red, mean, 1, 1);
    assert.ok(out[0] < red[0]);
    assert.ok(Math.abs(luma(out) - luma(red)) < 1e-9);
  });
});

describe("blemish detection", () => {
  const size = 256;
  const image = { width: size, height: size, data: new Uint8Array(size * size * 4) };
  for (let i = 0; i < size * size; i += 1) image.data.set([205, 160, 140, 255], i * 4);
  const dot = (cx: number, cy: number, r: number) => {
    for (let y = cy - r; y <= cy + r; y += 1) for (let x = cx - r; x <= cx + r; x += 1) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) image.data.set([150, 90, 90, 255], (y * size + x) * 4);
    }
  };
  dot(100, 100, 3);
  dot(180, 60, 3);
  const skin = newPlane(size, size);
  skin.data.fill(1);
  for (let y = 40; y < 80; y += 1) for (let x = 160; x < 200; x += 1) skin.data[y * size + x] = 0;

  it("finds a dark dot on skin and ignores one inside a protected region", () => {
    const found = detectBlemishes(image, skin, 180);
    assert.ok(found.some((s) => Math.hypot(s.x - 100, s.y - 100) <= 3), JSON.stringify(found.slice(0, 5)));
    assert.ok(found.every((s) => Math.hypot(s.x - 180, s.y - 60) > 10));
  });

  it("ignores a dark gap between bright areas, which has an edge on one side", () => {
    const gap = { width: size, height: size, data: image.data.slice() };
    for (let y = 120; y < 220; y += 1) for (let x = 0; x < size; x += 1) {
      gap.data.set(x < 30 ? [230, 200, 190, 255] : x < 34 ? [120, 70, 70, 255] : [205, 160, 140, 255], (y * size + x) * 4);
    }
    const found = detectBlemishes(gap, skin, 180);
    assert.ok(found.every((s) => !(s.y > 130 && s.y < 210 && s.x < 45)), JSON.stringify(found.filter((s) => s.y > 120)));
  });

  it("fills a spot with the colour around it and leaves the rest alone", () => {
    const fix = rasterFix(image, [{ x: 100, y: 100, r: 4, weight: 1 }]);
    const centre = (100 * size + 100) * 4;
    assert.equal(fix[centre + 3], 255);
    assert.deepEqual([...fix.slice(centre, centre + 3)], [205, 160, 140]);
    assert.equal(fix[(10 * size + 10) * 4 + 3], 0);
    assert.deepEqual(ringFill(image, 100, 100, 4).map((v) => Math.round(v * 255)), [205, 160, 140]);
  });

  it("builds the pack: brush spots are always filled, auto spots follow the slider", () => {
    const base = buildSkinBase(detection(), image, 0, "face");
    const manual = composeSkinPack(base, { ...DEFAULT_SKIN, spots: [[{ x: 0.5, y: 0.5, r: 0.02 }]] });
    assert.equal(manual.fix[(128 * size + 128) * 4 + 3], 255);
    const off = composeSkinPack(base, DEFAULT_SKIN);
    assert.ok(off.fix.every((v) => v === 0));
    assert.equal(off.mouthOpen, false);
  });
});
