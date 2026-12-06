import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DetectionResult, Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { SEGMENT_CLASSES } from "../ui/src/lib/retouch/detectTypes.ts";
import { PORTRAIT_SOURCE } from "../ui/src/lib/retouch/portraitShaders.ts";
import {
  CLIP_CEILING, DEFAULT_PORTRAIT_TONE, buildPortraitMask, packPortraitMasks, portraitActive, portraitGrid, portraitTonePixel,
  type PortraitToneParams, type PortraitWeights,
} from "../ui/src/lib/retouch/portraitTone.ts";
import { BROW_LEFT, BROW_RIGHT, EYE_LEFT, EYE_RIGHT, FACE_OVAL, LIPS_INNER, LIPS_OUTER } from "../ui/src/lib/retouch/skinGeometry.ts";
import type { Rgb } from "../ui/src/lib/retouch/skinMath.ts";

function onRing(points: Landmark[], indices: number[], cx: number, cy: number, rx: number, ry: number) {
  indices.forEach((index, k) => {
    const a = (k / indices.length) * Math.PI * 2;
    points[index] = { x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry, z: 0 };
  });
}

/** A face of oval half-width 0.1 centred at (cx, 0.5) on a 1:1 picture. */
function face(cx: number): Landmark[] {
  const points: Landmark[] = Array.from({ length: 478 }, () => ({ x: cx, y: 0.5, z: 0 }));
  onRing(points, FACE_OVAL, cx, 0.5, 0.1, 0.28);
  onRing(points, EYE_RIGHT, cx - 0.04, 0.42, 0.02, 0.01);
  onRing(points, EYE_LEFT, cx + 0.04, 0.42, 0.02, 0.01);
  onRing(points, BROW_RIGHT, cx - 0.04, 0.37, 0.025, 0.005);
  onRing(points, BROW_LEFT, cx + 0.04, 0.37, 0.025, 0.005);
  onRing(points, LIPS_OUTER, cx, 0.66, 0.035, 0.02);
  onRing(points, LIPS_INNER, cx, 0.66, 0.025, 0.004);
  points[234] = { x: cx - 0.1, y: 0.5, z: 0 };
  points[10] = { x: cx, y: 0.22, z: 0 };
  points[454] = { x: cx + 0.1, y: 0.5, z: 0 };
  return points;
}

function detection(centres: number[]): DetectionResult {
  const size = 256;
  const classes = SEGMENT_CLASSES.map(() => new Float32Array(size * size));
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const inside = centres.some((cx) => ((x / size - cx) / 0.11) ** 2 + ((y / size - 0.5) / 0.3) ** 2 < 1);
    classes[inside ? 3 : 0][y * size + x] = 1;
  }
  return {
    imageId: "portrait", original: { width: 1024, height: 1024 }, input: { width: 1024, height: 1024 },
    kinds: ["face", "segmentation"], faces: centres.map(face), poses: null, segmentation: { width: size, height: size, classes },
  };
}

const params = (over: Partial<PortraitToneParams>): PortraitToneParams => ({ ...DEFAULT_PORTRAIT_TONE, ...over });
const full: PortraitWeights = { cheek: 1, forehead: 1, mouth: 1, skin: 1 };
const none: PortraitWeights = { cheek: 0, forehead: 0, mouth: 0, skin: 0 };
const at = (plane: { data: Float32Array; width: number }, x: number, y: number) => plane.data[Math.round(y * plane.width) * plane.width + Math.round(x * plane.width)];
const SIZE = 256;

describe("portrait tone pixel", () => {
  it("returns the input untouched for default params and for zero weights", () => {
    const c: Rgb = [0.83, 0.61, 0.52];
    assert.equal(portraitActive(DEFAULT_PORTRAIT_TONE), false);
    assert.deepEqual(portraitTonePixel(c, full, DEFAULT_PORTRAIT_TONE), c);
    assert.deepEqual(portraitTonePixel(c, none, params({ cheekPlump: 100, foreheadPlump: 100, smile: 100, faceHighlight: 100 })), c);
  });

  it("scales a mid grey by the known volume gain and keeps colour ratios (texture is only scaled)", () => {
    const [r, g, b] = portraitTonePixel([0.4, 0.3, 0.2], { ...full, forehead: 0, mouth: 0 }, params({ cheekPlump: 100 }));
    assert.ok(Math.abs(r - 0.4 * 1.14) < 1e-9 && Math.abs(g - 0.3 * 1.14) < 1e-9 && Math.abs(b - 0.2 * 1.14) < 1e-9);
    const half = portraitTonePixel([0.4, 0.3, 0.2], { ...full, forehead: 0, mouth: 0 }, params({ cheekPlump: 50 }));
    assert.ok(Math.abs(half[0] - 0.4 * 1.07) < 1e-9);
  });

  it("darkens the faint negative rim and brightens or darkens the mouth area with the smile sign", () => {
    assert.ok(portraitTonePixel([0.5, 0.5, 0.5], { ...full, cheek: -0.5, forehead: 0, mouth: 0 }, params({ cheekPlump: 100 }))[0] < 0.5);
    const up = portraitTonePixel([0.5, 0.5, 0.5], { ...full, cheek: 0, forehead: 0 }, params({ smile: 100 }))[0];
    const down = portraitTonePixel([0.5, 0.5, 0.5], { ...full, cheek: 0, forehead: 0 }, params({ smile: -100 }))[0];
    assert.ok(up > 0.5 && down < 0.5);
    assert.ok(Math.abs(up - 0.5 * 1.1) < 1e-9 && Math.abs(down - 0.5 * 0.9) < 1e-9);
  });

  it("highlights bright skin only", () => {
    const p = params({ faceHighlight: 100 });
    const w = { ...full, cheek: 0, forehead: 0, mouth: 0 };
    assert.deepEqual(portraitTonePixel([0.3, 0.25, 0.2], w, p), [0.3, 0.25, 0.2]);
    const bright = portraitTonePixel([0.8, 0.7, 0.6], w, p);
    assert.ok(bright[0] > 0.8 && bright[1] > 0.7 && bright[2] > 0.6);
    const mid = portraitTonePixel([0.6, 0.55, 0.5], w, p)[0] - 0.6;
    assert.ok(mid > 0 && mid < bright[0] - 0.8, "weaker in the mid tones than in the highlights");
  });

  it("never pushes a pixel past the white ceiling, whatever the sliders", () => {
    const all = params({ cheekPlump: 100, foreheadPlump: 100, smile: 100, faceHighlight: 100 });
    for (const c of [[0.97, 0.9, 0.8], [0.99, 0.95, 0.9], [1, 1, 1], [0.9, 0.92, 0.7]] as Rgb[]) {
      const out = portraitTonePixel(c, full, all);
      const limit = Math.max(Math.max(...c), CLIP_CEILING);
      for (let i = 0; i < 3; i += 1) assert.ok(out[i] <= limit + 1e-9 && out[i] >= c[i] - 1e-9, `${c} -> ${out}`);
    }
    assert.deepEqual(portraitTonePixel([1, 1, 1], full, all), [1, 1, 1]);
  });
});

describe("portrait mask", () => {
  const masks = buildPortraitMask(detection([0.3, 0.7]), 0, SIZE, SIZE);

  it("is empty without a face, a segmentation or for a missing selected face", () => {
    const empty = (m: ReturnType<typeof buildPortraitMask>) => [m.cheek, m.forehead, m.mouth, m.skin].every((p) => p.data.every((v) => v === 0));
    assert.ok(empty(buildPortraitMask(null, 0, 64, 64)));
    assert.ok(empty(buildPortraitMask({ ...detection([0.3]), segmentation: null }, 0, 64, 64)));
    assert.ok(empty(buildPortraitMask(detection([0.3]), 3, 64, 64)));
  });

  it("puts cheek, forehead and mouth weights where they belong", () => {
    const cheeks = Math.min(at(masks.cheek, 0.248, 0.552), at(masks.cheek, 0.352, 0.552));
    assert.ok(cheeks > 0.5, `cheek ${cheeks}`);
    assert.ok(at(masks.forehead, 0.3, 0.29) > 0.5);
    assert.ok(at(masks.mouth, 0.3, 0.66) > 0.9);
    assert.ok(at(masks.cheek, 0.3, 0.1) < 0.02 && at(masks.forehead, 0.3, 0.6) < 0.1);
  });

  it("keeps protected parts and the background out of the skin gate", () => {
    for (const [x, y] of [[0.26, 0.42], [0.34, 0.42], [0.26, 0.37], [0.3, 0.66], [0.05, 0.05], [0.5, 0.5]]) {
      assert.ok(at(masks.skin, x, y) < 0.02, `protected ${x},${y} = ${at(masks.skin, x, y)}`);
    }
    assert.ok(at(masks.skin, 0.3, 0.55) > 0.95);
  });

  it("changes nothing on the other face: every weight is 0 there", () => {
    for (const plane of [masks.cheek, masks.forehead, masks.mouth, masks.skin]) {
      for (let y = 0; y < SIZE; y += 1) for (let x = Math.round(0.55 * SIZE); x < SIZE; x += 1) {
        assert.ok(Math.abs(plane.data[y * SIZE + x]) < 0.02, `leak at ${x},${y}`);
      }
    }
    const other = buildPortraitMask(detection([0.3, 0.7]), 1, SIZE, SIZE);
    assert.ok(at(other.skin, 0.7, 0.55) > 0.95 && at(other.skin, 0.3, 0.55) < 0.02);
    const px = portraitTonePixel([0.8, 0.7, 0.6], { cheek: at(masks.cheek, 0.7, 0.49), forehead: at(masks.forehead, 0.7, 0.28), mouth: at(masks.mouth, 0.7, 0.66), skin: at(masks.skin, 0.7, 0.55) },
      params({ cheekPlump: 100, foreheadPlump: 100, smile: 100, faceHighlight: 100 }));
    assert.deepEqual(px, [0.8, 0.7, 0.6]);
  });

  it("varies smoothly (low frequency) so only a gentle gain is laid over the skin", () => {
    const fine = buildPortraitMask(detection([0.3, 0.7]), 0, 512, 512);
    for (const plane of [fine.cheek, fine.forehead, fine.mouth]) {
      const size = plane.width;
      let worst = 0;
      for (let y = 0; y < size; y += 1) for (let x = 0; x + 1 < size; x += 1) worst = Math.max(worst, Math.abs(plane.data[y * size + x] - plane.data[y * size + x + 1]));
      assert.ok(worst < 0.12, `step ${worst}`);
    }
  });

  it("packs signed planes with exactly 128 for zero and the skin gate in alpha", () => {
    const data = packPortraitMasks(masks);
    assert.equal(data.length, SIZE * SIZE * 4);
    const corner = 0;
    assert.deepEqual([data[corner], data[corner + 1], data[corner + 2], data[corner + 3]], [128, 128, 0, 0]);
    const i = (Math.round(0.55 * SIZE) * SIZE + Math.round(0.3 * SIZE)) * 4;
    assert.ok(data[i + 3] > 240);
  });
});

describe("portrait grid and shader", () => {
  it("caps the long side of the mask grid and keeps the aspect", () => {
    assert.deepEqual(portraitGrid({ width: 4096, height: 2048 }), { width: 768, height: 384 });
    assert.deepEqual(portraitGrid({ width: 200, height: 100 }), { width: 200, height: 100 });
  });

  it("reads the mask with the source uv and the input with the warped uv when a skin result is given", () => {
    for (const name of ["uIn", "uMask", "uHasSkin", "uAmount", "uWarp", "uWarpEnabled"]) assert.ok(PORTRAIT_SOURCE.includes(name), name);
    assert.ok(PORTRAIT_SOURCE.includes("texture(uMask, su)") && PORTRAIT_SOURCE.includes("texture(uIn, vUv)") && PORTRAIT_SOURCE.includes("texture(uIn, su)"));
    assert.ok(PORTRAIT_SOURCE.includes("0.9800") && PORTRAIT_SOURCE.includes("0.1400") && PORTRAIT_SOURCE.includes("0.3500"));
  });
});
