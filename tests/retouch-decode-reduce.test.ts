import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeInWorker, type DecodeDeps } from "../ui/src/lib/retouch/decodeInWorker.ts";
import { DetectorError } from "../ui/src/lib/retouch/detectTypes.ts";
import { jpeg, png } from "./_retouchImageFixture.ts";

interface Call { options?: ImageBitmapOptions }

function fakeDeps(sizeOf: (options?: ImageBitmapOptions) => { width: number; height: number }) {
  const calls: Call[] = [];
  const closed: number[] = [];
  const deps: DecodeDeps = {
    async createBitmap(_source, options) {
      calls.push({ options });
      const size = sizeOf(options);
      return { ...size, close: () => closed.push(calls.length) } as unknown as ImageBitmap;
    },
  };
  return { deps, calls, closed };
}

const blobOf = (bytes: Uint8Array) => new Blob([bytes as BlobPart]);
const resized = (o?: ImageBitmapOptions) => (o ? { width: o.resizeWidth!, height: o.resizeHeight! } : { width: 6000, height: 4000 });

test("a large image is decoded once, straight to the small size, and original comes from the header", async () => {
  const { deps, calls } = fakeDeps(resized);
  const image = await decodeInWorker(blobOf(png(6000, 4000)), 1536, 1 << 26, deps);
  assert.deepEqual(image.original, { width: 6000, height: 4000 });
  assert.deepEqual(image.input, { width: 1536, height: 1024 });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]!.options, { resizeWidth: 1536, resizeHeight: 1024, resizeQuality: "high" });
});

test("an image already within the limit is decoded whole without a resize", async () => {
  const { deps, calls } = fakeDeps(() => ({ width: 800, height: 600 }));
  const image = await decodeInWorker(blobOf(png(800, 600)), 1536, 1 << 26, deps);
  assert.deepEqual(image.original, { width: 800, height: 600 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.options, undefined);
});

test("an unreadable header falls back to decoding the whole image and shrinking it", async () => {
  const { deps, calls } = fakeDeps(resized);
  const image = await decodeInWorker(blobOf(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])), 1536, 1 << 26, deps);
  assert.deepEqual(image.original, { width: 6000, height: 4000 });
  assert.deepEqual(image.input, { width: 1536, height: 1024 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.options, undefined);
});

test("a reduced decode that disagrees with the header is closed and the full path is used", async () => {
  const { deps, calls, closed } = fakeDeps((o) => (o ? { width: 10, height: 10 } : { width: 6000, height: 4000 }));
  const image = await decodeInWorker(blobOf(png(6000, 4000)), 1536, 1 << 26, deps);
  assert.equal(closed.length >= 1, true);
  assert.equal(calls.length >= 2, true);
  assert.deepEqual(image.original, { width: 6000, height: 4000 });
});

test("a failing reduced decode falls back to the full path", async () => {
  let n = 0;
  const deps: DecodeDeps = {
    async createBitmap(_s, options) {
      n += 1;
      if (options && n === 1) throw new Error("resize unsupported");
      return { ...resized(options), close() {} } as unknown as ImageBitmap;
    },
  };
  const image = await decodeInWorker(blobOf(png(6000, 4000)), 1536, 1 << 26, deps);
  assert.deepEqual(image.original, { width: 6000, height: 4000 });
});

test("a JPEG rotated by EXIF reports and requests the rotated size", async () => {
  const { deps, calls } = fakeDeps(resized);
  const image = await decodeInWorker(blobOf(jpeg(6000, 4000, { orientation: 6, pad: 64000 })), 1500, 1 << 26, deps);
  assert.deepEqual(image.original, { width: 4000, height: 6000 });
  assert.deepEqual(image.input, { width: 1000, height: 1500 });
  assert.deepEqual([calls[0]!.options?.resizeWidth, calls[0]!.options?.resizeHeight], [1000, 1500]);
});

test("a blob over the limit is refused before any decode", async () => {
  const { deps, calls } = fakeDeps(resized);
  await assert.rejects(decodeInWorker(blobOf(png(10, 10)), 1536, 8, deps), (e: unknown) => e instanceof DetectorError && e.kind === "decode");
  assert.equal(calls.length, 0);
});
