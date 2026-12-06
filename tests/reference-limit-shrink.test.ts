import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { shrinkReferenceToLimit } from "../lib/referenceLimitShrink.ts";

/**
 * A reference photo that is over the reference limit is shrunk deterministically, before anything is sent: the same bytes
 * and the same budget always give the same image, and a photo that already fits is handed back untouched. The JPEG quality
 * stays at 90 and up and the long edge at 2048 or under, because the photos are face-identity references.
 *
 * The images here are made inside the test with a seeded PRNG and sharp: nothing is random between runs.
 */

/** A fixed PRNG (a plain LCG), so the same seed always makes the same photo. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** A smooth gradient with a little seeded noise: what a photo of a face compresses like, without depending on a real file. */
async function noisyGradient(width: number, height: number, amplitude: number, seed: number, compressionLevel = 6): Promise<Buffer> {
  const random = prng(seed);
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 3;
      raw[offset] = (x / width) * 255 + (random() * 2 - 1) * amplitude;
      raw[offset + 1] = (y / height) * 255 + (random() * 2 - 1) * amplitude;
      raw[offset + 2] = 128 + (random() * 2 - 1) * amplitude;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png({ compressionLevel }).toBuffer();
}

test("a reference inside the limit is returned as it is, with shrunk false", async () => {
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#336699" } }).png().toBuffer();
  const b64 = png.toString("base64");
  const result = await shrinkReferenceToLimit(b64, b64.length);
  assert.equal(result.shrunk, false);
  assert.equal(result.b64, b64, "not one character changes");
  // Even a budget above the input never re-encodes it.
  const roomy = await shrinkReferenceToLimit(b64, b64.length + 1_000);
  assert.equal(roomy.shrunk, false);
  assert.equal(roomy.b64, b64);
});

test("an oversized photo becomes a JPEG within the budget, and the same input always gives the same bytes", async () => {
  const png = await noisyGradient(1024, 1024, 3, 5, 0);
  const b64 = png.toString("base64");
  const maxB64Bytes = 150_000;
  assert.ok(b64.length > maxB64Bytes, `${b64.length} should be over the budget`);

  const result = await shrinkReferenceToLimit(b64, maxB64Bytes);
  assert.equal(result.shrunk, true);
  assert.ok(result.b64.length <= maxB64Bytes, `${result.b64.length} should fit ${maxB64Bytes}`);
  const meta = await sharp(Buffer.from(result.b64, "base64")).metadata();
  assert.equal(meta.format, "jpeg");
  assert.ok(Math.max(meta.width ?? 0, meta.height ?? 0) <= 2048, "the long edge is capped at 2048");

  // A second call with the same input answers from the cache; another budget goes through the compression again and must land
  // on the same image, so the result is the input's, not the cache's.
  const again = await shrinkReferenceToLimit(b64, maxB64Bytes);
  assert.equal(again.b64, result.b64);
  const freshBudget = await shrinkReferenceToLimit(b64, maxB64Bytes + 10_000);
  assert.equal(freshBudget.shrunk, true);
  assert.equal(freshBudget.b64, result.b64, "the same input and a budget the same ladder step fits gives the same image");
});

test("bytes that are not an image are refused with a 400 INVALID_REFERENCE_IMAGE", async () => {
  const b64 = Buffer.from("this is not an image at all").toString("base64");
  await assert.rejects(shrinkReferenceToLimit(b64, 10),
    (error: { code?: string; status?: number }) => error.code === "INVALID_REFERENCE_IMAGE" && error.status === 400);
});

test("a budget no image can meet is refused with REF_TOO_LARGE", async () => {
  const png = await noisyGradient(256, 256, 8, 9, 0);
  await assert.rejects(shrinkReferenceToLimit(png.toString("base64"), 50),
    (error: { code?: string; status?: number }) => error.code === "REF_TOO_LARGE" && error.status === 400);
});
