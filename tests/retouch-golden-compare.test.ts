import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compareWarp, jacobianStats } from "../scripts/retouch-golden/compareWarp.mjs";
import { decodeWarp, encodeWarp, readWarp, warpSha256, writeWarp } from "../scripts/retouch-golden/warpFile.mjs";

const SIZE = 16;

// Backward identity map: each cell centre holds its own normalized coordinate. Exact in f32 at a power-of-two size.
function identity(scaleX = 1) {
  const data = new Float32Array(SIZE * SIZE * 2);
  for (let y = 0; y < SIZE; y += 1) for (let x = 0; x < SIZE; x += 1) {
    data[(y * SIZE + x) * 2] = ((x + 0.5) / SIZE) * scaleX;
    data[(y * SIZE + x) * 2 + 1] = (y + 0.5) / SIZE;
  }
  return { data, width: SIZE, height: SIZE, heightScale: 1, faceRelax: { 0: 1 } };
}

const clone = (map: ReturnType<typeof identity>) => ({ ...map, data: map.data.slice(), faceRelax: { ...map.faceRelax } });

test("identical maps pass in bit mode and the identity map has minimum Jacobian 1", () => {
  const report = compareWarp(identity(), identity());
  assert.equal(report.ok, true, report.reasons.join("; "));
  assert.equal(report.differentCells, 0);
  assert.deepEqual(jacobianStats(identity()), { minJacobian: 1, foldCells: 0 });
});

test("one ulp in one cell fails bit mode but not the tolerance exception", () => {
  const changed = clone(identity());
  new Uint32Array(changed.data.buffer)[100] += 1;
  const bit = compareWarp(identity(), changed);
  assert.equal(bit.ok, false);
  assert.equal(bit.differentCells, 1);
  assert.equal(bit.firstDifferent.index, 100);
  assert.equal(compareWarp(identity(), changed, { mode: "tolerance" }).ok, true);
});

test("a 2e-6 coordinate difference fails even the tolerance exception", () => {
  const changed = clone(identity());
  changed.data[100] += 2e-6;
  const report = compareWarp(identity(), changed, { mode: "tolerance" });
  assert.equal(report.ok, false);
  assert.equal(report.differentCells, 1);
});

test("a Jacobian crossing 0.3 fails even with a wide tolerance", () => {
  const report = compareWarp(identity(0.5), identity(0.2), { mode: "tolerance", tolerance: 1 });
  assert.equal(report.ok, false);
  assert.equal(report.foldJudgementMatch, false);
  assert.equal(compareWarp(identity(0.5), identity(0.6), { mode: "tolerance", tolerance: 1 }).ok, true);
});

test("NaN and size mismatch fail", () => {
  const withNaN = clone(identity());
  withNaN.data[7] = NaN;
  assert.equal(compareWarp(identity(), withNaN).ok, false);
  assert.equal(compareWarp(withNaN, identity(), { mode: "tolerance" }).ok, false);
  const small = { data: new Float32Array(8 * 8 * 2), width: 8, height: 8 };
  assert.equal(compareWarp(identity(), small).ok, false);
});

test("non-finite heightScale, faceRelax and cells fail in both modes", () => {
  for (const mode of ["bit", "tolerance"] as const) {
    assert.equal(compareWarp(identity(), { ...identity(), heightScale: NaN }, { mode }).ok, false, `NaN heightScale, ${mode}`);
    assert.equal(compareWarp({ ...identity(), heightScale: NaN }, { ...identity(), heightScale: NaN }, { mode }).ok, false, `both NaN, ${mode}`);
    const missing: Partial<ReturnType<typeof identity>> = identity();
    delete missing.heightScale;
    assert.equal(compareWarp(identity(), missing as ReturnType<typeof identity>, { mode }).ok, false, `missing heightScale, ${mode}`);
    assert.equal(compareWarp(identity(), { ...identity(), faceRelax: { 0: NaN } }, { mode }).ok, false, `NaN faceRelax, ${mode}`);
    const infinite = clone(identity());
    infinite.data[7] = Infinity;
    assert.equal(compareWarp(infinite, clone(infinite), { mode }).ok, false, `both Infinity, ${mode}`);
  }
});

test("heightScale and faceRelax differences fail", () => {
  const scaled = { ...identity(), heightScale: Math.fround(1.0000001) };
  assert.equal(compareWarp(identity(), scaled).ok, false);
  assert.equal(compareWarp(identity(), { ...identity(), faceRelax: { 0: 0.95 } }).ok, false);
  assert.equal(compareWarp(identity(), { ...identity(), faceRelax: { 1: 1 } }).ok, false);
});

test("warp files round-trip bit for bit and hash the little-endian bytes", async () => {
  const { data } = identity();
  assert.deepEqual(decodeWarp(encodeWarp(data)), data);
  assert.equal(warpSha256(data), warpSha256(data.slice()));
  // Fixed bytes: little-endian float32 (1, -2, 0.5), so swapping both ends to big-endian cannot pass.
  const known = new Float32Array([1, -2, 0.5]);
  assert.equal(encodeWarp(known).toString("hex"), "0000803f000000c00000003f");
  assert.equal(warpSha256(known), "2ce4bdb6b34a50ac7092eb9fee94337a27498e9eb9bae44192f15b88831b2422");
  const dir = await mkdtemp(join(tmpdir(), "retouch-golden-"));
  try {
    await writeWarp(join(dir, "map.f32"), data);
    assert.deepEqual(await readWarp(join(dir, "map.f32")), data);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
