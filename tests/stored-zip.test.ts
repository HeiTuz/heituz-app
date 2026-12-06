import { test } from "node:test";
import assert from "node:assert/strict";
import { storedZip } from "../ui/src/lib/storedZip.ts";

test("stored ZIP keeps bytes and the standard CRC32 without recompressing", () => {
  const bytes = new TextEncoder().encode("123456789"), zip = storedZip([{ name: "result.png", bytes }]);
  const view = new DataView(zip.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint16(8, true), 0);
  assert.equal(view.getUint32(14, true), 0xcbf43926);
  const start = 30 + view.getUint16(26, true);
  assert.deepEqual(zip.slice(start, start + bytes.length), bytes);
  const end = zip.length - 22, directory = view.getUint32(end + 16, true);
  assert.equal(view.getUint16(end + 10, true), 1);
  assert.equal(view.getUint32(directory, true), 0x02014b50);
  assert.equal(view.getUint32(directory + 42, true), 0);
});

test("eight UTF-8 image names remain eight independent archive entries", () => {
  const zip = storedZip(Array.from({ length: 8 }, (_, i) => ({ name: `결과-${i}.png`, bytes: new Uint8Array([i, 1, 2]) })));
  const view = new DataView(zip.buffer), end = zip.length - 22;
  assert.equal(view.getUint16(end + 10, true), 8);
  let cursor = view.getUint32(end + 16, true);
  for (let i = 0; i < 8; i++) {
    const length = view.getUint16(cursor + 28, true), offset = view.getUint32(cursor + 42, true);
    assert.equal(new TextDecoder().decode(zip.slice(cursor + 46, cursor + 46 + length)), `결과-${i}.png`);
    assert.equal(view.getUint16(cursor + 8, true) & 0x800, 0x800);
    assert.equal(zip[offset + 30 + length], i);
    cursor += 46 + length;
  }
  assert.equal(cursor, end);
});
