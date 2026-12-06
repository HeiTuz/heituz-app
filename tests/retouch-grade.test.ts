import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_GRADE, GRADE_SIZE, applyGradePixel, bakeGradeTexture, isGradeNeutral, normalizeGrade } from "../ui/src/lib/retouch/grade3d.ts";
import { makeDefaultGrade } from "../ui/src/lib/retouch/gradeRecipe.ts";
import { bandWeight } from "../ui/src/lib/retouch/gradeHsl.ts";
import { rgbToHue } from "../ui/src/lib/retouch/gradeColor.ts";

type V = [number, number, number];
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, "expected " + b + ", got " + a);
const closeV = (a: ArrayLike<number>, b: V, eps = 1e-6) => b.forEach((x, i) => close(a[i], x, eps));
const lum = (c: V) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

describe("grade recipe", () => {
  it("default is neutral and normalizes old or broken JSON", () => {
    assert.equal(isGradeNeutral(DEFAULT_GRADE), true);
    assert.deepEqual(normalizeGrade(undefined), DEFAULT_GRADE);
    assert.deepEqual(normalizeGrade("x"), DEFAULT_GRADE);
    assert.deepEqual(normalizeGrade({ hsl: { red: { hue: NaN, sat: 500 } }, bogus: 1 }).hsl.red, { hue: 0, sat: 100, lum: 0 });
    const g = normalizeGrade({ selective: { mode: "absolute", channels: { red: { c: 50 } } }, toning: { mono: { amount: 40 } } });
    assert.equal(g.selective.mode, "absolute");
    assert.equal(g.selective.channels.red.c, 50);
    assert.equal(g.selective.channels.red.m, 0);
    assert.equal(g.toning.mono.sat, 50);
    assert.equal(g.grading.blending, 50);
    assert.equal(isGradeNeutral(g), false);
  });

  it("normalizeGrade returns fresh objects", () => {
    const a = normalizeGrade(null);
    a.hsl.red.hue = 10;
    assert.equal(DEFAULT_GRADE.hsl.red.hue, 0);
  });
});

describe("grade stages", () => {
  it("HSL band weight is a cosine with 30 degree half width", () => {
    close(bandWeight(0, "red"), 1);
    close(bandWeight(15, "red"), 0.5);
    close(bandWeight(30, "red"), 0);
    close(bandWeight(345, "red"), 0.5);
    close(bandWeight(120, "green"), 1);
    assert.equal(bandWeight(90, "green"), 0);
  });

  it("HSL rotates a saturated band center by up to 30 degrees", () => {
    const g = makeDefaultGrade();
    g.hsl.red.hue = 100;
    const out = applyGradePixel([1, 0, 0], g);
    close(rgbToHue(out[0], out[1], out[2]), 30, 1e-4);
    g.hsl.red.hue = -100;
    const neg = applyGradePixel([1, 0, 0], g);
    close(rgbToHue(neg[0], neg[1], neg[2]), 330, 1e-4);
  });

  it("HSL leaves other bands and low chroma pixels alone", () => {
    const g = makeDefaultGrade();
    g.hsl.red.hue = 100;
    g.hsl.red.sat = 100;
    closeV(applyGradePixel([0, 1, 0], g), [0, 1, 0]);
    closeV(applyGradePixel([0.5, 0.5, 0.5], g), [0.5, 0.5, 0.5]);
    closeV(applyGradePixel([0.51, 0.5, 0.5], g), [0.51, 0.5, 0.5]);
  });

  it("HSL saturation and luminance scale a band", () => {
    const g = makeDefaultGrade();
    g.hsl.red.sat = -100;
    const desat = applyGradePixel([0.8, 0.3, 0.3], g);
    close(desat[0], desat[1], 1e-6);
    const g2 = makeDefaultGrade();
    g2.hsl.red.lum = 100;
    closeV(applyGradePixel([1, 0, 0], g2), [1, 1, 1], 1e-6);
    const g3 = makeDefaultGrade();
    g3.hsl.red.lum = -100;
    closeV(applyGradePixel([1, 0, 0], g3), [0, 0, 0], 1e-6);
  });

  it("4way grading tints zones by luma and honors balance", () => {
    const g = makeDefaultGrade();
    g.grading.shadows = { hue: 240, sat: 100, luma: 0 };
    const dark = applyGradePixel([0.05, 0.05, 0.05], g);
    assert.ok(dark[2] > dark[0] + 0.1, "shadow tinted blue");
    closeV(applyGradePixel([0.9, 0.9, 0.9], g), [0.9, 0.9, 0.9]);
    const g2 = makeDefaultGrade();
    g2.grading.global.luma = 100;
    const lifted = applyGradePixel([0.2, 0.2, 0.2], g2);
    assert.ok(lifted[0] > 0.45 && lifted[0] < 0.55);
    const g3 = makeDefaultGrade();
    g3.grading.shadows = { hue: 240, sat: 100, luma: 0 };
    g3.grading.balance = 100;
    const mid = applyGradePixel([0.45, 0.45, 0.45], g3);
    assert.ok(mid[2] - mid[0] > 0.01, "balance pushes shadow zone up");
    g3.grading.balance = 0;
    const mid0 = applyGradePixel([0.45, 0.45, 0.45], g3);
    assert.ok(mid[2] - mid[0] > mid0[2] - mid0[0]);
  });

  it("selective absolute and relative modes on known colors", () => {
    const g = makeDefaultGrade();
    g.selective.version = 1;
    g.selective.mode = "absolute";
    g.selective.channels.red.c = 100;
    closeV(applyGradePixel([1, 0, 0], g), [0, 0, 0]);
    closeV(applyGradePixel([0, 1, 0], g), [0, 1, 0]);
    const rel = makeDefaultGrade();
    rel.selective.version = 1;
    rel.selective.mode = "relative";
    rel.selective.channels.red.c = 100;
    closeV(applyGradePixel([1, 0, 0], rel), [1, 0, 0]);
    rel.selective.channels.red.c = 0;
    rel.selective.channels.red.m = -100;
    closeV(applyGradePixel([1, 0, 0], rel), [1, 1, 0]);
    rel.selective.channels.red.m = 0;
    rel.selective.channels.red.c = 100;
    const relPastel = applyGradePixel([0.9, 0.7, 0.6], rel);
    const absG = makeDefaultGrade();
    absG.selective.version = 1;
    absG.selective.mode = "absolute";
    absG.selective.channels.red.c = 100;
    const absPastel = applyGradePixel([0.9, 0.7, 0.6], absG);
    assert.ok(relPastel[0] < 0.9, "relative correction changes skin");
    assert.ok(relPastel[0] > absPastel[0], "relative changes a pale color less than absolute");
    const none = makeDefaultGrade();
    none.selective.version = 1;
    none.selective.channels.red.m = 100;
    none.selective.mode = "relative";
    closeV(applyGradePixel([1, 1, 1], none), [1, 1, 1]);
    const black = makeDefaultGrade();
    black.selective.version = 1;
    black.selective.mode = "absolute";
    black.selective.channels.black.k = -100;
    closeV(applyGradePixel([0, 0, 0], black), [1, 1, 1]);
  });

  it("calibration rotates primaries, keeps grays", () => {
    const g = makeDefaultGrade();
    g.calibration.red.hue = 100;
    const out = applyGradePixel([1, 0, 0], g);
    assert.ok(out[1] > 0.2, "red moves toward orange");
    closeV(applyGradePixel([0.4, 0.4, 0.4], g), [0.4, 0.4, 0.4]);
    const s = makeDefaultGrade();
    s.calibration.blue.sat = -100;
    const b = applyGradePixel([0, 0, 1], s);
    closeV(b, [0.0722 / 1.0722, 0.0722 / 1.0722, 1]);
  });

  it("relative selective inks change skin, foliage, sky and neutral gray in both directions", () => {
    const cases = [
      { rgb: [0.9, 0.7, 0.6], channel: "red", ink: "c", component: 0 },
      { rgb: [0.3, 0.6, 0.2], channel: "green", ink: "m", component: 1 },
      { rgb: [0.43, 0.63, 0.86], channel: "blue", ink: "y", component: 2 },
      { rgb: [0.5, 0.5, 0.5], channel: "neutrals", ink: "y", component: 2 },
    ] as const;
    for (const row of cases) {
      const plus = makeDefaultGrade(), minus = makeDefaultGrade();
      plus.selective.version = 1;
      minus.selective.version = 1;
      plus.selective.channels[row.channel][row.ink] = 100;
      minus.selective.channels[row.channel][row.ink] = -100;
      const input: V = [...row.rgb];
      assert.ok(applyGradePixel(input, plus)[row.component] < input[row.component]);
      assert.ok(applyGradePixel(input, minus)[row.component] > input[row.component]);
    }
  });

  it("positive calibration saturation changes mixed colors while preserving neutral grays", () => {
    const g = makeDefaultGrade();
    g.calibration.red.sat = 50;
    const out = applyGradePixel([0.7, 0.4, 0.3], g);
    closeV(out, [0.7, (0.4 - 0.1063 * 0.7) / 0.8937, (0.3 - 0.1063 * 0.7) / 0.8937]);
    closeV(applyGradePixel([0.4, 0.4, 0.4], g), [0.4, 0.4, 0.4]);
  });

  it("split toning tints highlights and shadows, mono and bleach behave", () => {
    const g = makeDefaultGrade();
    g.toning.split.highlightSat = 100;
    g.toning.split.highlightHue = 60;
    g.toning.split.shadowSat = 100;
    g.toning.split.shadowHue = 240;
    const hi = applyGradePixel([0.9, 0.9, 0.9], g);
    const sh = applyGradePixel([0.1, 0.1, 0.1], g);
    assert.ok(hi[0] > hi[2] && sh[2] > sh[0]);
    const m = makeDefaultGrade();
    m.toning.mono.amount = 100;
    m.toning.mono.sat = 0;
    const gray = applyGradePixel([0.8, 0.2, 0.2], m);
    close(gray[0], gray[1]);
    close(gray[1], gray[2]);
    close(gray[0], lum([0.8, 0.2, 0.2]));
    m.toning.mono.sat = 100;
    m.toning.mono.hue = 30;
    const sepia = applyGradePixel([0.5, 0.5, 0.5], m);
    assert.ok(sepia[0] > sepia[2]);
    close(lum(sepia), 0.5, 1e-6);
    const b = makeDefaultGrade();
    b.toning.bleach.amount = 100;
    const out = applyGradePixel([0.8, 0.2, 0.2], b);
    const y = lum([0.8, 0.2, 0.2]);
    close(out[0], y < 0.5 ? 2 * y * 0.8 : 1 - 2 * (1 - y) * 0.2);
    b.toning.bleach.amount = 0;
    closeV(applyGradePixel([0.8, 0.2, 0.2], b), [0.8, 0.2, 0.2]);
  });

  it("stages compose in the documented order", () => {
    const both = makeDefaultGrade();
    both.hsl.red.hue = 100;
    both.toning.mono.amount = 100;
    both.toning.mono.sat = 0;
    const out = applyGradePixel([1, 0, 0], both);
    const hueOnly = makeDefaultGrade();
    hueOnly.hsl.red.hue = 100;
    const rotated = applyGradePixel([1, 0, 0], hueOnly);
    close(out[0], lum(rotated), 1e-6);
  });
});

describe("grade bake", () => {
  it("neutral bake is the exact identity lattice with layer=B, row=G, col=R", () => {
    const size = GRADE_SIZE;
    const data = bakeGradeTexture(DEFAULT_GRADE);
    assert.equal(data.length, size * size * size * 4);
    for (const [r, g, b] of [[0, 0, 0], [63, 0, 0], [0, 63, 0], [0, 0, 63], [5, 17, 40], [63, 63, 63]]) {
      const o = ((b * size + g) * size + r) * 4;
      assert.equal(data[o], Math.fround(r / 63));
      assert.equal(data[o + 1], Math.fround(g / 63));
      assert.equal(data[o + 2], Math.fround(b / 63));
      assert.equal(data[o + 3], 1);
    }
  });

  it("baked texture matches applyGradePixel at lattice points", () => {
    const g = makeDefaultGrade();
    g.hsl.green.hue = 60;
    g.grading.global.sat = 30;
    g.grading.global.hue = 20;
    g.toning.bleach.amount = 50;
    const size = 16;
    const data = bakeGradeTexture(g, size);
    for (const [r, gg, b] of [[3, 9, 14], [15, 15, 0], [8, 8, 8], [0, 12, 4]]) {
      const o = ((b * size + gg) * size + r) * 4;
      const ref = applyGradePixel([r / 15, gg / 15, b / 15], g);
      closeV([data[o], data[o + 1], data[o + 2]], ref, 1e-6);
    }
  });

  it("output stays inside 0..1 for extreme params", () => {
    const g = makeDefaultGrade();
    g.selective.version = 1;
    for (const b of Object.keys(g.hsl) as (keyof typeof g.hsl)[]) g.hsl[b] = { hue: 100, sat: 100, lum: -100 };
    g.grading.global = { hue: 300, sat: 100, luma: 100 };
    g.selective.mode = "absolute";
    g.selective.channels.neutrals = { c: 100, m: -100, y: 100, k: 100 };
    g.calibration.red = { hue: 100, sat: 100 };
    const data = bakeGradeTexture(g, 12);
    for (const v of data) assert.ok(v >= 0 && v <= 1 && Number.isFinite(v));
  });

  it("64^3 bake with all stages active finishes quickly", () => {
    const g = makeDefaultGrade();
    g.selective.version = 1;
    g.hsl.red.hue = 50;
    g.grading.shadows = { hue: 200, sat: 40, luma: 10 };
    g.selective.channels.green.m = 30;
    g.calibration.blue.hue = 20;
    g.toning.split.highlightSat = 30;
    g.toning.bleach.amount = 30;
    const t0 = performance.now();
    bakeGradeTexture(g);
    const ms = performance.now() - t0;
    assert.ok(ms < 3000);
  });
});
