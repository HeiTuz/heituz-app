import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { deltaE00, srgbToLab } from "../scripts/retouch-golden/ciede2000.mjs";
import { THRESHOLDS, compareSample } from "../scripts/retouch-golden/compareRender.mjs";

const SIZE = 32;

type SharpInstance = ReturnType<typeof sharp>;
type PngOptions = Parameters<SharpInstance["png"]>[0];

const RGB_INPUT = { raw: { width: SIZE, height: SIZE, channels: 3 as const } };
const RGBA_INPUT = { raw: { width: SIZE, height: SIZE, channels: 4 as const } };

/** A smooth gradient so every pixel differs from its neighbours (one variation sample, no wrap surprises). */
function gradient(): Buffer {
  const raw = Buffer.alloc(SIZE * SIZE * 3);
  for (let y = 0; y < SIZE; y += 1) for (let x = 0; x < SIZE; x += 1) {
    const i = (y * SIZE + x) * 3;
    raw[i] = Math.min(255, x * 8);
    raw[i + 1] = Math.min(255, y * 8);
    raw[i + 2] = Math.min(255, (x + y) * 4);
  }
  return raw;
}

async function png(buffer: Buffer, options: PngOptions = {}): Promise<Buffer> {
  return sharp(buffer, { raw: { width: SIZE, height: SIZE, channels: 3 } }).png(options).toBuffer();
}

test("CIEDE2000 matches the published Sharma reference pairs", () => {
  const pairs: Array<[[number, number, number], [number, number, number], number]> = [
    [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [[50, 2.5, 0], [58, 24, 15], 19.4535],
    [[63.0109, -31.0961, -5.8663], [62.8387, -29.7946, -4.0864], 1.2609],
    [[50, 0, 0], [50, -1, 2], 2.3669],
    [[50, 2.5, 0], [73, 25, -18], 27.1492],
    [[50, 2.5, 0], [61, -5, 29], 22.8977],
    [[50, 2.5, 0], [56, -27, -3], 31.903],
    [[50, 2.5, 0], [50, 3.1736, 0.5854], 1.0],
    [[50, 2.5, 0], [50, 3.2972, 0], 1.0],
    [[50, 2.5, 0], [50, 1.8634, 0.5757], 1.0],
    [[50, 2.5, 0], [50, 3.2592, 0.335], 1.0],
    [[60.2574, -34.0099, 36.2676], [60.4626, -34.1751, 39.4387], 1.2644],
  ];
  for (const [lab1, lab2, expected] of pairs) {
    assert.ok(Math.abs(deltaE00(lab1, lab2) - expected) < 0.001, `${JSON.stringify(lab1)} vs ${JSON.stringify(lab2)}`);
  }
});

test("srgbToLab keeps the D65 anchors", () => {
  const round = (value: number) => { const rounded = Math.round(value); return Object.is(rounded, -0) ? 0 : rounded; };
  assert.deepEqual(srgbToLab(0, 0, 0).map(round), [0, 0, 0]);
  assert.deepEqual(srgbToLab(255, 255, 255).map(round), [100, 0, 0]);
  // The repo's conversion (measure-reference-tone.mjs coefficients, rounded to 4 decimals) gives red [53.23, 80.11, 67.22];
  // the published 80.09/67.20 come from the full-precision matrix, so the anchors here allow the rounding difference.
  assert.ok(Math.abs(srgbToLab(255, 0, 0)[0] - 53.23) < 0.05);
  assert.ok(Math.abs(srgbToLab(255, 0, 0)[1] - 80.11) < 0.05);
  assert.ok(Math.abs(srgbToLab(255, 0, 0)[2] - 67.22) < 0.05);
});

test("identical renders pass with zero difference and a byte-identical report", async () => {
  const bytes = await png(gradient());
  const first = await compareSample("regression", bytes, bytes);
  const second = await compareSample("regression", bytes, bytes);
  assert.equal(first.ok, true, first.reasons.join("; "));
  assert.equal(first.pixels?.differentPixels, 0);
  assert.equal(first.pixels?.maxDeltaE, 0);
  assert.equal(first.pixels?.meanDeltaE, 0);
  assert.equal(first.pixels?.okMean, 0);
  assert.equal(first.pixels?.okP999, 0);
  assert.equal(first.pixels?.okMax, 0);
  assert.equal(first.pixels?.ssim, 1);
  assert.equal(first.pixels?.ssimMin, 1);
  assert.equal(first.autoValues, null);
  assert.equal(first.file?.colorSpaceEqual, true);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test("the same pixels through a different encoder pass without the saved-file gate and fail with it", async () => {
  const loose = await png(gradient(), { compressionLevel: 0 });
  const tight = await png(gradient(), { compressionLevel: 9 });
  assert.notEqual(loose.length, tight.length, "the fixture must differ in byte size");
  const plain = await compareSample("encode", loose, tight);
  assert.equal(plain.ok, true, plain.reasons.join("; "));
  assert.equal(plain.pixels?.differentPixels, 0);
  assert.equal(plain.file?.sizeEqual, false);
  const saved = await compareSample("encode", loose, tight, { savedFile: true });
  assert.equal(saved.ok, false);
  assert.ok(saved.reasons.some((reason) => reason.includes("saved file size differs")));
});

test("a small uniform variation is detected per pixel and stays inside the criteria", async () => {
  const raw = gradient();
  for (let i = 1; i < raw.length; i += 3) raw[i] = Math.min(255, raw[i] + 2);
  const report = await compareSample("variation", await png(gradient()), await png(raw));
  assert.equal(report.pixels?.differentPixels, SIZE * SIZE);
  assert.ok(report.pixels && report.pixels.maxDeltaE > 0 && report.pixels.maxDeltaE < Infinity);
  assert.ok(report.pixels.okMean > 0 && report.pixels.okMax >= report.pixels.okP999 && report.pixels.okP999 >= report.pixels.okMean);
  assert.ok(report.pixels.ssim !== null && report.pixels.ssimMin !== null && report.pixels.ssimMin <= report.pixels.ssim && report.pixels.ssim < 1);
  assert.equal(report.ok, report.pixels!.meanDeltaE <= THRESHOLDS.meanDeltaE && report.pixels!.maxDeltaE <= THRESHOLDS.maxDeltaE, report.reasons.join("; "));
});

test("a strong uniform variation fails the DeltaE00 criteria", async () => {
  const raw = gradient();
  for (let i = 0; i < raw.length; i += 3) raw[i] = Math.min(255, raw[i] + 120);
  const report = await compareSample("shift", await png(gradient()), await png(raw));
  assert.equal(report.ok, false);
  assert.ok(report.reasons.some((reason) => reason.includes("DeltaE00")));
});

test("one strongly changed pixel fails the max gate but the pending p999 metric passes it", async () => {
  const raw = gradient();
  raw[0] = 255; raw[1] = 255; raw[2] = 255;
  const bytes = await png(gradient());
  const changed = await png(raw);
  const report = await compareSample("single-pixel", bytes, changed);
  assert.equal(report.ok, false);
  assert.ok(report.reasons.some((reason) => reason.includes("max (max) DeltaE00")));
  assert.ok(report.pixels && report.pixels.meanDeltaE <= THRESHOLDS.meanDeltaE);
  assert.ok(report.pixels && report.pixels.p999DeltaE <= THRESHOLDS.maxDeltaE);
  const pending = await compareSample("single-pixel", bytes, changed, { maxMetric: "p999" });
  assert.equal(pending.ok, true, pending.reasons.join("; "));
});

test("size mismatch fails and computes no pixel statistics", async () => {
  const small = await sharp(gradient(), { raw: { width: 16, height: 16, channels: 3 } }).png().toBuffer();
  const report = await compareSample("size", await png(gradient()), small);
  assert.equal(report.ok, false);
  assert.equal(report.pixels, null);
  assert.ok(report.reasons.some((reason) => reason.includes("size 32x32 vs 16x16")));
});

test("an undecodable candidate fails and is never skipped", async () => {
  const report = await compareSample("broken", await png(gradient()), Buffer.from("not a png"));
  assert.equal(report.ok, false);
  assert.equal(report.pixels, null);
  assert.ok(report.reasons.some((reason) => reason.includes("candidate decode failed")));
});

test("a colour space tag difference fails on format and on an embedded profile", async () => {
  const bytes = await png(gradient());
  const jpeg = await sharp(gradient(), RGB_INPUT).jpeg().toBuffer();
  const withProfile = await sharp(gradient(), RGB_INPUT).withIccProfile("srgb").png().toBuffer();
  const jpegReport = await compareSample("format", bytes, jpeg);
  const profileReport = await compareSample("profile", bytes, withProfile);
  assert.equal(jpegReport.ok, false);
  assert.ok(jpegReport.reasons.some((reason) => reason.includes("color space tag differs")));
  assert.equal(jpegReport.file?.colorSpaceEqual, false);
  assert.equal(profileReport.ok, false);
  assert.ok(profileReport.reasons.some((reason) => reason.includes("color space tag differs")));
  assert.equal(profileReport.pixels?.differentPixels, 0);
});

test("auto colour values gate on the ED-2 limit", async () => {
  const bytes = await png(gradient());
  const near = { temperature: 4.2, tint: -1, brightness: 10, contrast: 0 };
  assert.equal((await compareSample("auto", bytes, bytes, { autoBase: near, autoCand: { ...near } })).ok, true);
  const drifted = { temperature: 4.3, tint: -1, brightness: 10, contrast: 0 };
  const driftedReport = await compareSample("auto", bytes, bytes, { autoBase: near, autoCand: drifted });
  assert.equal(driftedReport.ok, false);
  assert.ok(driftedReport.reasons.some((reason) => reason.includes("auto value temperature")));
  assert.equal((await compareSample("auto", bytes, bytes, { autoBase: near, autoCand: { ...near, temperature: 4.25 } })).ok, true);
  const missing = await compareSample("auto", bytes, bytes, { autoBase: near, autoCand: null });
  assert.equal(missing.ok, false);
  assert.ok(missing.reasons.some((reason) => reason.includes("missing on one side")));
  const notFinite = await compareSample("auto", bytes, bytes, { autoBase: { temperature: NaN }, autoCand: near });
  assert.equal(notFinite.ok, false);
  assert.ok(notFinite.reasons.some((reason) => reason.includes("not a finite number")));
});

test("two different embedded profiles fail even when sharp reads both as srgb", async () => {
  const srgb = await sharp(gradient(), RGB_INPUT).withIccProfile("srgb").png().toBuffer();
  const p3 = await sharp(gradient(), RGB_INPUT).withIccProfile("p3").png().toBuffer();
  const report = await compareSample("p3-png", srgb, p3);
  assert.equal(report.file?.colorSpace.baseline.space, "srgb");
  assert.equal(report.file?.colorSpace.candidate.space, "srgb");
  assert.notEqual(report.file?.colorSpace.baseline.profileSha256, report.file?.colorSpace.candidate.profileSha256);
  assert.equal(report.ok, false);
  assert.ok(report.reasons.some((reason) => reason.includes("color space tag differs")));
});

test("JPEG ICC profiles are compared by hash and by presence", async () => {
  const jpegPlain = await sharp(gradient(), RGB_INPUT).jpeg().toBuffer();
  const srgb = await sharp(gradient(), RGB_INPUT).withIccProfile("srgb").jpeg().toBuffer();
  const p3 = await sharp(gradient(), RGB_INPUT).withIccProfile("p3").jpeg().toBuffer();
  const hashReport = await compareSample("p3-jpeg", srgb, p3);
  assert.equal(hashReport.file?.colorSpace.baseline.space, "srgb");
  assert.notEqual(hashReport.file?.colorSpace.baseline.profileSha256, hashReport.file?.colorSpace.candidate.profileSha256);
  assert.equal(hashReport.ok, false);
  assert.ok(hashReport.reasons.some((reason) => reason.includes("color space tag differs")));
  const presenceReport = await compareSample("profile-presence", jpegPlain, srgb);
  assert.equal(presenceReport.ok, false);
  assert.ok(presenceReport.reasons.some((reason) => reason.includes("color space tag differs")));
});

test("an alpha-only variation fails without touching the RGB difference", async () => {
  const rgba = () => { const raw = Buffer.alloc(SIZE * SIZE * 4); const base = gradient(); for (let p = 0; p < SIZE * SIZE; p += 1) base.copy(raw, p * 4, p * 3, p * 3 + 3); return raw; };
  const opaque = rgba();
  for (let p = 0; p < SIZE * SIZE; p += 1) opaque[p * 4 + 3] = 255;
  // Buffer.slice shares memory; the variation must not leak back into the opaque fixture.
  const varied = Buffer.from(opaque);
  for (let p = 0; p < SIZE * SIZE; p += 1) varied[p * 4 + 3] = 128;
  const report = await compareSample("alpha", await sharp(opaque, RGBA_INPUT).png().toBuffer(), await sharp(varied, RGBA_INPUT).png().toBuffer());
  assert.equal(report.pixels?.differentPixels, 0);
  assert.equal(report.pixels?.alphaDifferentPixels, SIZE * SIZE);
  assert.equal(report.ok, false);
  assert.ok(report.reasons.some((reason) => reason.includes("alpha differs on")));
});

test("the CLI runner is wired to the library", async () => {
  const dir = await mkdtemp(join(tmpdir(), "render-golden-"));
  try {
    const baseline = join(dir, "baseline");
    const candidate = join(dir, "candidate");
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(baseline, { recursive: true });
    await mkdir(candidate, { recursive: true });
    const bytes = await png(gradient());
    await writeFile(join(baseline, "case.render.png"), bytes);
    await writeFile(join(candidate, "case.render.png"), bytes);
    const { compareDirectories } = await import("../scripts/retouch-golden/compareRender.mjs");
    const report = await compareDirectories({ baselineDir: baseline, candidateDir: candidate });
    assert.equal(report.ok, true, report.reasons.join("; "));
    assert.deepEqual(report.samples.map((sample) => sample.id), ["case"]);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
