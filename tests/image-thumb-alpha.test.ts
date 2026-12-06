import test from "node:test";
import { strict as assert } from "node:assert";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { generateImageThumbnail, generateImageThumbnailFromBuffer, thumbPathForImage } from "../lib/imageThumb.ts";

const rawPixels = async (jpeg: Buffer) => {
  const { data, info } = await sharp(jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
};
const luma = (data: Buffer, at: number) => (data[at]! + data[at + 1]! + data[at + 2]!) / 3;

test("a transparent picture's thumbnail shows a checkerboard where it is transparent, not black", async () => {
  const root = await mkdtemp(join(tmpdir(), "imggen2-thumb-alpha-"));
  try {
    const transparent = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const target = join(root, "layer.png");
    await generateImageThumbnailFromBuffer(transparent, target);
    const { data, width, height } = await rawPixels(await readFile(thumbPathForImage(target)));
    const seen = new Set<number>();
    for (let at = 0; at < width * height * 3; at += 3) seen.add(Math.round(luma(data, at) / 16));
    assert.ok(seen.size >= 2, "two checker tones are present");
    for (let at = 0; at < width * height * 3; at += 3) assert.ok(luma(data, at) > 150, "no pixel of a fully transparent picture is dark");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("opaque content keeps its own colour on top of the checkerboard, from a buffer and from a file", async () => {
  const root = await mkdtemp(join(tmpdir(), "imggen2-thumb-alpha-"));
  try {
    // Left half black and opaque, right half transparent.
    const half = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: await sharp({ create: { width: 32, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer(), left: 0, top: 0 }]).png().toBuffer();
    for (const mode of ["buffer", "file"] as const) {
      const target = join(root, `${mode}.png`);
      if (mode === "buffer") await generateImageThumbnailFromBuffer(half, target);
      else { await sharp(half).toFile(target); await generateImageThumbnail(target); }
      const { data, width } = await rawPixels(await readFile(thumbPathForImage(target)));
      const at = (x: number, y: number) => (y * width + x) * 3;
      assert.ok(luma(data, at(4, 4)) < 40, `${mode}: the opaque black stays black`);
      assert.ok(luma(data, at(width - 4, 4)) > 150, `${mode}: the transparent side is light`);
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a picture with no alpha channel is thumbnailed as before", async () => {
  const root = await mkdtemp(join(tmpdir(), "imggen2-thumb-alpha-"));
  try {
    const opaque = await sharp({ create: { width: 64, height: 32, channels: 3, background: { r: 200, g: 20, b: 20 } } }).jpeg().toBuffer();
    const target = join(root, "photo.jpg");
    await generateImageThumbnailFromBuffer(opaque, target);
    const { data, width, height } = await rawPixels(await readFile(thumbPathForImage(target)));
    assert.equal(width, 64);
    assert.equal(height, 32);
    assert.ok(data[0]! > 150 && data[1]! < 80, "the red is kept");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
