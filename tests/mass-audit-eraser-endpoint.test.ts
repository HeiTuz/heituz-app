import { it } from "node:test";
import assert from "node:assert/strict";
import { erasePathsByStroke } from "../ui/src/lib/canvas/eraser.ts";
import type { DrawingPath } from "../ui/src/types/canvas.ts";

it("preserves endpoint cuts with unchanged point counts and leaves missed strokes intact", () => {
  for (const [point, expected, changed] of [
    [{ x: 0.1, y: 0.5 }, [0.2, 0.9], true],
    [{ x: 0.9, y: 0.5 }, [0.1, 0.8], true],
    [{ x: 0.5, y: 0.9 }, [0.1, 0.9], false],
  ] as const) {
    const path: DrawingPath = {
      id: "line", tool: "pen", color: "#ef4444", strokeWidth: 3,
      points: [{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }],
    };
    const original = structuredClone(path);

    const result = erasePathsByStroke({ paths: [path], points: [point], radius: 0.1 });

    assert.equal(result.changed, changed);
    assert.equal(result.paths.length, 1);
    assert.equal(result.paths[0].points.length, 2);
    result.paths[0].points.forEach((p, i) => {
      assert.ok(Math.abs(p.x - expected[i]) < 1e-6);
      assert.equal(p.y, 0.5);
    });
    assert.equal(result.paths[0] === path, !changed);
    assert.deepEqual(path, original);
  }
});
