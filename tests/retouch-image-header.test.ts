import assert from "node:assert/strict";
import { test } from "node:test";
import { orientedSize, readImageHeader } from "../ui/src/lib/retouch/imageHeader.ts";
import { jpeg, png, webp } from "./_retouchImageFixture.ts";

test("PNG IHDR gives the size", () => {
  assert.deepEqual(readImageHeader(png(4032, 3024)), { width: 4032, height: 3024 });
});

test("the three WebP flavours give the size", () => {
  for (const kind of ["VP8X", "VP8L", "VP8 "] as const) assert.deepEqual(readImageHeader(webp(kind, 5000, 3334)), { width: 5000, height: 3334 }, kind);
});

test("a JPEG gives the size from SOFn and a plain one has no orientation", () => {
  assert.deepEqual(readImageHeader(jpeg(6000, 4000)), { width: 6000, height: 4000 });
});

test("a JPEG with a large metadata segment ahead of the frame header is still read", () => {
  const bytes = jpeg(6000, 4000, { pad: 64000, orientation: 6 });
  assert.ok(bytes.length > 64000);
  assert.deepEqual(readImageHeader(bytes), { width: 6000, height: 4000, orientation: 6 });
});

test("EXIF orientation is read in both byte orders; orientations 5-8 swap the decoded size", () => {
  for (const little of [true, false]) {
    const header = readImageHeader(jpeg(300, 200, { orientation: 8, little }));
    assert.equal(header?.orientation, 8);
    assert.deepEqual(orientedSize(header!), { width: 200, height: 300 });
  }
  assert.deepEqual(orientedSize(readImageHeader(jpeg(300, 200, { orientation: 3 }))!), { width: 300, height: 200 });
});

test("headers cut short, other formats and empty input give null", () => {
  const cases: Uint8Array[] = [
    png(10, 10).subarray(0, 20),
    jpeg(10, 10).subarray(0, 8),
    jpeg(10, 10, { pad: 5000 }).subarray(0, 3000),
    webp("VP8X", 10, 10).subarray(0, 20),
    new Uint8Array(0),
    new TextEncoder().encode("GIF89a\u0001\u0000\u0001\u0000        "),
  ];
  for (const bytes of cases) assert.equal(readImageHeader(bytes), null);
});

test("zero dimensions are refused", () => {
  assert.equal(readImageHeader(png(0, 10)), null);
});
