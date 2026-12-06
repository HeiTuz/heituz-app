import test from "node:test";
import assert from "node:assert/strict";
import { splitItemsOfSegments } from "../ui/src/lib/splitNode.ts";
import type { SegmentItem } from "../ui/src/lib/segments.ts";

const HASH = "ab".repeat(32);
const cut = (index: number, name: string, areaRatio?: number, file = `segments/${HASH}/${index}.png`): SegmentItem =>
  ({ index, name, file, url: `/generated/${file}`, width: 10, height: 10, ...(areaRatio === undefined ? {} : { areaRatio }) });

// The server now fills each cut-out's `areaRatio` (partial editing measures with it), so the panel's rule that leaves a speck under 0.2% of the picture out
// starts to apply to what a split node keeps. It is the rule the node's own comment names; this holds it, so a later change on either side shows.
test("a split node keeps the cut-outs the panel lists: specks under 0.2% of the picture are left out, an unmeasured share is kept, names group in the order their first listed piece appears", () => {
  const items = [cut(0, "ears", 0.01), cut(1, "nose", 0.0019), cut(2, "ears", 0.002), cut(3, "dust", 0.0005), cut(4, "hair"), cut(5, "nose", 0.05)];
  assert.deepEqual(splitItemsOfSegments(items).map(item => item.index), [0, 2, 4, 5]);
});

test("a split node keeps only cut-outs from the library's own cut-out folder, whatever the share", () => {
  const kept = splitItemsOfSegments([cut(0, "a", 0.5, "elsewhere/0.png"), cut(1, "b", 0.5), cut(2, "c", 0.5, `../segments/${HASH}/2.png`)]);
  assert.deepEqual(kept.map(item => [item.index, item.role, item.url]), [[1, "segment", `/generated/segments/${HASH}/1.png`]]);
});
