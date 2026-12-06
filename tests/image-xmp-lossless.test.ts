import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { injectXmpLossless } from "../lib/imageXmpInject.ts";
import {
  embedImageMetadata,
  embedImageMetadataLossless,
  readEmbeddedImageMetadata,
} from "../lib/imageMetadataStore.ts";
import { createLocalImport } from "../lib/localImportStore.ts";
import { saveNode } from "../lib/nodeStore.ts";
import type { RuntimeContext } from "../lib/runtimeContext.ts";

// Deterministic PRNG (mulberry32) — no Math.random anywhere in this file.
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 16)) >>> 0) / 4294967296;
  };
}

function gradientRaw(width: number, height: number, seed: number): Buffer {
  const rand = mulberry32(seed);
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      raw[i] = Math.min(255, Math.floor((x / width) * 255 + (rand() - 0.5) * 6));
      raw[i + 1] = Math.min(255, Math.floor((y / height) * 255 + (rand() - 0.5) * 6));
      raw[i + 2] = Math.min(255, Math.floor(((x + y) / (width + height)) * 255 + (rand() - 0.5) * 6));
    }
  }
  return raw;
}

async function bigPng(): Promise<Buffer> {
  const width = 1536;
  const height = 2048;
  const raw = gradientRaw(width, height, 20260616);
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();
}

const meta = {
  schema: "imggen2.generation.v1",
  app: "imggen2",
  kind: "imported",
  canvasVersion: false,
  format: "png",
};

for (const format of ["jpeg", "webp"] as const) {
  it(`saving a ${format} node adds metadata without recompressing its pixels`, async () => {
    const source = await sharp(gradientRaw(256, 192, 42), { raw: { width: 256, height: 192, channels: 3 } })
      .toFormat(format, { quality: 97 }).toBuffer();
    const dir = await mkdtemp(join(tmpdir(), "imggen2-node-lossless-"));
    try {
      const result = await saveNode(dir, { nodeId: "n_lossless", ext: format, b64: source.toString("base64"),
        generatedDir: dir, meta: { prompt: "pixel-preserving node result", format } });
      const saved = await readFile(join(dir, result.filename));
      assert.ok((await decoded(saved)).equals(await decoded(source)), "saved node pixels differ from the provider image");
      assert.equal((await readEmbeddedImageMetadata(saved)).metadata.prompt, "pixel-preserving node result");
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
}

async function decoded(buffer: Buffer): Promise<Buffer> {
  return sharp(buffer).raw().toBuffer();
}

describe("lossless XMP injection", () => {
  it("reproduces the re-encode growth of the old embed path on a large PNG", async () => {
    const original = await bigPng();
    const reencoded = await embedImageMetadata(original, "png", meta, { version: "test" });
    assert.ok(
      reencoded.buffer.length > original.length * 1.1,
      `expected re-encode to grow the PNG: ${original.length} -> ${reencoded.buffer.length}`,
    );
  });

  it("keeps a large PNG within 10% of the original size and pixel-identical", async () => {
    const original = await bigPng();
    const injected = await embedImageMetadataLossless(original, "png", meta, { version: "test" });
    assert.equal(injected.embedded, true);
    assert.ok(
      injected.buffer.length <= original.length * 1.1,
      `injected PNG grew too much: ${original.length} -> ${injected.buffer.length}`,
    );
    assert.deepEqual(await decoded(injected.buffer), await decoded(original));
    const read = await readEmbeddedImageMetadata(injected.buffer);
    assert.equal(read.source, "xmp");
    assert.equal(read.metadata.kind, "imported");
  });

  it("createLocalImport stores a pixel-identical copy that reads back as imported", async () => {
    const original = await bigPng();
    const dir = await mkdtemp(join(tmpdir(), "imggen2-import-store-"));
    const ctx = {
      config: { storage: { generatedDir: dir } },
      packageVersion: "test",
    } as unknown as RuntimeContext;
    try {
      const item = await createLocalImport(ctx, { buffer: original, originalFilename: "photo.png" });
      const stored = await readFile(join(dir, item.filename));
      assert.ok(stored.length <= original.length * 1.1, "stored copy grew too much");
      assert.deepEqual(await decoded(stored), await decoded(original));
      const read = await readEmbeddedImageMetadata(stored);
      assert.equal(read.metadata.kind, "imported");
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it("re-injecting into a PNG that already carries XMP keeps exactly one XMP with the new value", async () => {
    const source = await bigPng();
    const onceEmbedded = await embedImageMetadataLossless(source, "png", { ...meta, kind: "classic" }, { version: "v1" });
    const twiceEmbedded = await embedImageMetadataLossless(onceEmbedded.buffer, "png", { ...meta, kind: "imported" }, { version: "v2" });
    let count = 0;
    let pos = 8;
    while (pos + 8 <= twiceEmbedded.buffer.length) {
      const len = twiceEmbedded.buffer.readUInt32BE(pos);
      const type = twiceEmbedded.buffer.subarray(pos + 4, pos + 8).toString("latin1");
      if (type === "iTXt" && twiceEmbedded.buffer.subarray(pos + 8).toString("latin1").startsWith("XML:com.adobe.xmp")) count++;
      pos += 12 + len;
      if (type === "IEND") break;
    }
    assert.equal(count, 1);
    const read = await readEmbeddedImageMetadata(twiceEmbedded.buffer);
    assert.equal(read.metadata.version, "v2");
    assert.equal(read.metadata.kind, "imported");
  });

  it("JPEG: removing the XMP segment restores the original bytes and pixels stay identical", async () => {
    const width = 320;
    const height = 240;
    const raw = gradientRaw(width, height, 42);
    const original = await sharp(raw, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 85 })
      .toBuffer();
    const injected = await embedImageMetadataLossless(original, "jpeg", { ...meta, format: "jpeg" }, { version: "test" });
    assert.equal(injected.embedded, true);

    // Strip the APP1 XMP segment and compare with the original.
    const stripped = stripJpegXmp(injected.buffer);
    assert.ok(stripped, "XMP segment found");
    assert.deepEqual(stripped, original);
    assert.deepEqual(await decoded(injected.buffer), await decoded(original));

    const read = await readEmbeddedImageMetadata(injected.buffer);
    assert.equal(read.source, "xmp");
    assert.equal(read.metadata.format, "jpeg");
    assert.equal(read.metadata.kind, "imported");
  });

  it("JPEG: density, ICC profile and Exif survive the lossless embed", async () => {
    const width = 64;
    const height = 64;
    const raw = gradientRaw(width, height, 7);
    const original = await sharp(raw, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 90 })
      .withMetadata({ density: 300 })
      .toBuffer();
    const before = await sharp(original).metadata();
    assert.equal(before.density, 300, "the fixture carries a density");
    assert.ok(before.icc && before.exif, "the fixture carries an ICC profile and Exif");
    const injected = await embedImageMetadataLossless(original, "jpeg", { ...meta, format: "jpeg" }, { version: "test" });
    assert.ok(injectXmpLossless(original, "jpeg", "<x/>"), "the container injection handled it, not the re-encode fallback");
    const after = await sharp(injected.buffer).metadata();
    assert.equal(after.density, 300);
    assert.deepEqual(after.icc, before.icc);
    assert.deepEqual(after.exif, before.exif);
    assert.deepEqual(await decoded(injected.buffer), await decoded(original));
  });

  it("keeps lossy WebP pixel-identical and readable", async () => {
    const width = 64;
    const height = 48;
    const raw = gradientRaw(width, height, 11);
    const original = await sharp(raw, { raw: { width, height, channels: 3 } })
      .webp({ quality: 80 })
      .toBuffer();
    assert.ok(injectXmpLossless(original, "webp", "<x/>"), "the container injection handled it, not the re-encode fallback");
    const injected = await embedImageMetadataLossless(original, "webp", { ...meta, format: "webp" }, { version: "test" });
    assert.equal(injected.embedded, true);
    assert.deepEqual(await decoded(injected.buffer), await decoded(original));
    const read = await readEmbeddedImageMetadata(injected.buffer);
    assert.equal(read.source, "xmp");
    assert.equal(read.metadata.format, "webp");
  });

  it("keeps lossless-alpha WebP pixel-identical and readable", async () => {
    const width = 48;
    const height = 32;
    const rand = mulberry32(13);
    const raw = Buffer.alloc(width * height * 4);
    for (let i = 0; i < raw.length; i += 4) {
      raw[i] = Math.floor(rand() * 256);
      raw[i + 1] = Math.floor(rand() * 256);
      raw[i + 2] = Math.floor(rand() * 256);
      raw[i + 3] = Math.floor(rand() * 256);
    }
    const original = await sharp(raw, { raw: { width, height, channels: 4 } })
      .webp({ lossless: true })
      .toBuffer();
    assert.ok(injectXmpLossless(original, "webp", "<x/>"), "the container injection handled it, not the re-encode fallback");
    const injected = await embedImageMetadataLossless(original, "webp", { ...meta, format: "webp" }, { version: "test" });
    assert.equal(injected.embedded, true);
    assert.deepEqual(await decoded(injected.buffer), await decoded(original));
    const read = await readEmbeddedImageMetadata(injected.buffer);
    assert.equal(read.source, "xmp");
  });

  it("keeps WebP with a pre-existing XMP (VP8X) readable after re-injection", async () => {
    const width = 32;
    const height = 32;
    const raw = gradientRaw(width, height, 21);
    const original = await sharp(raw, { raw: { width, height, channels: 3 } })
      .webp({ quality: 90 })
      .withXmp("<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"/></rdf:RDF></x:xmpmeta>")
      .toBuffer();
    assert.ok(injectXmpLossless(original, "webp", "<x/>"), "the container injection handled it, not the re-encode fallback");
    const injected = await embedImageMetadataLossless(original, "webp", { ...meta, format: "webp" }, { version: "test" });
    assert.equal(injected.embedded, true);
    assert.deepEqual(await decoded(injected.buffer), await decoded(original));
    const read = await readEmbeddedImageMetadata(injected.buffer);
    assert.equal(read.source, "xmp");
    assert.equal(read.metadata.version, "test");
  });

  it("PNG: every other chunk is copied as it is, and the new XMP chunk has a valid CRC before the first IDAT", async () => {
    const width = 96;
    const height = 64;
    const raw = gradientRaw(width, height, 5);
    const original = await sharp(raw, { raw: { width, height, channels: 3 } })
      .png({ compressionLevel: 9 })
      .withMetadata({ density: 300 })
      .toBuffer();
    const injected = injectXmpLossless(original, "png", "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"/>");
    assert.ok(injected, "the container injection handled it");
    const before = pngChunks(original);
    const after = pngChunks(injected);
    assert.deepEqual(after.filter((chunk) => !isXmpChunk(chunk)).map((chunk) => chunk.raw.toString("hex")), before.map((chunk) => chunk.raw.toString("hex")));
    const xmpAt = after.findIndex(isXmpChunk);
    assert.ok(xmpAt >= 0 && xmpAt < after.findIndex((chunk) => chunk.type === "IDAT"), "the XMP chunk sits before the image data");
    const chunk = after[xmpAt]!;
    assert.equal(chunk.raw.readUInt32BE(chunk.raw.length - 4), crc32(chunk.raw.subarray(4, chunk.raw.length - 4)), "the CRC covers type and data");
  });

  it("PNG: an interlaced palette image keeps its pixels", async () => {
    const width = 40;
    const height = 30;
    const raw = gradientRaw(width, height, 9);
    const original = await sharp(raw, { raw: { width, height, channels: 3 } })
      .png({ palette: true, colours: 16, progressive: true })
      .toBuffer();
    const injected = await embedImageMetadataLossless(original, "png", meta, { version: "test" });
    assert.ok(injectXmpLossless(original, "png", "<x/>"), "the container injection handled it");
    assert.deepEqual(await decoded(injected.buffer), await decoded(original));
    assert.equal((await sharp(injected.buffer).metadata()).isPalette, true);
  });

  it("returns null without throwing on broken inputs", () => {
    const xmp = "<x:xmpmeta/>";
    assert.equal(injectXmpLossless(Buffer.from("truncated"), "png", xmp), null);
    assert.equal(injectXmpLossless(Buffer.from("not an image at all"), "jpeg", xmp), null);
    assert.equal(injectXmpLossless(Buffer.from("RIFF"), "webp", xmp), null);
    assert.equal(injectXmpLossless(Buffer.alloc(0), "png", xmp), null);
  });
});

function stripJpegXmp(buffer: Buffer): Buffer | null {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  const parts: Buffer[] = [buffer.subarray(0, 2)];
  let pos = 2;
  while (pos + 4 <= buffer.length) {
    if (buffer[pos] !== 0xff) return null;
    const marker = buffer[pos + 1];
    const segLen = buffer.readUInt16BE(pos + 2);
    const segEnd = pos + 2 + segLen;
    if (segEnd > buffer.length) return null;
    const payload = buffer.subarray(pos + 4, segEnd);
    const isXmp = marker === 0xe1 && payload.toString("latin1").startsWith("http://ns.adobe.com/xap/1.0/\0");
    if (!isXmp) parts.push(buffer.subarray(pos, segEnd));
    pos = segEnd;
    if (marker === 0xda) break;
  }
  parts.push(buffer.subarray(pos));
  return Buffer.concat(parts);
}

interface TestPngChunk { type: string; data: Buffer; raw: Buffer }

function pngChunks(buffer: Buffer): TestPngChunk[] {
  const chunks: TestPngChunk[] = [];
  let pos = 8;
  while (pos + 12 <= buffer.length) {
    const len = buffer.readUInt32BE(pos);
    chunks.push({ type: buffer.subarray(pos + 4, pos + 8).toString("latin1"), data: buffer.subarray(pos + 8, pos + 8 + len), raw: buffer.subarray(pos, pos + 12 + len) });
    pos += 12 + len;
  }
  return chunks;
}

const isXmpChunk = (chunk: TestPngChunk): boolean => chunk.type === "iTXt" && chunk.data.toString("latin1").startsWith("XML:com.adobe.xmp\0");
