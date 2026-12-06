import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { applyGradePixel, bakeGradeTexture, isGradeNeutral, normalizeGrade } from "../ui/src/lib/retouch/grade3d.ts";
import { SELECTIVE_CHANNELS, makeDefaultGrade, type GradeParams } from "../ui/src/lib/retouch/gradeRecipe.ts";
import { adobeRgbToSrgb, srgbToAdobeRgb } from "../ui/src/lib/retouch/gradeAdobeRgb.ts";
import { readRecipe } from "../ui/src/lib/retouch/recipe.ts";
import fixture from "./fixtures/retouch-selective-captures.json" with { type: "json" };

type V = [number, number, number];

type Capture = { path: string; sha256: string; patches: number[] };
const CAPTURES: Record<string, Capture> = fixture.captures;
const NEUTRAL: Record<string, Capture> = fixture.neutral;

function gradeFor(name: string): GradeParams {
  const [, , channel, mode, value] = name.split("-");
  const g = makeDefaultGrade();
  g.selective.mode = mode === "relative" ? "relative" : "absolute";
  const cell = { c: 0, m: 0, y: 0, k: 0 };
  for (const [, ink, minus, amount] of value.matchAll(/([cmyk])(m?)(\d+)/g)) {
    cell[ink as "c" | "m" | "y" | "k"] = Number(amount) * (minus ? -1 : 1);
  }
  g.selective.channels[channel as (typeof SELECTIVE_CHANNELS)[number]] = cell;
  return g;
}

function errors(name: string): number[] {
  const g = gradeFor(name);
  const data = CAPTURES[name].patches;
  const out: number[] = [];
  for (let i = 0; i < data.length; i += 6) {
    const pred = applyGradePixel([data[i] / 255, data[i + 1] / 255, data[i + 2] / 255], g);
    for (let c = 0; c < 3; c += 1) out.push(Math.abs(pred[c] * 255 - data[i + 3 + c]));
  }
  return out;
}

const legacyMulti = (mode: "relative" | "absolute"): GradeParams => {
  const g = makeDefaultGrade();
  g.selective.version = 1;
  g.selective.mode = mode;
  g.selective.channels.red = { c: 30, m: -20, y: 10, k: 15 };
  g.selective.channels.green = { c: -40, m: 25, y: 0, k: -10 };
  g.selective.channels.neutrals = { c: 10, m: 10, y: -30, k: 20 };
  g.selective.channels.black = { c: 0, m: 0, y: 5, k: -25 };
  g.hsl.red.hue = 20; g.calibration.blue.sat = 30; g.toning.bleach.amount = 20;
  return g;
};

/** Criteria fixed before the formula change (session/selective-capture-criteria.md): mean <= 2/255, p95 <= 5/255. */
const MEAN_LIMIT = 2;
const P95_LIMIT = 5;

describe("selective color version 2 against measured chart patches", () => {
  it("covers the 37 filtered captures with 240 patches each", () => {
    const names = Object.keys(CAPTURES);
    assert.equal(names.length, 37);
    assert.ok(names.every((n) => /^chart-v[3-6]-[a-z]+-(relative|absolute)-[cmyk0-9]+$/.test(n) && CAPTURES[n].patches.length === 240 * 6));
  });

  it("reports neutral repeat and capture quantization error", (t) => {
    const a = NEUTRAL["chart-neutral-1"].patches, b = NEUTRAL["chart-neutral-2"].patches;
    let repeat = 0, shift = 0, shiftMax = 0;
    for (let i = 0; i < a.length; i += 6) for (let c = 0; c < 3; c += 1) {
      repeat += Math.abs(a[i + 3 + c] - b[i + 3 + c]);
      const d = Math.abs(a[i + 3 + c] - a[i + c]);
      shift += d;
      shiftMax = Math.max(shiftMax, d);
    }
    t.diagnostic("neutral repeat abs diff sum " + repeat + "; neutral vs input mean " + (shift / (a.length / 2)).toFixed(3) + " max " + shiftMax);
    assert.equal(repeat, 0);
  });

  for (const name of Object.keys(CAPTURES)) {
    it(name, (t) => {
      const e = errors(name);
      const sorted = [...e].sort((x, y) => x - y);
      const mean = e.reduce((x, y) => x + y, 0) / e.length;
      const p95 = sorted[Math.floor(e.length * 0.95)];
      t.diagnostic(name + " mean " + mean.toFixed(3) + " p95 " + p95.toFixed(2) + " max " + sorted[sorted.length - 1].toFixed(1) + " over5 " + e.filter((v) => v > P95_LIMIT).length);
      assert.ok(mean <= MEAN_LIMIT, name + " mean " + mean);
      assert.ok(p95 <= P95_LIMIT, name + " p95 " + p95);
    });
  }
});

describe("selective color version field", () => {
  it("defaults to version 2 and stays neutral", () => {
    assert.equal(makeDefaultGrade().selective.version, 2);
    assert.equal(isGradeNeutral(makeDefaultGrade()), true);
    assert.equal(normalizeGrade(undefined).selective.version, 2);
    assert.equal(normalizeGrade({ hsl: { red: { hue: 10 } } }).selective.version, 2);
    assert.deepEqual(applyGradePixel([0.2, 0.5, 0.8], makeDefaultGrade()), [0.2, 0.5, 0.8]);
  });

  it("reads a stored selective object without version 2 as version 1", () => {
    assert.equal(normalizeGrade({ selective: { mode: "absolute", channels: { red: { c: 50 } } } }).selective.version, 1);
    assert.equal(normalizeGrade({ selective: {} }).selective.version, 1);
    assert.equal(normalizeGrade({ selective: { version: 1 } }).selective.version, 1);
    assert.equal(normalizeGrade({ selective: { version: 7 } }).selective.version, 1);
    assert.equal(normalizeGrade({ selective: { version: 2 } }).selective.version, 2);
  });

  it("survives a recipe JSON round trip", () => {
    const recipe = readRecipe({ grade: legacyMulti("relative") });
    assert.equal(recipe.grade.selective.version, 1);
    const again = readRecipe(JSON.parse(JSON.stringify(recipe)));
    assert.deepEqual(again, recipe);
    const v2 = makeDefaultGrade();
    v2.selective.channels.white.k = 50;
    assert.equal(readRecipe(JSON.parse(JSON.stringify({ grade: v2 }))).grade.selective.version, 2);
  });
});

describe("selective color version 1 keeps saved results", () => {
  const PIXELS: V[] = [[0.9, 0.7, 0.6], [0.3, 0.6, 0.2], [0.43, 0.63, 0.86], [0.5, 0.5, 0.5], [1, 0, 0], [0.1, 0.1, 0.1], [0.8, 0.8, 0.2], [0.95, 0.95, 0.95]];
  /** Recorded from the pre-change build for the old JSON shape (no version field). */
  const RECORDED = {"rel":[[0.8924200641925165,0.7205472798735726,0.6724123142630054],[0.3004771914754985,0.505259903475208,0.30248486512255457],[0.38618875508484046,0.5969777591208673,0.871212857418069],[0.32626591683909545,0.32626591683909545,0.5192729930290083],[0.9616523842426968,0.2575310471529188,0],[0.222133359956065,0.222133359956065,0.2512667140300247],[0.8083152294426785,0.8083152294426785,0.3521086248134595],[0.9577048947608111,0.9577048947608111,0.9593823456937262]],"abs":[[0.676784062761656,0.5819383889185417,0.6161813724618997],[0.25314567884594386,0.3539360526717723,0.2723438452889589],[0.23848743569515043,0.43794352807432235,0.894697979622626],[0.16978676975432103,0.16978676975432103,0.5329592575178365],[0.5437790703307183,0.13251758856799012,0],[0.23856411075981898,0.23856411075981898,0.2711731454445694],[0.7092591554378382,0.7092591554378382,0.2878101011918147],[0.9327700514307762,0.9327700514307762,0.9667530617167855]]} as Record<"rel" | "abs", V[]>;

  for (const [key, mode] of [["rel", "relative"], ["abs", "absolute"]] as const) {
    it("old JSON without version renders the recorded values (" + mode + ")", () => {
      const old = JSON.parse(JSON.stringify(legacyMulti(mode)));
      delete old.selective.version;
      const g = normalizeGrade(old);
      assert.equal(g.selective.version, 1);
      PIXELS.forEach((px, i) => RECORDED[key][i].forEach((v, c) => assert.ok(Math.abs(applyGradePixel(px, g)[c] - v) < 1e-12)));
    });
  }

  it("bakes the recorded lattice for selective-only recipes", () => {
    const cases: [string, (g: GradeParams) => void, string][] = [
      ["relative red cyan 37", (g) => { g.selective.channels.red.c = 37; }, "0b3e950b86880aa17844e666409496a0c26da9a19a4f10ae2219dc4b82e31797"],
      ["absolute neutrals black -100", (g) => { g.selective.mode = "absolute"; g.selective.channels.neutrals.k = -100; }, "5b443c01e032a27b696e264f579c276e02859e75c92906c917d3e28ded13f37d"],
    ];
    for (const [name, edit, hash] of cases) {
      const g = makeDefaultGrade();
      g.selective.version = 1;
      edit(g);
      const data = bakeGradeTexture(g, 17);
      assert.equal(createHash("sha256").update(Buffer.from(data.buffer)).digest("hex"), hash, name);
    }
  });

  it("renders yellow and white edits that version 1 never had", () => {
    const y = makeDefaultGrade();
    y.selective.version = 1;
    y.selective.mode = "absolute";
    y.selective.channels.yellow.y = 100;
    assert.ok(applyGradePixel([0.8, 0.8, 0.2], y)[2] < 0.2, "yellow ink removes blue from a yellow pixel");
    assert.deepEqual(applyGradePixel([0.2, 0.2, 0.8], y), [0.2, 0.2, 0.8]);
    const w = makeDefaultGrade();
    w.selective.version = 1;
    w.selective.mode = "absolute";
    w.selective.channels.white.k = 50;
    assert.ok(applyGradePixel([0.95, 0.95, 0.95], w)[0] < 0.95);
    assert.deepEqual(applyGradePixel([0.4, 0.4, 0.4], w), [0.4, 0.4, 0.4]);
  });
});

describe("selective color version 2 behavior", () => {
  const toAdobe = (c: ArrayLike<number>): V => srgbToAdobeRgb([c[0], c[1], c[2]]);

  it("adobe rgb conversion round trips", () => {
    for (const px of [[0.9, 0.7, 0.6], [0, 0, 0], [1, 1, 1], [0.1, 0.9, 0.3]] as V[]) {
      const back = adobeRgbToSrgb(srgbToAdobeRgb([...px]));
      px.forEach((v, i) => assert.ok(Math.abs(back[i] - v) < 1e-6));
    }
  });

  it("leaves pixels outside every active channel untouched", () => {
    const g = makeDefaultGrade();
    g.selective.channels.white.c = 50;
    assert.deepEqual(applyGradePixel([0.3, 0.4, 0.5], g), [0.3, 0.4, 0.5]);
  });

  it("adds each active channel's change measured from the original color", () => {
    const px: V = [0.55, 0.5, 0.45];
    const a = makeDefaultGrade(), b = makeDefaultGrade(), both = makeDefaultGrade();
    a.selective.mode = b.selective.mode = both.selective.mode = "absolute";
    a.selective.channels.red.c = 10;
    b.selective.channels.neutrals.y = 12;
    both.selective.channels.red.c = 10;
    both.selective.channels.neutrals.y = 12;
    const o = toAdobe(px);
    const da = toAdobe(applyGradePixel(px, a)).map((v, i) => v - o[i]);
    const db = toAdobe(applyGradePixel(px, b)).map((v, i) => v - o[i]);
    const dboth = toAdobe(applyGradePixel(px, both)).map((v, i) => v - o[i]);
    assert.ok(da.some((v) => Math.abs(v) > 1e-4) && db.some((v) => Math.abs(v) > 1e-4));
    dboth.forEach((v, i) => assert.ok(Math.abs(v - (da[i] + db[i])) < 1e-5));
  });

  it("keeps output inside 0..1 for extreme values in both modes", () => {
    for (const mode of ["relative", "absolute"] as const) {
      const g = makeDefaultGrade();
      g.selective.mode = mode;
      for (const ch of SELECTIVE_CHANNELS) g.selective.channels[ch] = { c: 100, m: -100, y: 100, k: 100 };
      for (const v of bakeGradeTexture(g, 12)) assert.ok(v >= 0 && v <= 1 && Number.isFinite(v));
    }
  });
});
