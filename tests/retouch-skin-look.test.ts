import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LUMA } from "../ui/src/lib/retouch/colorMath.ts";
import { SEGMENT_CLASSES, type DetectionResult, type Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { BROW_LEFT, BROW_RIGHT, EYE_LEFT, EYE_RIGHT, FACE_OVAL, LIPS_INNER, LIPS_OUTER } from "../ui/src/lib/retouch/skinGeometry.ts";
import { buildSkinMasks } from "../ui/src/lib/retouch/skinMask.ts";
import {
  LINE_DIRECTIONS, LINE_SIGMA, WRINKLE_MAX, brightenIris, brightenWhites, cleanseWhites, compressShine, flattenBags, lineSignal,
  radiance, reduceLines, rosy, whitenTeeth, type Rgb,
} from "../ui/src/lib/retouch/skinMath.ts";
import { buildSkinBase, composeSkinPack } from "../ui/src/lib/retouch/skinPack.ts";
import { DEFAULT_SKIN, SKIN_SUPPORTED_KEYS, normalizeSkin } from "../ui/src/lib/retouch/skinRecipe.ts";
import { autoFixSpots, classifySpot, detectBlemishes, rasterFix } from "../ui/src/lib/retouch/skinSpots.ts";
import { newPlane } from "../ui/src/lib/retouch/skinGeometry.ts";

const luma = (c: Rgb) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];

type Arc = (k: number, n: number) => number;
const FROM_TOP: Arc = (k, n) => -Math.PI / 2 + (2 * Math.PI * k) / n;
const LEFT_VIA_BOTTOM: Arc = (k, n) => Math.PI - (2 * Math.PI * k) / n;
const RIGHT_VIA_TOP: Arc = (k, n) => (2 * Math.PI * k) / n;

/** Places a landmark ring the way MediaPipe orders it: each ring starts at its own anatomical point (arc) and runs around. */
function ringPoints(points: Landmark[], indices: number[], cx: number, cy: number, rx: number, ry: number, arc: Arc, up = false) {
  indices.forEach((index, k) => {
    const a = arc(k, indices.length);
    points[index] = { x: cx + Math.cos(a) * rx, y: cy + (up ? -1 : 1) * Math.sin(a) * ry, z: 0 };
  });
}

function face(): Landmark[] {
  const p: Landmark[] = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  ringPoints(p, FACE_OVAL, 0.5, 0.5, 0.2, 0.28, FROM_TOP);
  ringPoints(p, EYE_RIGHT, 0.42, 0.42, 0.04, 0.018, LEFT_VIA_BOTTOM);
  ringPoints(p, EYE_LEFT, 0.58, 0.42, 0.04, 0.018, LEFT_VIA_BOTTOM);
  ringPoints(p, BROW_RIGHT, 0.42, 0.37, 0.05, 0.008, LEFT_VIA_BOTTOM, true);
  ringPoints(p, BROW_LEFT, 0.58, 0.37, 0.05, 0.008, RIGHT_VIA_TOP, true);
  ringPoints(p, LIPS_OUTER, 0.5, 0.66, 0.07, 0.03, LEFT_VIA_BOTTOM);
  ringPoints(p, LIPS_INNER, 0.5, 0.66, 0.05, 0.002, LEFT_VIA_BOTTOM);
  ringPoints(p, [469, 470, 471, 472], 0.42, 0.42, 0.012, 0.012, FROM_TOP);
  ringPoints(p, [474, 475, 476, 477], 0.58, 0.42, 0.012, 0.012, FROM_TOP);
  p[468] = { x: 0.42, y: 0.42, z: 0 };
  p[473] = { x: 0.58, y: 0.42, z: 0 };
  p[98] = { x: 0.47, y: 0.56, z: 0 };
  p[327] = { x: 0.53, y: 0.56, z: 0 };
  p[2] = { x: 0.5, y: 0.57, z: 0 };
  p[13] = { x: 0.5, y: 0.659, z: 0 };
  p[14] = { x: 0.5, y: 0.661, z: 0 };
  return p;
}

function detection(body = false): DetectionResult {
  const size = 256;
  const classes = SEGMENT_CLASSES.map(() => new Float32Array(size * size));
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const inside = ((x / size - 0.5) / 0.22) ** 2 + ((y / size - 0.5) / 0.3) ** 2 < 1;
    const hand = body && x / size > 0.45 && x / size < 0.62 && y / size > 0.6 && y / size < 0.72;
    classes[hand ? 2 : inside ? 3 : 0][y * size + x] = 1;
  }
  return {
    imageId: "look", original: { width: 512, height: 512 }, input: { width: 512, height: 512 },
    kinds: ["face", "segmentation"], faces: [face()], poses: null, segmentation: { width: size, height: size, classes },
  };
}

const at = (plane: { data: Float32Array; width: number }, x: number, y: number) => plane.data[Math.round(y * plane.width) * plane.width + Math.round(x * plane.width)];

describe("skin look recipe", () => {
  it("lists every look key as supported and defaults each to 0", () => {
    for (const key of ["eyeBrightness", "irisBrightness", "whitesBrightness", "whitesCleanse", "eyeBags", "eyeWrinkle", "foreheadWrinkle", "glabellaWrinkle",
      "smileLine", "marionette", "freckle", "acne", "mole", "shine", "lipWrinkle", "teethBrightness", "teethDesaturate", "radiance", "rosy"]) {
      assert.ok(SKIN_SUPPORTED_KEYS.includes(key as never), key);
      assert.equal(DEFAULT_SKIN[key as keyof typeof DEFAULT_SKIN], 0);
    }
  });

  it("clamps rosy to -100..100 and the others to 0..100", () => {
    const skin = normalizeSkin({ rosy: -500, shine: -5, radiance: 900 });
    assert.equal(skin.rosy, -100);
    assert.equal(skin.shine, 0);
    assert.equal(skin.radiance, 100);
    assert.equal(normalizeSkin({ rosy: 55 }).rosy, 55);
  });

  it("splits the R6 eyes, blemish and teeth values into the new keys, and lets a present new key win", () => {
    const old = normalizeSkin({ eyes: 40, blemish: 30, teeth: 20, smooth: 10 });
    assert.equal(old.eyeBrightness, 40);
    assert.equal(old.acne, 30);
    assert.equal(old.freckle, 30);
    assert.equal(old.mole, 0);
    assert.equal(old.teethBrightness, 20);
    assert.equal(old.teethDesaturate, 20);
    assert.equal(old.smooth, 10);
    const mixed = normalizeSkin({ blemish: 30, acne: 5 });
    assert.equal(mixed.acne, 5);
    assert.equal(mixed.freckle, 30);
  });

  it("renders an R6 recipe as before: the old teeth formula, and the same blemish fills", () => {
    const c: Rgb = [0.85, 0.78, 0.6];
    const y = luma(c);
    const toothy = 1;
    const oldTeeth = c.map((v) => Math.min(1, (y + (v - y) * (1 - 0.6 * 0.7 * toothy)) * (1 + 0.14 * 0.7 * toothy)));
    const now = whitenTeeth(c, 0.7, 0.7, 1);
    now.forEach((v, i) => assert.ok(Math.abs(v - oldTeeth[i]) < 1e-9));
    const size = 256;
    const image = { width: size, height: size, data: new Uint8Array(size * size * 4) };
    for (let i = 0; i < size * size; i += 1) image.data.set([205, 160, 140, 255], i * 4);
    for (let y2 = 98; y2 <= 102; y2 += 1) for (let x = 98; x <= 102; x += 1) image.data.set([150, 90, 90, 255], (y2 * size + x) * 4);
    const skinPlane = newPlane(size, size);
    skinPlane.data.fill(1);
    const found = detectBlemishes(image, skinPlane, 180);
    assert.ok(found.length > 0 && found.every((s) => s.kind !== "mole"));
    const old = rasterFix(image, autoFixSpots(found, 60));
    const base = { ...buildSkinBase(detection(), image, 0, "face"), candidates: found };
    const legacy = composeSkinPack(base, normalizeSkin({ blemish: 60 }));
    assert.deepEqual([...legacy.fix], [...old]);
  });
});

describe("skin look regions", () => {
  const masks = buildSkinMasks(detection(), 0, "face", 256, 256);

  it("puts each region where its landmarks are and nowhere else", () => {
    assert.ok(at(masks.forehead, 0.5, 0.33) > 0.5, "forehead");
    assert.equal(at(masks.forehead, 0.5, 0.5), 0);
    assert.ok(at(masks.glabella, 0.5, 0.35) > 0.3, "glabella");
    assert.ok(at(masks.crow, 0.3, 0.43) > 0.1 || at(masks.crow, 0.31, 0.43) > 0.1 || at(masks.crow, 0.29, 0.43) > 0.1, "crow's feet beside the eye");
    assert.ok(at(masks.lips, 0.5, 0.675) > 0.5 || at(masks.lips, 0.5, 0.64) > 0.5, "lips");
    assert.equal(at(masks.lips, 0.5, 0.45), 0);
    assert.ok(at(masks.smile, 0.44, 0.61) > 0 || at(masks.smile, 0.45, 0.6) > 0 || at(masks.smile, 0.42, 0.62) > 0, "smile line");
    assert.ok(masks.marionette.data.some((v) => v > 0.5), "marionette");
    assert.equal(at(masks.marionette, 0.5, 0.3), 0);
  });

  it("keeps the iris inside the eye and the whites out of the iris", () => {
    assert.ok(at(masks.iris, 0.42, 0.42) > 0.5);
    assert.ok(at(masks.whites, 0.42, 0.42) < 0.25, "almost no whites on the iris centre");
    assert.ok(at(masks.whites, 0.385, 0.42) > 0.5, "whites beside the iris");
    assert.equal(at(masks.iris, 0.385, 0.42) < 0.1, true);
    assert.equal(at(masks.iris, 0.42, 0.5), 0);
  });

  it("never reaches into hair, background or a covering hand", () => {
    for (const plane of [masks.forehead, masks.glabella, masks.crow, masks.smile, masks.marionette]) {
      for (const [x, y] of [[0.05, 0.05], [0.95, 0.5], [0.5, 0.97], [0.42, 0.42], [0.5, 0.66]]) assert.ok(at(plane, x, y) < 0.02, `${x},${y}`);
    }
    const hand = buildSkinMasks(detection(true), 0, "face", 256, 256);
    assert.ok(at(hand.lips, 0.5, 0.66) < 0.02, "no lips mask over the hand");
  });

  it("gives empty regions when no face is found", () => {
    const none = buildSkinMasks({ ...detection(), faces: [] }, 0, "face", 64, 64);
    for (const plane of [none.forehead, none.glabella, none.crow, none.smile, none.marionette, none.lips, none.iris, none.whites]) assert.ok(plane.data.every((v) => v === 0));
  });

  for (const kind of ["hair", "bodySkin", "clothes", "others"] as const) {
    it(`keeps eye and mouth retouching off a covering ${kind} region`, () => {
      const detected = detection();
      assert.ok(detected.faces && detected.segmentation);
      const landmarks = detected.faces[0];
      ringPoints(landmarks, LIPS_INNER, 0.5, 0.66, 0.05, 0.014, LEFT_VIA_BOTTOM);
      landmarks[13] = { x: 0.5, y: 0.646, z: 0 };
      landmarks[14] = { x: 0.5, y: 0.674, z: 0 };
      const clear = buildSkinMasks(detected, 0, "face", 256, 256);
      for (const key of ["eye", "iris", "whites", "lips", "teeth"] as const) {
        assert.ok(clear[key].data.some(value => value > 0.2), `visible ${key}`);
      }
      const { width, height, classes } = detected.segmentation;
      for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
        if (x / width > 0.3 && x / width < 0.7 && y / height > 0.35 && y / height < 0.73) {
          classes.forEach((plane, index) => { plane[y * width + x] = index === SEGMENT_CLASSES.indexOf(kind) ? 1 : 0; });
        }
      }
      const covered = buildSkinMasks(detected, 0, "face", 256, 256);
      for (const key of ["eye", "iris", "whites", "lips", "teeth"] as const) {
        assert.ok(covered[key].data.every(value => value < 0.02), `${key} must exclude the occluder`);
      }
      assert.equal(at(covered.forehead, 0.5, 0.3), at(clear.forehead, 0.5, 0.3), "uncovered region stays unchanged");
    });
  }
});

describe("skin look pixels", () => {
  const skin: Rgb = [0.8, 0.6, 0.5];

  it("returns the pixel unchanged at amount 0 or weight 0", () => {
    const area = 0.6;
    for (const out of [
      compressShine(skin, area, 0, 1), compressShine(skin, area, 1, 0), radiance(skin, 0, 1), rosy(skin, 0, 1), rosy(skin, 1, 0),
      flattenBags(skin, 0.6, area, 0, 1), brightenIris(skin, 0, 1), brightenWhites(skin, 0, 1), cleanseWhites(skin, 0, 1), reduceLines(skin, 0.05, 0),
    ]) assert.deepEqual(out, skin);
  });

  it("radiance lifts luma and keeps the colour ratios", () => {
    const out = radiance(skin, 1, 1);
    assert.ok(luma(out) > luma(skin));
    assert.ok(Math.abs(out[0] / out[1] - skin[0] / skin[1]) < 1e-9);
  });

  it("rosy moves red against green by the sign and keeps the brightness", () => {
    const up = rosy(skin, 1, 1);
    const down = rosy(skin, -1, 1);
    assert.ok(up[0] - up[1] > skin[0] - skin[1]);
    assert.ok(down[0] - down[1] < skin[0] - skin[1]);
    assert.ok(Math.abs(luma(up) - luma(skin)) < 1e-9 && Math.abs(luma(down) - luma(skin)) < 1e-9);
  });

  it("shine pulls a bright whitish spot toward its surroundings and only dims dull or coloured pixels slightly", () => {
    const spot: Rgb = [0.97, 0.94, 0.92];
    const out = compressShine(spot, 0.7, 1, 1);
    assert.ok(luma(out) < luma(spot) - 0.1);
    for (const pixel of [[0.5, 0.4, 0.35], [0.95, 0.4, 0.3]] as Rgb[]) {
      const dimmed = compressShine(pixel, 0.5, 1, 1);
      dimmed.forEach((v, i) => assert.ok(v < pixel[i] && v > pixel[i] * 0.99, `${pixel} -> ${dimmed}`));
    }
  });

  it("eye bags move a dark band up toward the skin around it, and keep fine detail", () => {
    const dark: Rgb = [0.5, 0.4, 0.36];
    const out = flattenBags(dark, luma(dark), 0.62, 1, 1);
    assert.ok(luma(out) > luma(dark));
    const a = flattenBags([0.5, 0.4, 0.36], 0.4, 0.55, 1, 1);
    const b = flattenBags([0.52, 0.42, 0.38], 0.4, 0.55, 1, 1);
    assert.ok(Math.abs((b[0] - a[0]) - 0.02) < 0.02 * 0.4, "a 0.02 detail step stays about 0.02 wide");
  });

  it("iris gets brighter, whites brighter, and cleansing removes red without changing brightness", () => {
    const iris: Rgb = [0.25, 0.18, 0.12];
    assert.ok(luma(brightenIris(iris, 1, 1)) > luma(iris) + 0.05);
    const white: Rgb = [0.8, 0.74, 0.72];
    assert.ok(luma(brightenWhites(white, 1, 1)) > luma(white));
    const vein: Rgb = [0.85, 0.7, 0.68];
    const clean = cleanseWhites(vein, 1, 1);
    assert.ok(clean[0] - clean[1] < (vein[0] - vein[1]) * 0.2);
    assert.ok(Math.abs(luma(clean) - luma(vein)) < 1e-9);
  });

  it("teeth brightness and desaturation work on their own", () => {
    const tooth: Rgb = [0.9, 0.84, 0.66];
    const bright = whitenTeeth(tooth, 1, 0, 1);
    const grey = whitenTeeth(tooth, 0, 1, 1);
    assert.ok(luma(bright) > luma(tooth));
    assert.ok(Math.abs(bright[0] - bright[2]) / Math.abs(tooth[0] - tooth[2]) > 0.99, "brightening alone keeps the colour spread");
    assert.ok(Math.abs(grey[0] - grey[2]) < Math.abs(tooth[0] - tooth[2]) * 0.5);
  });
});

function gaussianAlong(detail: Float32Array, w: number, h: number, dir: readonly [number, number], sigma: number): Float32Array {
  const out = new Float32Array(detail.length);
  const taps = Math.ceil(sigma * 2.4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    let acc = 0;
    let total = 0;
    for (let t = -taps; t <= taps; t += 1) {
      const px = Math.round(x + dir[0] * t);
      const py = Math.round(y + dir[1] * t);
      if (px < 0 || py < 0 || px >= w || py >= h) continue;
      const wt = Math.exp(-0.5 * (t * t) / (sigma * sigma));
      acc += wt * detail[py * w + px];
      total += wt;
    }
    out[y * w + x] = acc / total;
  }
  return out;
}

function box(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    let s = 0;
    let n = 0;
    for (let dy = -r; dy <= r; dy += 1) for (let dx = -r; dx <= r; dx += 1) {
      const px = Math.min(w - 1, Math.max(0, x + dx));
      const py = Math.min(h - 1, Math.max(0, y + dy));
      s += src[py * w + px];
      n += 1;
    }
    out[y * w + x] = s / n;
  }
  return out;
}

describe("skin look wrinkles", () => {
  const w = 160;
  const h = 160;
  const faceWidth = 160;
  let seed = 7;
  const noise = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 - 0.5; };
  const image = new Float32Array(w * h);
  for (let i = 0; i < image.length; i += 1) image[i] = 0.55 + noise() * 0.02;
  for (const y of [60, 80, 100]) for (let x = 20; x < 140; x += 1) { image[y * w + x] -= 0.05; image[(y + 1) * w + x] -= 0.05; }

  const fine = box(image, w, h, Math.round(faceWidth * 0.035));
  const detail = image.map((v, i) => v - fine[i]);
  const sigma = faceWidth * LINE_SIGMA;
  const responses = LINE_DIRECTIONS.map((dir) => gaussianAlong(detail, w, h, dir, sigma));
  const reduced = image.map((v, i) => reduceLines([v, v, v], lineSignal(responses.map((r) => r[i])), 1)[0]);

  const energy = (src: Float32Array, rows: number[]) => {
    const blur = box(src, w, h, 2);
    let e = 0;
    for (const y of rows) for (let x = 30; x < 130; x += 1) e += (src[y * w + x] - blur[y * w + x]) ** 2;
    return e;
  };

  it("takes most of a horizontal wrinkle line out but not the whole texture", () => {
    const lineDepth = (src: Float32Array) => {
      let line = 0;
      let skin = 0;
      for (let x = 30; x < 130; x += 1) { line += src[80 * w + x] + src[81 * w + x]; skin += src[70 * w + x] + src[71 * w + x]; }
      return (skin - line) / 200;
    };
    const before = lineDepth(image);
    const after = lineDepth(reduced);
    assert.ok(before > 0.04, `line depth before ${before}`);
    assert.ok(after < before * 0.5, `line depth after ${after}`);
    assert.ok(after > before * (1 - WRINKLE_MAX) * 0.5 - 0.01, "the line is not erased to a flat gap");
  });

  it("keeps at least 30 percent of the fine detail around the line", () => {
    const rows = [58, 59, 60, 61, 62, 63];
    const kept = Math.sqrt(energy(reduced, rows) / energy(image, rows));
    assert.ok(kept >= 0.3, `kept ${kept}`);
  });

  it("does not touch pure pore noise", () => {
    const quiet = [10, 11, 12, 140, 141];
    const before = energy(image, quiet);
    const after = energy(reduced, quiet);
    assert.ok(after / before > 0.9, `noise kept ${after / before}`);
  });
});

describe("skin look spots", () => {
  const size = 256;
  const image = { width: size, height: size, data: new Uint8Array(size * size * 4) };
  for (let i = 0; i < size * size; i += 1) image.data.set([205, 160, 140, 255], i * 4);
  const dot = (cx: number, cy: number, r: number, rgb: [number, number, number]) => {
    for (let y = cy - r; y <= cy + r; y += 1) for (let x = cx - r; x <= cx + r; x += 1) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) image.data.set([...rgb, 255], (y * size + x) * 4);
    }
  };
  dot(60, 60, 2, [175, 125, 105]);
  dot(130, 60, 3, [200, 110, 105]);
  dot(200, 130, 7, [110, 65, 55]);

  it("sorts a small brown dot as a freckle, a red one as acne and a big dark one as a mole", () => {
    const spec = (x: number, y: number, r: number) => ({ x, y, r, score: 0.1, kind: "freckle" as const });
    assert.equal(classifySpot(image, spec(60, 60, 1.2), 180), "freckle");
    assert.equal(classifySpot(image, spec(130, 60, 3), 180), "acne");
    assert.equal(classifySpot(image, spec(200, 130, 7), 180), "mole");
  });

  it("fills each kind from its own slider", () => {
    const skinPlane = newPlane(size, size);
    skinPlane.data.fill(1);
    const base = { ...buildSkinBase(detection(), image, 0, "face"), candidates: [
      { x: 60, y: 60, r: 2, score: 0.2, kind: "freckle" as const },
      { x: 130, y: 60, r: 3, score: 0.2, kind: "acne" as const },
      { x: 200, y: 130, r: 7, score: 0.2, kind: "mole" as const },
    ] };
    const filled = (key: "freckle" | "acne" | "mole", x: number, y: number) => composeSkinPack(base, { ...DEFAULT_SKIN, [key]: 100 }).fix[(y * size + x) * 4 + 3] > 200;
    assert.equal(filled("freckle", 60, 60), true);
    assert.equal(filled("freckle", 130, 60), false);
    assert.equal(filled("acne", 130, 60), true);
    assert.equal(filled("acne", 200, 130), false);
    assert.equal(filled("mole", 200, 130), true);
    assert.equal(filled("mole", 60, 60), false);
  });
});
