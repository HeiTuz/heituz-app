import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyGradePixel } from "../ui/src/lib/retouch/grade3d.ts";
import { makeDefaultGrade } from "../ui/src/lib/retouch/gradeRecipe.ts";
import { bakeStages, directSelective, postKey, postStages, preKey, preStages, selectiveUniform } from "../ui/src/lib/retouch/gradeGpuPipeline.ts";
import { SELECTIVE_GLSL } from "../ui/src/lib/retouch/selectiveShaders.ts";
import { FRAGMENT_SOURCE } from "../ui/src/lib/retouch/shaders.ts";

describe("selective v2 direct shader pipeline", () => {
  it("direct only for version 2 with an active channel", () => {
    const g = makeDefaultGrade();
    assert.equal(directSelective(g), false);
    g.selective.channels.white.k = 10;
    assert.equal(directSelective(g), true);
    g.selective.version = 1;
    assert.equal(directSelective(g), false);
  });

  it("selective sliders do not change the lattice keys", () => {
    const g = makeDefaultGrade();
    g.hsl.red.hue = 20; g.calibration.red.sat = 10;
    const before = [preKey(g), postKey(g)];
    g.selective.channels.red.c = 40; g.selective.mode = "absolute";
    assert.deepEqual([preKey(g), postKey(g)], before);
    g.hsl.red.hue = 30;
    assert.notEqual(preKey(g), before[0]);
  });

  it("neutral pre and post stages are skipped", () => {
    const g = makeDefaultGrade();
    g.selective.channels.red.c = 40;
    assert.equal(preStages(g).length, 0);
    assert.equal(postStages(g).length, 0);
    g.hsl.red.hue = 20; g.toning.bleach.amount = 30;
    assert.ok(preStages(g).length > 0 && postStages(g).length > 0);
  });

  it("pre, selective, post in this order equals the single CPU grade", () => {
    const g = makeDefaultGrade();
    g.hsl.red.hue = 30; g.grading.shadows = { hue: 220, sat: 30, luma: 10 };
    g.selective.channels.red = { c: 30, m: -20, y: 10, k: 15 };
    g.calibration.blue.sat = -30; g.toning.bleach.amount = 30;
    const px = [0.8, 0.45, 0.3] as [number, number, number];
    const lat = (stages: ReturnType<typeof preStages>, c: number[]) => { const o = [...c] as [number, number, number]; for (const s of stages) s(o); return o; };
    const viaStages = lat(postStages(g), (() => { const m = lat(preStages(g), px); const one = makeDefaultGrade(); one.selective = g.selective; return applyGradePixel(m, one); })());
    const exact = applyGradePixel(px, g);
    viaStages.forEach((v, i) => assert.ok(Math.abs(v - exact[i]) < 1e-9));
    assert.equal(bakeStages([], 2).length, 2 * 2 * 2 * 4);
  });

  it("uniform carries CMYK fractions in channel order", () => {
    const g = makeDefaultGrade();
    g.selective.channels.red = { c: 50, m: -20, y: 10, k: 100 };
    const u = selectiveUniform(g);
    assert.equal(u.length, 36);
    assert.deepEqual(Array.from(u.slice(0, 4)), [0.5, -0.2, 0.1, 1].map(Math.fround));
  });

  it("shader declares nine channels and reads the lattice size", () => {
    assert.match(SELECTIVE_GLSL, /uSelCmyk\[9\]/);
    assert.match(FRAGMENT_SOURCE, /textureSize\(t, 0\)\.x - 1/);
    assert.doesNotMatch(FRAGMENT_SOURCE, /\* 63\.0/);
  });
});
