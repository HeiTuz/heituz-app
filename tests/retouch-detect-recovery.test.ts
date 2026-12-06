import assert from "node:assert/strict";
import { test } from "node:test";
import { DetectorError } from "../ui/src/lib/retouch/detectTypes.ts";
import { blobSource, createHarness } from "./_retouchDetectFixture.ts";

/** A crashed or unstartable worker must not poison the client: the next call gets a fresh, initialized worker. */

const isWorkerError = (error: DetectorError) => error.kind === "worker";

test("a crash during init rejects the waiting call, and the next call starts a new worker and succeeds", { timeout: 5000 }, async () => {
  const h = createHarness();
  h.holdNextWorker.value = true;
  const created = h.nextWorker();
  const first = h.client.detect({ imageId: "a", source: blobSource("a") });
  const rejected = assert.rejects(first, isWorkerError);
  (await created).crash("failed to start");
  await rejected;
  assert.equal(h.workers[0].terminated, true);

  const retry = await h.client.detect({ imageId: "a", source: blobSource("a") });
  assert.equal(h.workers.length, 2);
  assert.equal(h.workers[1].sent[0].type, "init", "the new worker is initialized before its first request");
  assert.equal(retry.faces?.[0].length, 478);
});

test("a crash after init settles the old call, terminates the dead worker and the next call gets a new one", { timeout: 5000 }, async () => {
  const h = createHarness();
  await h.client.warmUp(["pose"]);
  const gate = h.backend.armGate();
  const old = h.client.detect({ imageId: "a", source: blobSource("a") });
  const rejected = assert.rejects(old, isWorkerError);
  await gate.started;
  h.workers[0].crash("oom");
  await rejected;
  gate.release();
  assert.equal(h.workers[0].terminated, true);

  const next = await h.client.detect({ imageId: "b", source: blobSource("b") });
  assert.equal(h.workers.length, 2);
  assert.equal(next.imageId, "b");
});

test("nothing is posted to a dead worker again, and a late answer from it is ignored", { timeout: 5000 }, async () => {
  const h = createHarness();
  await h.client.warmUp(["pose"]);
  const deadWorker = h.workers[0];
  const sentBefore = deadWorker.sent.length;
  deadWorker.crash("gone");
  await h.client.detect({ imageId: "a", source: blobSource("a") });
  assert.equal(deadWorker.sent.length, sentBefore, "requests went to the replacement");
  assert.equal(h.workers[1].sent.some((message) => message.type === "detect"), true);
  deadWorker.onmessage?.({ data: { type: "ok", id: 1 } }); // must not throw or resolve anything
});

test("a call that was waiting on init when the worker died fails instead of landing on an uninitialized replacement", { timeout: 5000 }, async () => {
  const h = createHarness();
  h.holdNextWorker.value = true;
  const created = h.nextWorker();
  const waiting = h.client.warmUp(["pose"]);
  const rejected = assert.rejects(waiting, isWorkerError);
  (await created).crash("died while starting");
  await rejected;
  assert.equal(h.workers.length, 1, "no replacement is created by the failed call itself");
});

test("createWorker throwing a plain Error becomes a worker DetectorError, and the next call can still succeed", { timeout: 5000 }, async () => {
  const h = createHarness();
  h.createError.value = new Error("Worker is not defined");
  await assert.rejects(h.client.detect({ imageId: "a", source: blobSource("a") }), (error: DetectorError) => {
    return error instanceof DetectorError && error.kind === "worker" && /Worker is not defined/.test(error.message);
  });
  const ok = await h.client.detect({ imageId: "a", source: blobSource("a") });
  assert.equal(ok.imageId, "a");
});
