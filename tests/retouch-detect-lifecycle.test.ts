import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { DetectorError } from "../ui/src/lib/retouch/detectTypes.ts";
import { blobSource, createHarness } from "./_retouchDetectFixture.ts";

test("a detection that finishes after evict is not written back to the cache", async () => {
  const h = createHarness();
  const gate = h.backend.armGate();
  const inFlight = h.client.detect({ imageId: "a", source: blobSource("a") });
  await gate.started;
  h.client.evict("a");
  gate.release();
  await inFlight;
  await h.client.detect({ imageId: "a", source: blobSource("a") });
  assert.equal(h.backend.runs.length, 2, "the late result of the evicted pixels must not answer the next call");
});

test("evict does not disturb a detection that started after it", async () => {
  const h = createHarness();
  h.client.evict("a");
  await h.client.detect({ imageId: "a", source: blobSource("a") });
  await h.client.detect({ imageId: "a", source: blobSource("a") });
  assert.equal(h.backend.runs.length, 1);
});

test("dispose rejects waiting calls first and terminates the worker only after it acknowledged the dispose", async () => {
  const h = createHarness();
  await h.client.warmUp(["pose"]);
  const worker = h.worker;
  worker.holdRequests();
  const pending = h.client.detect({ imageId: "a", source: blobSource("a") });
  const rejected = assert.rejects(pending, (error: DetectorError) => error.kind === "disposed");
  h.client.dispose();
  await rejected;
  assert.equal(worker.sent.at(-1)?.type, "dispose");
  assert.equal(worker.terminated, false, "terminating right away would cut the dispose message off");
  worker.release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(h.backend.disposed, true);
  assert.equal(worker.terminated, true);
});

test("a worker that never answers the dispose is still terminated after the grace period", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const h = createHarness({ disposeGraceMs: 500 });
    await h.client.warmUp(["pose"]);
    h.worker.holdRequests();
    h.client.dispose();
    assert.equal(h.worker.terminated, false);
    mock.timers.tick(499);
    assert.equal(h.worker.terminated, false);
    mock.timers.tick(1);
    assert.equal(h.worker.terminated, true);
  } finally {
    mock.timers.reset();
  }
});
