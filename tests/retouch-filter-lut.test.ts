import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  applyFilterLut,
  layerIndexFor,
  mixFilterStrength,
  parseCube,
  sampleLutTrilinear,
  toRgba8LayerArray,
  type Rgb,
} from "../ui/src/lib/retouch/filterLut.ts";

const N = 64;
const close = (actual: number, expected: number, eps: number) =>
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${expected}, got ${actual}`);

function cubeText(fn: (r: number, g: number, b: number) => Rgb, eol = "\n"): string {
  const lines = ["# synthetic", "TITLE \"t\"", "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1", `LUT_3D_SIZE ${N}`];
  for (let b = 0; b < N; b += 1)
    for (let g = 0; g < N; g += 1)
      for (let r = 0; r < N; r += 1) {
        const [x, y, z] = fn(r / 63, g / 63, b / 63);
        lines.push(`${x.toFixed(6)} ${y.toFixed(6)} ${z.toFixed(6)}`);
      }
  return lines.join(eol) + eol;
}

const identity = toRgba8LayerArray(parseCube(cubeText((r, g, b) => [r, g, b])));
const swapped = toRgba8LayerArray(parseCube(cubeText((r, g, b) => [g, b, r])));

describe("retouch filter LUT loader", () => {
  it("rejects malformed cubes", () => {
    assert.throws(() => parseCube("LUT_3D_SIZE 33\n0 0 0\n"), /unexpected size 33/);
    assert.throws(() => parseCube("LUT_3D_SIZE 64\n0 0 0\n"), /entry count 1/);
    assert.throws(() => parseCube(cubeText(() => [0, 0, 0]) + "0 0 0\n"), /too many entries/);
    assert.throws(() => parseCube(cubeText(() => [0, 0, 0]).replace("0.000000 0.000000 0.000000", "0 nan 0")), /invalid cube value/);
  });

  it("parses CRLF text and skips comments and DOMAIN lines", () => {
    const cube = parseCube(cubeText((r, g, b) => [r, g, b], "\r\n"));
    assert.equal(cube.size, N);
    assert.equal(cube.values.length, N * N * N * 3);
    close(cube.values[3], 1 / 63, 1e-6);
  });

  it("accepts multiword titles and inline comments, but rejects unsupported domains", () => {
    const text = cubeText((r, g, b) => [r, g, b]).replace('TITLE "t"', 'TITLE "warm portrait"').replace("LUT_3D_SIZE 64", "LUT_3D_SIZE 64 # size");
    assert.equal(parseCube(text).size, 64);
    assert.throws(() => parseCube(text.replace("DOMAIN_MAX 1 1 1", "DOMAIN_MAX 2 1 1")), /unsupported cube domain/);
  });

  it("packs RGBA8 with layer = B, row = G, col = R", () => {
    assert.equal(identity.length, N * N * N * 4);
    const off = layerIndexFor(N, 10, 20, 30);
    assert.equal(off, ((30 * N + 20) * N + 10) * 4);
    assert.deepEqual(Array.from(identity.slice(off, off + 4)), [
      Math.round((10 / 63) * 255),
      Math.round((20 / 63) * 255),
      Math.round((30 / 63) * 255),
      255,
    ]);
  });

  it("returns lattice texels exactly at grid points", () => {
    for (const [r, g, b] of [[0, 0, 0], [63, 63, 63], [5, 17, 61], [62, 1, 40]]) {
      const got = sampleLutTrilinear(swapped, r / 63, g / 63, b / 63);
      const off = layerIndexFor(N, r, g, b);
      for (let k = 0; k < 3; k += 1) close(got[k], swapped[off + k] / 255, 1e-9);
      close(got[0], Math.round((g / 63) * 255) / 255, 1e-9);
      close(got[1], Math.round((b / 63) * 255) / 255, 1e-9);
      close(got[2], Math.round((r / 63) * 255) / 255, 1e-9);
    }
  });

  it("interpolates a linear LUT between grid points on every axis", () => {
    for (const c of [[0.123, 0.456, 0.789], [0.5, 0.01, 0.99], [0.3301, 0.6666, 0.1]] as Rgb[]) {
      const got = sampleLutTrilinear(identity, c[0], c[1], c[2]);
      for (let k = 0; k < 3; k += 1) close(got[k], c[k], 1 / 255);
      const sw = sampleLutTrilinear(swapped, c[0], c[1], c[2]);
      close(sw[0], c[1], 1 / 255);
      close(sw[1], c[2], 1 / 255);
      close(sw[2], c[0], 1 / 255);
    }
  });

  it("clamps out-of-range input to the end texels", () => {
    assert.deepEqual(sampleLutTrilinear(identity, -3, 2, 1), sampleLutTrilinear(identity, 0, 1, 1));
    assert.deepEqual(sampleLutTrilinear(identity, 0, 0, 0), [0, 0, 0]);
    assert.deepEqual(sampleLutTrilinear(identity, 1, 1, 1), [1, 1, 1]);
  });
});

describe("retouch filter strength", () => {
  const base: Rgb = [0.2, 0.4, 0.6];
  const filtered: Rgb = [0.6, 0.2, 1];

  it("strength 0 is the exact identity and 100 is the filtered color", () => {
    assert.deepEqual(applyFilterLut(swapped, base, 0), base);
    assert.deepEqual(mixFilterStrength(base, filtered, 0), base);
    assert.deepEqual(mixFilterStrength(base, filtered, 100), filtered);
  });

  it("blends linearly and clamps strength to 0..100", () => {
    const half = mixFilterStrength(base, filtered, 50);
    [0.4, 0.3, 0.8].forEach((v, k) => close(half[k], v, 1e-12));
    assert.deepEqual(mixFilterStrength(base, filtered, 400), filtered);
    assert.deepEqual(mixFilterStrength(base, filtered, -5), base);
    assert.deepEqual(mixFilterStrength(base, filtered, Number.NaN), base);
  });

  it("applyFilterLut mixes the sampled LUT color by strength", () => {
    const full = applyFilterLut(swapped, base, 100);
    close(full[0], base[1], 1 / 255);
    close(full[1], base[2], 1 / 255);
    close(full[2], base[0], 1 / 255);
    const half = applyFilterLut(swapped, base, 50);
    close(half[0], (base[0] + base[1]) / 2, 1 / 255);
  });
});
