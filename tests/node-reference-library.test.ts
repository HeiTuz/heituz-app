import assert from "node:assert/strict";
import test from "node:test";
import {
  assetReferenceChoices,
  historyReferenceChoices,
  type NodeReferenceChoice,
} from "../ui/src/lib/nodeReferenceLibrary.ts";
import type { HistoryItem } from "../ui/src/lib/api-history.ts";
import type { AssetItem } from "../ui/src/store/storeTypes.ts";

const NUL = String.fromCharCode(0);

function historyItem(overrides: Partial<HistoryItem> & Pick<HistoryItem, "filename">): HistoryItem {
  return {
    url: "/generated/x.png",
    createdAt: 1_760_000_000_000,
    prompt: null,
    quality: null,
    size: null,
    format: "png",
    provider: "test",
    usage: null,
    webSearchCalls: 0,
    ...overrides,
  };
}

function assetItem(overrides: Partial<AssetItem> & Pick<AssetItem, "kind">): AssetItem {
  return {
    id: "asset-1",
    name: "asset one",
    filePath: null,
    folderId: null,
    notes: null,
    metadata: null,
    tags: [],
    createdAt: 1_760_000_000_000,
    updatedAt: 1_760_000_000_000,
    ...overrides,
  };
}

test("history images become one card per image with encoded /generated/ thumbnail", () => {
  const choices = historyReferenceChoices([
    historyItem({ filename: "sub dir/이미지 1.png", thumb: "/generated/thumbs/이미지 1.webp" }),
    historyItem({ filename: "plain.jpeg", mediaType: "image" }),
  ]);
  assert.equal(choices.length, 2);
  assert.deepEqual(choices[0]?.paths, ["sub dir/이미지 1.png"]);
  assert.equal(choices[0]?.id, "sub dir/이미지 1.png");
  assert.equal(choices[0]?.name, "sub dir/이미지 1.png");
  assert.equal(choices[0]?.thumbnail, "/generated/thumbs/" + encodeURIComponent("이미지 1.webp"));
  assert.equal(choices[1]?.thumbnail, "/generated/plain.jpeg");
});

test("history videos, external urls, traversal, and query paths are excluded", () => {
  const choices = historyReferenceChoices([
    historyItem({ filename: "clip.mp4", mediaType: "video" }),
    historyItem({ filename: "https://evil.test/a.png" }),
    historyItem({ filename: "../outside.png" }),
    historyItem({ filename: "/etc/a.png" }),
    historyItem({ filename: "sub" + String.fromCharCode(92) + "win.png" }),
    historyItem({ filename: "./dot.png" }),
    historyItem({ filename: "a/./b.png" }),
    historyItem({ filename: "a.png?width=1" }),
    historyItem({ filename: "b.png#frag" }),
    historyItem({ filename: "bad" + NUL + "name.png" }),
    historyItem({ filename: "keep.webp" }),
  ]);
  assert.deepEqual(choices.map((c: NodeReferenceChoice) => c.id), ["keep.webp"]);
});

test("history duplicates by path list collapse and unsafe thumbs fall back to the filename", () => {
  const choices = historyReferenceChoices([
    historyItem({ filename: "same.png" }),
    historyItem({ filename: "same.png", thumb: "https://cdn.test/thumb.png" }),
  ]);
  assert.equal(choices.length, 1);
  assert.equal(choices[0]?.thumbnail, "/generated/same.png");
});

test("asset image contributes its image filePath once and non-reference kinds are skipped", () => {
  const choices = assetReferenceChoices([
    assetItem({ kind: "image", name: "hero", filePath: "folder/hero.png" }),
    assetItem({ kind: "preset", name: "preset", filePath: "preset.png" }),
    assetItem({ kind: "template", name: "template", filePath: "template.png" }),
    assetItem({ kind: "video", name: "video", filePath: "clip.mp4" }),
    assetItem({ kind: "image", name: "no path", filePath: null }),
    assetItem({ kind: "image", name: "non image bytes", filePath: "notes.txt" }),
  ]);
  assert.equal(choices.length, 1);
  assert.equal(choices[0]?.name, "hero");
  assert.deepEqual(choices[0]?.paths, ["folder/hero.png"]);
  assert.equal(choices[0]?.thumbnail, "/generated/folder/hero.png");
  assert.equal(choices[0]?.elementId, undefined);
});

test("element refs are accepted only as a complete 1-6 valid image set", () => {
  const sixRefs = ["r1.png", "r2.jpg", "r3.jpeg", "r4.webp", "r5.png", "r6.png"];
  const choices = assetReferenceChoices([
    assetItem({ kind: "element", name: "elem A", metadata: { refs: sixRefs } }),
    assetItem({ kind: "element", name: "seven refs stay rejected", metadata: { refs: [...sixRefs, "r7.png"] } }),
    assetItem({ kind: "element", name: "one invalid rejects all", metadata: { refs: ["r1.png", "clip.mp4"] } }),
    assetItem({ kind: "element", name: "empty refs", metadata: { refs: [] } }),
    assetItem({ kind: "element", name: "no metadata" }),
    assetItem({ kind: "element", name: "elem A duplicate", metadata: { refs: sixRefs.slice() } }),
  ]);
  assert.deepEqual(choices.map((c: NodeReferenceChoice) => c.name), ["elem A"]);
  assert.equal(choices[0]?.elementId, "asset-1");
  assert.deepEqual(choices[0]?.paths, sixRefs);
  assert.equal(choices[0]?.thumbnail, "/generated/r1.png");
});
