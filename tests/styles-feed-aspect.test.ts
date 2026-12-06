import assert from "node:assert/strict";
import { test } from "node:test";
import { feedPhotoStyle, styleRatioOfSize, styleSizeForRatio } from "../ui/src/lib/photoStyles.ts";

test("a feed look keeps its supported aspect in the studio default and outgoing size (#32)", () => {
  for (const [aspect, size] of [
    ["1:1", "1024x1024"], ["3:2", "1536x1024"], ["2:3", "1024x1536"],
    ["4:3", "1360x1024"], ["3:4", "1024x1360"],
    ["16:9", "1824x1024"], ["9:16", "1024x1824"],
  ] as const) {
    const look = feedPhotoStyle({ id: "look", title: "Look", family: "portrait", cover: "/look.webp", prompt: "a look", aspect });
    const ratio = styleRatioOfSize(look.size);
    assert.equal(ratio, aspect);
    assert.equal(styleSizeForRatio(ratio, look.size), size);
    assert.equal(styleSizeForRatio(ratio, "grok:1:1:2k"), `grok:${aspect}:2k`);
  }
});
