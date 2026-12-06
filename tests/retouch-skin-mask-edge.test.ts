import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SEGMENT_CLASSES, type DetectionResult, type Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { BROW_LEFT, BROW_RIGHT, EYE_LEFT, EYE_RIGHT, FACE_OVAL, LIPS_INNER, LIPS_OUTER } from "../ui/src/lib/retouch/skinGeometry.ts";
import { buildSkinMasks } from "../ui/src/lib/retouch/skinMask.ts";
import { buildSkinTexturePack } from "../ui/src/lib/retouch/skinTexturePack.ts";

const CLASS = Object.fromEntries(SEGMENT_CLASSES.map((name, index) => [name, index])) as Record<(typeof SEGMENT_CLASSES)[number], number>;

/** Places a landmark ring from its top point clockwise, like MediaPipe's face oval (10 on top, 234 left, 454 right). */
function ringFromTop(points: Landmark[], indices: number[], cx: number, cy: number, rx: number, ry: number) {
  indices.forEach((index, k) => {
    const a = -Math.PI / 2 + (2 * Math.PI * k) / indices.length;
    points[index] = { x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry, z: 0 };
  });
}

/** An upright face 0.4 wide, 0.56 tall on a 1:1 picture, centred at (cx, 0.5). */
function face(cx = 0.5): Landmark[] {
  const points: Landmark[] = Array.from({ length: 478 }, () => ({ x: cx, y: 0.5, z: 0 }));
  ringFromTop(points, FACE_OVAL, cx, 0.5, 0.2, 0.28);
  ringFromTop(points, EYE_RIGHT, cx - 0.08, 0.42, 0.04, 0.018);
  ringFromTop(points, EYE_LEFT, cx + 0.08, 0.42, 0.04, 0.018);
  ringFromTop(points, BROW_RIGHT, cx - 0.08, 0.37, 0.05, 0.008);
  ringFromTop(points, BROW_LEFT, cx + 0.08, 0.37, 0.05, 0.008);
  ringFromTop(points, LIPS_OUTER, cx, 0.66, 0.07, 0.03);
  ringFromTop(points, LIPS_INNER, cx, 0.66, 0.05, 0.001);
  points[98] = { x: cx - 0.03, y: 0.56, z: 0 };
  points[327] = { x: cx + 0.03, y: 0.56, z: 0 };
  points[2] = { x: cx, y: 0.57, z: 0 };
  return points;
}

/**
 * Face skin runs from y 0.12 (above the outline's top at 0.22) to 0.80, hair covers y < 0.16 and the sides outside x 0.27..0.73
 * above the chin, body skin is a neck below the chin (0.78 and down, x 0.38..0.62) and everything else is background.
 */
function detection(withNeck = true): DetectionResult {
  const size = 256;
  const classes = SEGMENT_CLASSES.map(() => new Float32Array(size * size));
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const u = x / size;
    const v = y / size;
    let kind: number = CLASS.background;
    if (v >= 0.12 && v < 0.8 && Math.abs(u - 0.5) < 0.23 * Math.sqrt(Math.max(0, 1 - ((v - 0.46) / 0.34) ** 2))) kind = CLASS.faceSkin;
    if (v < 0.16 && Math.abs(u - 0.5) < 0.3) kind = CLASS.hair;
    if (Math.abs(u - 0.5) >= 0.27 && Math.abs(u - 0.5) < 0.34 && v < 0.78 && v > 0.2) kind = CLASS.hair;
    if (withNeck && v >= 0.8 && Math.abs(u - 0.5) < 0.12) kind = CLASS.bodySkin;
    classes[kind][y * size + x] = 1;
  }
  return {
    imageId: "edge", original: { width: 1024, height: 1024 }, input: { width: 1024, height: 1024 },
    kinds: ["face", "segmentation"], faces: [face()], poses: null, segmentation: { width: size, height: size, classes },
  };
}

/** The same picture with a half-hair, half-skin fringe at the hairline (y 0.13 to 0.21), as thin hair over a forehead looks to the segmentation. */
function fringe(): DetectionResult {
  const d = detection();
  const size = 256;
  const { classes } = d.segmentation as NonNullable<DetectionResult["segmentation"]>;
  for (let y = Math.round(0.13 * size); y < Math.round(0.21 * size); y += 1) for (let x = 0; x < size; x += 1) {
    const i = y * size + x;
    if (classes[CLASS.faceSkin][i] === 0 && classes[CLASS.hair][i] === 0) continue;
    classes[CLASS.faceSkin][i] = 0.5;
    classes[CLASS.hair][i] = 0.5;
    classes[CLASS.background][i] = 0;
  }
  return d;
}

/** Body skin (a hand or an arm) over the rectangle u0..u1 x v0..v1, replacing whatever the segmentation said there. */
function withBodySkin(d: DetectionResult, u0: number, u1: number, v0: number, v1: number): DetectionResult {
  const size = 256;
  const { classes } = d.segmentation as NonNullable<DetectionResult["segmentation"]>;
  for (let y = Math.floor(v0 * size); y < Math.ceil(v1 * size); y += 1) for (let x = Math.floor(u0 * size); x < Math.ceil(u1 * size); x += 1) {
    for (const plane of classes) plane[y * size + x] = 0;
    classes[CLASS.bodySkin][y * size + x] = 1;
  }
  return d;
}

/** Two faces cheek to cheek (ovals 0.3 and 0.68, overlapping by 0.02), face skin across both and no hair. */
function twoFaces(): DetectionResult {
  const d = detection(false);
  const size = 256;
  const { classes } = d.segmentation as NonNullable<DetectionResult["segmentation"]>;
  for (const plane of classes) plane.fill(0);
  for (let y = Math.floor(0.2 * size); y < Math.ceil(0.76 * size); y += 1) for (let x = Math.floor(0.1 * size); x < Math.ceil(0.88 * size); x += 1) classes[CLASS.faceSkin][y * size + x] = 1;
  return { ...d, faces: [face(0.3), face(0.68)] };
}

const at = (plane: { data: Float32Array; width: number }, x: number, y: number) => plane.data[Math.round(y * plane.width) * plane.width + Math.round(x * plane.width)];

describe("skin mask edge", () => {
  const masks = buildSkinMasks(detection(), 0, "face", 256, 256);

  it("runs up the forehead past the outline's top landmarks instead of cutting on a straight line there", () => {
    assert.ok(at(masks.skin, 0.5, 0.2) > 0.9, `just above the outline top = ${at(masks.skin, 0.5, 0.2)}`);
    assert.ok(at(masks.skin, 0.5, 0.17) > 0.5, `near the hairline = ${at(masks.skin, 0.5, 0.17)}`);
  });

  it("never reaches hair or background, however far the outline is lifted or feathered", () => {
    for (let y = 0; y < 256; y += 1) for (let x = 0; x < 256; x += 1) {
      const u = (x + 0.5) / 256;
      const v = (y + 0.5) / 256;
      const hair = v < 0.14 || (Math.abs(u - 0.5) >= 0.29 && Math.abs(u - 0.5) < 0.32 && v < 0.76 && v > 0.22);
      const background = v > 0.8 ? Math.abs(u - 0.5) > 0.2 : Math.abs(u - 0.5) > 0.36;
      if (hair || background) assert.ok(masks.skin.data[y * 256 + x] < 0.05, `hair/background ${u.toFixed(2)},${v.toFixed(2)} = ${masks.skin.data[y * 256 + x]}`);
    }
  });

  it("lets what the wider outline adds stop short of a hair fringe", () => {
    const fringed = buildSkinMasks(fringe(), 0, "face", 256, 256);
    assert.ok(at(fringed.skin, 0.5, 0.17) < 0.1, `fringe above the old outline = ${at(fringed.skin, 0.5, 0.17)}`);
    assert.ok(at(fringed.skin, 0.5, 0.5) > 0.95);
  });

  it("carries part of the change onto the neck, fading with distance, and never above the link strength", () => {
    const below = at(masks.skin, 0.5, 0.83);
    assert.ok(below > 0.25 && below <= 0.5 + 1e-6, `below the chin = ${below}`);
    assert.ok(at(masks.skin, 0.5, 0.99) < below, "fades farther down");
    assert.ok(at(masks.skin, 0.5, 0.5) > 0.95, "the face itself is untouched by the link");
    let most = 0;
    for (let y = 205; y < 256; y += 1) for (let x = 0; x < 256; x += 1) most = Math.max(most, masks.skin.data[y * 256 + x]);
    assert.ok(most <= 0.5 + 1e-6, "below the jaw the weight stays at the link strength or less, so tone averages and spot detection (0.6, 0.8) skip it");
  });

  it("leaves the neck out when asked (the texture pack) and where the segmentation has no body skin", () => {
    assert.ok(at(buildSkinMasks(detection(), 0, "face", 256, 256, { neck: false }).skin, 0.5, 0.83) < 0.02);
    assert.ok(at(buildSkinMasks(detection(false), 0, "face", 256, 256).skin, 0.5, 0.83) < 0.02);
    assert.ok(at(buildSkinMasks(detection(), 0, "all", 256, 256).skin, 0.5, 0.83) > 0.9, "scope all keeps taking all body skin whole");
  });

  it("is the same picture fraction at another grid size, because every length follows the face width", () => {
    const small = buildSkinMasks(detection(), 0, "face", 128, 128);
    for (const [x, y] of [[0.5, 0.17], [0.5, 0.2], [0.3, 0.5], [0.5, 0.78], [0.5, 0.83], [0.5, 0.9]]) {
      assert.ok(Math.abs(at(small.skin, x, y) - at(masks.skin, x, y)) < 0.15, `${x},${y}: ${at(small.skin, x, y)} vs ${at(masks.skin, x, y)}`);
    }
  });

  it("keeps a hand in front of the face and an arm beside the chin out of the neck link", () => {
    const hands: [string, number, number, number, number][] = [["cheek", 0.36, 0.42, 0.5, 0.7], ["beside the chin", 0.72, 0.86, 0.8, 0.96]];
    for (const [name, u0, u1, v0, v1] of hands) {
      const covered = withBodySkin(detection(), u0, u1, v0, v1);
      const linked = buildSkinMasks(covered, 0, "face", 256, 256).skin;
      const bare = buildSkinMasks(covered, 0, "face", 256, 256, { neck: false }).skin;
      for (let y = Math.floor(v0 * 256); y < Math.ceil(v1 * 256); y += 1) for (let x = Math.floor(u0 * 256); x < Math.ceil(u1 * 256); x += 1) {
        assert.ok(Math.abs(linked.data[y * 256 + x] - bare.data[y * 256 + x]) < 1e-6, `${name} ${x},${y} linked ${linked.data[y * 256 + x]}`);
      }
    }
  });

  it("still links a neck that sits in the column under the chin when a hand elsewhere is left out", () => {
    const covered = withBodySkin(detection(), 0.72, 0.86, 0.8, 0.96);
    assert.ok(at(buildSkinMasks(covered, 0, "face", 256, 256).skin, 0.5, 0.83) > 0.25);
  });
});

describe("skin mask outline option", () => {
  it("keeps the landmark oval with outline legacy, and the lifted one by default", () => {
    const legacy = buildSkinMasks(detection(), 0, "face", 256, 256, { outline: "legacy" });
    assert.ok(at(legacy.skin, 0.5, 0.2) < 0.15, `legacy above the oval top = ${at(legacy.skin, 0.5, 0.2)}`);
    assert.ok(at(legacy.skin, 0.5, 0.5) > 0.95);
    assert.ok(at(buildSkinMasks(detection(), 0, "face", 256, 256).skin, 0.5, 0.2) > 0.9);
  });

  it("does not let the wider outline of one face reach into its neighbour", () => {
    const d = twoFaces();
    const wide = buildSkinMasks(d, 0, "face", 256, 256);
    const legacy = buildSkinMasks(d, 0, "face", 256, 256, { outline: "legacy" });
    for (const [x, y] of [[0.53, 0.5], [0.55, 0.45], [0.56, 0.55]]) {
      assert.ok(at(wide.skin, x, y) <= at(legacy.skin, x, y) + 1e-6, `${x},${y}: wide ${at(wide.skin, x, y)} legacy ${at(legacy.skin, x, y)}`);
    }
    assert.ok(at(wide.skin, 0.3, 0.5) > 0.95, "the selected face itself is whole");
  });
});

describe("skin texture pack at the edge of its region", () => {
  it("has no weight where the region ends, because the lifted outline would be cut there by the composite", () => {
    const pack = buildSkinTexturePack(detection(), 0, "face");
    assert.ok(pack);
    const { width, height } = pack;
    const [face0] = pack.faces;
    const top = Math.floor(face0.region.top * height);
    const bottom = Math.ceil((face0.region.top + face0.region.height) * height) - 1;
    const left = Math.floor(face0.region.left * width);
    const right = Math.ceil((face0.region.left + face0.region.width) * width) - 1;
    const worst = (cells: [number, number][]) => Math.max(...cells.map(([x, y]) => face0.mask[(y * width + x) * 4]));
    const row = (y: number) => Array.from({ length: width }, (_, x) => [x, y] as [number, number]);
    const column = (x: number) => Array.from({ length: height }, (_, y) => [x, y] as [number, number]);
    for (const [name, cells] of [["top", row(top)], ["bottom", row(bottom)], ["left", column(left)], ["right", column(right)]] as const) {
      assert.ok(worst([...cells]) <= 12, `${name} edge weight ${worst([...cells])}/255`);
    }
    const middle = face0.mask[(Math.round(0.5 * height) * width + Math.round(0.5 * width)) * 4];
    assert.ok(middle > 240, "the face itself is covered");
  });
});
