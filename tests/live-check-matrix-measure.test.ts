import { describe, it } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { hsvToRgb, tileHue } from "../scripts/live-check/makeFixtures.mjs";
import { K_INITIAL, calibrate, gradeWord, ratioVerdict, requestedSide, tierOf } from "../scripts/live-check/matrixGrade.mjs";
import { analyzeImage, regionMeanDiff, signatureOf } from "../scripts/live-check/matrixImage.mjs";
import { judgeVideo } from "../scripts/live-check/matrixVideoProbe.mjs";

// Rules and measurements on synthetic images and numbers: no server, no network.
type Rgba = [number, number, number, number?];
async function drawn(width: number, height: number, pixel: (x: number, y: number) => Rgba, format: "png" | "jpeg" | "webp" = "png") {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a = 255] = pixel(x, y);
      data.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  return sharp(data, { raw: { width, height, channels: 4 } })[format]().toBuffer();
}
const solid = (width: number, height: number, rgb: [number, number, number] = [200, 200, 200], format: "png" | "jpeg" | "webp" = "png") => drawn(width, height, () => rgb, format);
describe("grading rules (2.1, 2.2)", () => {
  it("reads the aspect ratio error against the 2% / 6% bounds and tells a rotation from a miss", () => {
    assert.equal(ratioVerdict([100, 100], 102, 100).word, "pass", "exactly 2% still passes");
    assert.equal(ratioVerdict([16, 9], 1824, 1026).word, "pass");
    assert.equal(ratioVerdict([100, 100], 105, 100).word, "approx");
    assert.equal(ratioVerdict([9, 16], 1824, 1026).word, "rotated");
    assert.equal(ratioVerdict([1, 1], 1024, 1536).word, "mismatch");
    assert.equal(ratioVerdict([3, 2], 1024, 1024).word, "mismatch");
    const v = ratioVerdict([16, 9], 1920, 1080);
    assert.deepEqual([v.longSide, Math.round(v.e * 1000)], [1920, 0]);
  });

  it("grades by the normalized side so a lane factor keeps 1k presets out of 2k, and only a step down is below the request", () => {
    const s = Math.sqrt(2234 * 1254); // a 1824x1024 request that came back 1.225 times larger
    assert.equal(tierOf(s), "2k", "without k the 1k preset reads as 2k");
    assert.equal(gradeWord("1k", s), "grade-up");
    assert.equal(gradeWord("1k", s / K_INITIAL.gpt), "grade-match");
    assert.equal(gradeWord("4k", 2048), "grade-down");
    assert.equal(gradeWord("2k", 2449.9), "grade-match");
    assert.equal(tierOf(2450), "4k");
    assert.equal(gradeWord("1.5k", 1700), null, "a tier this table does not know is not graded");
  });

  it("measures k from the calibration row and flags a move over 3% from the start value", () => {
    const nominal = requestedSide({ body: { size: "1824x1024" } });
    assert.ok(Math.abs(nominal - 1366.7) < 0.1);
    const near = calibrate("gpt", nominal * K_INITIAL.gpt * 1.01, nominal);
    assert.equal(near.drifted, false);
    assert.equal(calibrate("gpt", nominal * K_INITIAL.gpt * 1.05, nominal).drifted, true);
    assert.equal(requestedSide({ body: { size: "grok:16:9:1k" } }), 1024);
    assert.equal(calibrate("grok", 1024, 1024).k, 1);
    assert.equal(requestedSide({ body: { size: "auto" } }), null);
  });

  it("judges a video against its expectation: aspect (several allowed), duration +-0.5 s, short side +-5%, and notes a 21:9 result", () => {
    const info = { width: 480, height: 480, duration: 1.3, hasAudio: false };
    assert.equal(judgeVideo({ aspect: "1:1", durationSec: 1, shortSide: 480 }, info).ok, true);
    assert.equal(judgeVideo({ shortSide: 480 }, { ...info, width: 504, height: 504 }).ok, true, "exactly 5% still passes");
    assert.deepEqual(judgeVideo({ durationSec: 1 }, { ...info, duration: 1.6 }).words, ["video-duration-mismatch"]);
    assert.deepEqual(judgeVideo({ shortSide: 480 }, { ...info, width: 510, height: 510 }).words, ["video-shortSide-mismatch"], "over 5%");
    assert.equal(judgeVideo({ aspectOneOf: ["1:1(입력 비율 우선)", "16:9(필드 추종)"] }, { ...info, width: 854, height: 480 }).ok, true);
    const wide = judgeVideo({ aspect: "21:9(필드 추종)" }, { width: 1120, height: 480, duration: 5, hasAudio: true });
    assert.deepEqual([wide.ok, wide.words], [true, ["ratio-21-9"]]);
  });
});

describe("pixel measurements on synthetic images (2.3)", () => {
  it("reads the format from the first bytes", async () => {
    assert.equal(signatureOf(await solid(8, 8)), "png");
    assert.equal(signatureOf(await solid(8, 8, [9, 9, 9], "jpeg")), "jpeg");
    assert.equal(signatureOf(await solid(8, 8, [9, 9, 9], "webp")), "webp");
    assert.equal(signatureOf(Buffer.from("RIFFxxxxWAVE")), null);
    assert.equal(signatureOf(Buffer.alloc(2)), null);
  });

  it("separates opaque, partly transparent and transparent results by the share of alpha < 16", async () => {
    const half = await analyzeImage(await drawn(100, 100, (x) => [10, 10, 10, x < 50 ? 0 : 255]));
    assert.deepEqual([half.alphaState, Math.round(half.alphaShare * 100)], ["transparent", 50]);
    const corner = await analyzeImage(await drawn(100, 100, (x, y) => [10, 10, 10, x < 20 && y < 10 ? 15 : 255]));
    assert.equal(corner.alphaState, "partial", "2% transparent is below the 5% line");
    const flat = await analyzeImage(await drawn(100, 100, () => [10, 10, 10, 255]));
    assert.deepEqual([flat.alphaState, flat.hasAlpha], ["opaque", true], "an alpha channel with no transparent pixel is opaque");
    const noAlpha = await analyzeImage(await sharp({ create: { width: 10, height: 10, channels: 3, background: "#123456" } }).jpeg().toBuffer());
    assert.deepEqual([noAlpha.alphaState, noAlpha.hasAlpha], ["opaque", false]);
  });

  it("counts red against blue pixels at saturation 0.4 or more and ignores grey", async () => {
    const mostlyRed = await analyzeImage(await drawn(100, 10, (x) => (x < 60 ? [220, 20, 20] : x < 90 ? [20, 40, 220] : [128, 128, 128])));
    assert.ok(mostlyRed.red > mostlyRed.blue && mostlyRed.blue > 0);
    const mostlyBlue = await analyzeImage(await drawn(100, 10, (x) => (x < 60 ? [20, 40, 220] : [220, 20, 20])));
    assert.ok(mostlyBlue.blue > mostlyBlue.red);
    const grey = await analyzeImage(await solid(20, 20, [120, 125, 122]));
    assert.deepEqual([grey.red, grey.blue], [0, 0]);
  });

  it("counts the reference tile hues (+-8 degrees) that cover at least 0.5% of the pixels", async () => {
    const hues = [1, 2, 3, 4].map(tileHue); // 0, 22.5, 45, 67.5
    const band = (x: number): Rgba => {
      if (x < 30) return hsvToRgb(hues[0]!, 0.95, 0.92) as Rgba;
      if (x < 60) return hsvToRgb(hues[1]!, 0.95, 0.92) as Rgba;
      if (x < 99) return [128, 128, 128];
      return hsvToRgb(hues[2]!, 0.95, 0.92) as Rgba; // one column of 100: 1%
    };
    const result = await analyzeImage(await drawn(100, 20, band), { tileHues: hues });
    assert.deepEqual(result.colorBins.counts.map((n: number) => n > 0), [true, true, true, false]);
    assert.equal(result.colorBins.used, 3);
    const faint = await analyzeImage(await drawn(1000, 10, (x) => (x === 0 ? (hsvToRgb(hues[3]!, 0.95, 0.92) as Rgba) : [128, 128, 128])), { tileHues: hues });
    assert.equal(faint.colorBins.used, 0, "0.1% is under the 0.5% line");
  });

  it("measures the mean difference only over the pixels the mask leaves alone", async () => {
    const source = await drawn(64, 64, (x, y) => [x * 3, y * 3, 100]);
    const mask = await drawn(64, 64, (x, y) => [0, 0, 0, (x - 32) ** 2 + (y - 32) ** 2 < 16 * 16 ? 0 : 255]);
    const insideOnly = await drawn(64, 64, (x, y) => ((x - 32) ** 2 + (y - 32) ** 2 < 16 * 16 ? [255, 0, 255] : [x * 3, y * 3, 100]));
    assert.equal((await regionMeanDiff(insideOnly, source, mask))?.mean, 0);
    const everywhere = await drawn(64, 64, (x, y) => [x * 3 + 20, y * 3 + 20, 120]);
    assert.ok(Math.abs((await regionMeanDiff(everywhere, source, mask))!.mean - 20) < 0.5);
    assert.equal(await regionMeanDiff(source, source, await drawn(64, 64, () => [0, 0, 0, 0])), null, "a mask that protects nothing has no outside");
  });
});

