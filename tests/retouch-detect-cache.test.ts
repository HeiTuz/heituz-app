import assert from "node:assert/strict";
import { test } from "node:test";
import { DetectorError } from "../ui/src/lib/retouch/detectTypes.ts";
import { blobSource, createHarness } from "./_retouchDetectFixture.ts";

/** Detection runs once per image id. These tests count what actually reached the (fake) detector. */

test("the second detect for the same image id never reaches the worker", async () => {
  const h = createHarness();
  const first = await h.client.detect({ imageId: "a", source: blobSource("a") });
  const second = await h.client.detect({ imageId: "a", source: blobSource("a") });
  assert.equal(h.backend.runs.length, 1);
  assert.equal(second, first);
});

test("two simultaneous calls for one image share a single detection", async () => {
  const h = createHarness();
  const gate = h.backend.armGate();
  const one = h.client.detect({ imageId: "a", source: blobSource("a") });
  const two = h.client.detect({ imageId: "a", source: blobSource("a") });
  await gate.started;
  gate.release();
  const [a, b] = await Promise.all([one, two]);
  assert.equal(h.backend.runs.length, 1);
  assert.equal(a, b);
});

test("the default request covers face, pose and masks, so a narrower later request is a cache hit", async () => {
  const h = createHarness();
  await h.client.detect({ imageId: "a", source: blobSource("a") });
  assert.deepEqual(h.backend.runs[0].kinds, ["face", "pose", "segmentation"]);
  const narrow = await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["pose"] });
  assert.equal(h.backend.runs.length, 1);
  assert.equal(narrow.poses?.[0].length, 33);
});

test("a later request for a kind that was skipped runs only the missing kind and merges it", async () => {
  const h = createHarness();
  const first = await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["pose"] });
  assert.equal(first.faces, null);
  const merged = await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["pose", "face"] });
  assert.deepEqual(h.backend.runs.map((run) => run.kinds), [["pose"], ["face"]]);
  assert.equal(merged.poses?.[0].length, 33);
  assert.equal(merged.faces?.[0].length, 478);
  assert.deepEqual([...merged.kinds].sort(), ["face", "pose"]);
});

test("a failed detection is not cached, so the next call tries again", async () => {
  const h = createHarness();
  h.backend.failWith = new DetectorError("detect", "first try fails");
  await assert.rejects(h.client.detect({ imageId: "a", source: blobSource("a") }));
  h.backend.failWith = null;
  const ok = await h.client.detect({ imageId: "a", source: blobSource("a") });
  assert.equal(h.decoded.length, 2, "the failed call decoded once and the retry decoded again");
  assert.equal(h.backend.runs.length, 1);
  assert.equal(ok.faces?.length, 1);
});

test("the cache is least-recently-used and bounded", async () => {
  const h = createHarness({ cacheSize: 2 });
  await h.client.detect({ imageId: "a", source: blobSource("a") });
  await h.client.detect({ imageId: "b", source: blobSource("b") });
  await h.client.detect({ imageId: "a", source: blobSource("a") });
  await h.client.detect({ imageId: "c", source: blobSource("c") });
  assert.equal(h.backend.runs.length, 3);
  await h.client.detect({ imageId: "a", source: blobSource("a") });
  assert.equal(h.backend.runs.length, 3, "a was touched last before c, so it survived");
  await h.client.detect({ imageId: "b", source: blobSource("b") });
  assert.equal(h.backend.runs.length, 4, "b was the least recently used and was dropped");
});

test("evict forgets one image and the next call detects again", async () => {
  const h = createHarness();
  await h.client.detect({ imageId: "a", source: blobSource("a") });
  h.client.evict("a");
  await h.client.detect({ imageId: "a", source: blobSource("a") });
  assert.equal(h.backend.runs.length, 2);
});

test("different image ids are independent", async () => {
  const h = createHarness();
  await h.client.detect({ imageId: "a", source: blobSource("a") });
  await h.client.detect({ imageId: "b", source: blobSource("b") });
  assert.equal(h.backend.runs.length, 2);
});

test("a cached result is read-only, so one caller cannot corrupt what the next caller gets", async () => {
  const h = createHarness();
  const result = await h.client.detect({ imageId: "a", source: blobSource("a") });
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.faces) && Object.isFrozen(result.faces![0]) && Object.isFrozen(result.faces![0][0]));
  assert.ok(Object.isFrozen(result.poses![0]));
  assert.ok(Object.isFrozen(result.segmentation) && Object.isFrozen(result.segmentation!.classes));
  assert.throws(() => { (result.faces![0][0] as { x: number }).x = 2; }, TypeError);
});
