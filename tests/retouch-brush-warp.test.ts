import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import { applyBrushStrokes, type BrushStroke } from "../ui/src/lib/retouch/brushWarp.ts";
import { DEFAULT_FACE } from "../ui/src/lib/retouch/faceWarp.ts";
import { composeWarp } from "../ui/src/lib/retouch/warpMap.ts";

function identityMap(width = 64, height = 64) {
  const data = new Float32Array(width * height * 2);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const i = (y * width + x) * 2;
    data[i] = (x + 0.5) / width;
    data[i + 1] = (y + 0.5) / height;
  }
  return { data, width, height, heightScale: 1 };
}

function sourceX(map: ReturnType<typeof identityMap>, x: number, y = 0.5): number {
  return map.data[(Math.floor(y * map.height) * map.width + Math.floor(x * map.width)) * 2];
}

function stroke(mode: BrushStroke["mode"], points: BrushStroke["points"]): BrushStroke {
  return { mode, points, radius: 0.2, strength: 1, aspect: 1 };
}

it("moves the source backwards along a push stroke without touching remote pixels", () => {
  const map = identityMap();
  const untouched = sourceX(map, 0.5);
  const remote = sourceX(map, 0.05);
  applyBrushStrokes(map, [stroke("push", [{ x: 0.42, y: 0.5 }, { x: 0.58, y: 0.5 }])]);
  assert.ok(sourceX(map, 0.5) < untouched - 0.01);
  assert.equal(sourceX(map, 0.05), remote);
});

it("bulges and pinches in opposite directions with a zero-displacement rim", () => {
  const bulge = identityMap();
  const pinch = identityMap();
  const unedited = sourceX(bulge, 0.58);
  applyBrushStrokes(bulge, [stroke("bloat", [{ x: 0.5, y: 0.5 }])]);
  applyBrushStrokes(pinch, [stroke("pinch", [{ x: 0.5, y: 0.5 }])]);
  assert.ok(sourceX(bulge, 0.58) < unedited);
  assert.ok(sourceX(pinch, 0.58) > unedited);
  assert.equal(sourceX(bulge, 0.05), sourceX(pinch, 0.05));
});

it("restores manual edits toward the automatic mapping instead of undoing the body warp", () => {
  const pushed = stroke("push", [{ x: 0.42, y: 0.5 }, { x: 0.58, y: 0.5 }]);
  const restore = stroke("restore", [{ x: 0.5, y: 0.5 }]);
  const body = { ...DEFAULT_BODY, torso: 0.2 };
  const automatic = composeWarp(body, DEFAULT_FACE, null);
  const edited = composeWarp(body, DEFAULT_FACE, null, [pushed]);
  const repaired = composeWarp(body, DEFAULT_FACE, null, [pushed, restore]);
  assert.ok(automatic && edited && repaired);
  const px = Math.floor(0.5 * automatic.width);
  const py = Math.floor(0.5 * automatic.height);
  const offset = (py * automatic.width + px) * 2;
  assert.ok(Math.abs(repaired.data[offset] - automatic.data[offset])
    < Math.abs(edited.data[offset] - automatic.data[offset]) * 0.1);
  assert.equal(repaired.heightScale, automatic.heightScale);
});
