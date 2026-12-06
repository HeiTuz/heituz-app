import assert from "node:assert/strict";
import { test } from "node:test";
import {
  photoEditCurrentCandidate, photoEditRecentItems,
} from "../ui/src/lib/photoEditPicker.ts";
import type { GenerateItem } from "../ui/src/types.ts";

/**
 * What the photo-edit picker offers: the recent-results filter and when the "continue with this photo" card shows. Both are
 * plain functions of the history and the current image, so each case is read back as data.
 */

const photo = (name: string, extra: Partial<GenerateItem> = {}): GenerateItem =>
  ({ image: `/generated/${name}`, url: `/generated/${name}`, filename: name, ...extra }) as GenerateItem;

test("recent results keep still images that have a filename, newest first", () => {
  const history = [photo("a.png"), photo("b.jpg"), photo("c.webp")];
  assert.deepEqual(photoEditRecentItems(history).map((item) => item.filename), ["a.png", "b.jpg", "c.webp"]);
});

test("recent results leave out canvas versions, clips of either kind, and results without a filename", () => {
  const history = [
    photo("version.png", { canvasVersion: true }),
    photo("clip-by-type.png", { mediaType: "video" }),
    photo("clip-by-name.mp4"),
    { image: "/generated/nameless.png", url: "/generated/nameless.png" } as GenerateItem,
    photo("kept.png"),
  ];
  assert.deepEqual(photoEditRecentItems(history).map((item) => item.filename), ["kept.png"]);
});

test("the picker keeps every editable library image beyond the former eight-image limit", () => {
  const history = [
    ...Array.from({ length: 3 }, (_, i) => photo(`version-${i}.png`, { canvasVersion: true })),
    ...Array.from({ length: 120 }, (_, i) => photo(`r-${i}.png`)),
  ];
  const recent = photoEditRecentItems(history);
  assert.equal(recent.length, 120);
  assert.equal(recent[0]?.filename, "r-0.png");
  assert.equal(recent.at(-1)?.filename, "r-119.png");
  assert.deepEqual(photoEditRecentItems([]), []);
});

/** The state after the user picked or made `item` in this session (the create screen's mark follows it). */
const shown = (item: GenerateItem | null) => ({ currentImage: item, createResultFilename: item?.filename ?? null });

test("the continue card shows the current photo, and only a still image with a filename", () => {
  const current = photo("now.png");
  assert.equal(photoEditCurrentCandidate(shown(current)), current);
  assert.equal(photoEditCurrentCandidate(shown(null)), null);
  assert.equal(photoEditCurrentCandidate(shown(photo("clip.mp4"))), null);
  assert.equal(photoEditCurrentCandidate(shown(photo("clip.png", { mediaType: "video" }))), null);
  assert.equal(photoEditCurrentCandidate(shown({ image: "/generated/x.png" } as GenerateItem)), null);
});

test("the continue card hides a photo the app restored at launch but the user never picked", () => {
  assert.equal(photoEditCurrentCandidate({ currentImage: photo("restored.png"), createResultFilename: null }), null);
  assert.equal(photoEditCurrentCandidate({ currentImage: photo("restored.png"), createResultFilename: "other.png" }), null);
});

test("the continue card also offers a canvas version: the latest retouch result is a fair photo to carry on with", () => {
  const version = photo("version.png", { canvasVersion: true });
  assert.equal(photoEditCurrentCandidate(shown(version)), version);
});
