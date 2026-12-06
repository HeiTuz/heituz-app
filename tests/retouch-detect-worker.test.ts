import assert from "node:assert/strict";
import { test } from "node:test";
import { DetectorError } from "../ui/src/lib/retouch/detectTypes.ts";
import { blobSource, createHarness } from "./_retouchDetectFixture.ts";

/**
 * The worker message contract, run end to end with a fake detector injected behind the real handler and the real client.
 * Nothing here loads MediaPipe; the real models are exercised by the offline-preview browser run (see retouch-progress-r2.md).
 */

test("a detect call shrinks to the 2048px limit, runs the asked kinds once and returns normalized results", async () => {
  const h = createHarness();
  const result = await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["face", "pose"] });
  assert.deepEqual(h.decoded, [{ maxEdge: 2048, closed: true }]);
  assert.deepEqual(h.backend.runs, [{ kinds: ["face", "pose"], input: { width: 2048, height: 1536 } }]);
  assert.deepEqual(result.original, { width: 4096, height: 3072 });
  assert.deepEqual(result.input, { width: 2048, height: 1536 });
  assert.equal(result.faces?.[0].length, 478);
  assert.equal(result.poses?.[0].length, 33);
  assert.equal(result.segmentation, null);
});

test("the shrink limit is configurable and sent to the worker before the first request", async () => {
  const h = createHarness();
  await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["pose"] });
  assert.equal(h.worker.sent[0].type, "init");
  assert.equal(h.worker.sent[0].type === "init" && h.worker.sent[0].maxEdge, 2048);
  assert.equal(h.worker.sent[0].type === "init" && h.worker.sent[0].assetBase, "/retouch/");
});

test("mask buffers travel as transferables instead of being copied", async () => {
  const h = createHarness();
  await h.client.detect({ imageId: "a", source: blobSource("a"), kinds: ["segmentation"] });
  const lastTransfer = h.transfers.at(-1) ?? [];
  assert.equal(lastTransfer.length, 6);
  assert.ok(lastTransfer.every((buffer) => buffer.byteLength === 256 * 256 * 4));
});

test("the decoded bitmap is closed even when the detector throws", async () => {
  const h = createHarness();
  h.backend.failWith = new DetectorError("detect", "boom");
  await assert.rejects(h.client.detect({ imageId: "a", source: blobSource("a") }), (error: DetectorError) => error.kind === "detect" && /boom/.test(error.message));
  assert.equal(h.decoded[0].closed, true);
});

test("errors keep their kind: model load, decode, and unsupported environments", async () => {
  const model = createHarness();
  model.backend.failWith = new DetectorError("model-load", "face_landmarker.task 404");
  await assert.rejects(model.client.warmUp(["face"]), (error: DetectorError) => error.kind === "model-load");

  const decode = createHarness();
  decode.decodeError.value = new Error("not an image");
  await assert.rejects(decode.client.detect({ imageId: "x", source: blobSource("x") }), (error: DetectorError) => error.kind === "decode");

  const unsupported = createHarness();
  unsupported.support.value = { supported: false, reason: "webgl2" };
  await assert.rejects(unsupported.client.warmUp(), (error: DetectorError) => error.kind === "unsupported" && /webgl2/.test(error.message));
  assert.equal(unsupported.backend.warmUps.length, 0);
});

test("warmUp loads only the models that were asked for", async () => {
  const h = createHarness();
  await h.client.warmUp(["pose"]);
  assert.deepEqual(h.backend.warmUps, [["pose"]]);
});

test("a worker crash rejects everything in flight with kind 'worker'", async () => {
  const h = createHarness();
  await h.client.warmUp(["pose"]);
  const gate = h.backend.armGate();
  const pending = h.client.detect({ imageId: "a", source: blobSource("a") });
  const assertion = assert.rejects(pending, (error: DetectorError) => error.kind === "worker");
  await gate.started;
  h.worker.crash("script error");
  await assertion;
  gate.release();
});

test("dispose terminates the worker, rejects waiting calls and refuses new ones", async () => {
  const h = createHarness();
  await h.client.warmUp(["pose"]);
  const gate = h.backend.armGate();
  const pending = h.client.detect({ imageId: "a", source: blobSource("a") });
  const assertion = assert.rejects(pending, (error: DetectorError) => error.kind === "disposed");
  await gate.started;
  h.client.dispose();
  await assertion;
  gate.release();
  assert.equal(h.worker.terminated, true);
  await assert.rejects(h.client.detect({ imageId: "b", source: blobSource("b") }), (error: DetectorError) => error.kind === "disposed");
});
