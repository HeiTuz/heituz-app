import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it, mock } from "node:test";
import { DEFAULT_BODY } from "../ui/src/lib/retouch/bodyWarp.ts";
import type { FaceAdjustment } from "../ui/src/lib/retouch/faceKeys.ts";
import { faceWith } from "./_retouchFaceRealFixture.ts";
import { twoFaceDetection } from "./_retouchTwoFaceFixture.ts";

/** One counted composeWarp for the file: the module is imported once, so the count is cleared between tests. */
const drawn: number[] = [];
let composeWarp: typeof import("../ui/src/lib/retouch/warpMap.ts").composeWarp;
let restore = () => {};

const at = (face: FaceAdjustment, selected: number): FaceAdjustment => ({ ...face, selected });
const detection = twoFaceDetection();

describe("composeWarp draws only faces that change the shape", () => {
  before(async () => {
    const real = await import("../ui/src/lib/retouch/faceWarp.ts");
    const handle = mock.module(new URL("../ui/src/lib/retouch/faceWarp.ts", import.meta.url).href, {
      namedExports: { ...real, applyFaceWarp: (...args: Parameters<typeof real.applyFaceWarp>) => { drawn.push(args[3].selected); return real.applyFaceWarp(...args); } },
    });
    restore = () => handle.restore();
    ({ composeWarp } = await import("../ui/src/lib/retouch/warpMap.ts"));
  });
  beforeEach(() => { drawn.length = 0; });
  after(() => restore());

  it("skips a face that has only a tone value, and still draws the other", () => {
    const map = composeWarp(DEFAULT_BODY, at(faceWith({ faceHighlight: 50 }), 0), detection, [], { 1: at(faceWith({ faceWidth: 80 }), 1) });
    assert.ok(map);
    assert.deepEqual(drawn, [1]);
  });

  it("makes no map and draws nothing when every face has only tone values", () => {
    const map = composeWarp(DEFAULT_BODY, at(faceWith({ faceHighlight: 50 }), 0), detection, [], { 1: at(faceWith({ faceHighlight: 20 }), 1) });
    assert.equal(map, null);
    assert.deepEqual(drawn, []);
  });

  it("draws each face with a shape value once, lowest index first", () => {
    composeWarp(DEFAULT_BODY, at(faceWith({ jaw: 30 }), 1), detection, [], { 0: at(faceWith({ faceWidth: 80 }), 0), 2: at(faceWith({}), 2) });
    assert.deepEqual(drawn, [0, 1]);
  });
});
