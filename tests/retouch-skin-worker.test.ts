import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { DetectionResult, Landmark } from "../ui/src/lib/retouch/detectTypes.ts";
import { SEGMENT_CLASSES } from "../ui/src/lib/retouch/detectTypes.ts";
import { BROW_LEFT, BROW_RIGHT, EYE_LEFT, EYE_RIGHT, FACE_OVAL, LIPS_INNER, LIPS_OUTER } from "../ui/src/lib/retouch/skinGeometry.ts";
import { buildSkinBase } from "../ui/src/lib/retouch/skinPack.ts";
import type { RgbaImage } from "../ui/src/lib/retouch/skinSpots.ts";
import { createSkinBaseClient, SkinBaseError, type SkinWorkerLike } from "../ui/src/lib/retouch/skinWorkerClient.ts";
import { createSkinWorkerHandler, transferBuffers } from "../ui/src/lib/retouch/skinWorkerHandler.ts";
import type { SkinWorkerRequest, SkinWorkerResponse } from "../ui/src/lib/retouch/skinWorkerProtocol.ts";

function onRing(points: Landmark[], indices: number[], cx: number, cy: number, rx: number, ry: number) {
  indices.forEach((index, k) => {
    const a = (k / indices.length) * Math.PI * 2;
    points[index] = { x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry, z: 0 };
  });
}

/** One face on a square picture, with a face-skin segmentation of the same oval (enough for the masks to have content). */
function detection(): DetectionResult {
  const points: Landmark[] = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  onRing(points, FACE_OVAL, 0.5, 0.5, 0.2, 0.28);
  onRing(points, EYE_RIGHT, 0.42, 0.42, 0.04, 0.018);
  onRing(points, EYE_LEFT, 0.58, 0.42, 0.04, 0.018);
  onRing(points, BROW_RIGHT, 0.42, 0.37, 0.05, 0.008);
  onRing(points, BROW_LEFT, 0.58, 0.37, 0.05, 0.008);
  onRing(points, LIPS_OUTER, 0.5, 0.66, 0.07, 0.03);
  onRing(points, LIPS_INNER, 0.5, 0.66, 0.05, 0.004);
  const size = 256;
  const classes = SEGMENT_CLASSES.map(() => new Float32Array(size * size));
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const inside = ((x / size - 0.5) / 0.22) ** 2 + ((y / size - 0.5) / 0.3) ** 2 < 1;
    classes[inside ? 3 : 0][y * size + x] = 1;
  }
  return {
    imageId: "skin-worker", original: { width: 1024, height: 1024 }, input: { width: 1024, height: 1024 },
    kinds: ["face", "segmentation"], faces: [points], poses: null, segmentation: { width: size, height: size, classes },
  };
}

function picture(size = 96): RgbaImage {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    data[i * 4] = 200 + (i % 7);
    data[i * 4 + 1] = 150 + (i % 5);
    data[i * 4 + 2] = 130 + (i % 3);
    data[i * 4 + 3] = 255;
  }
  return { data, width: size, height: size };
}

/** An in-memory worker that answers from a real handler, each answer one microtask after the request. Both directions go through structuredClone, as a real postMessage does. */
class LoopbackWorker implements SkinWorkerLike {
  onmessage: SkinWorkerLike["onmessage"] = null;
  onerror: SkinWorkerLike["onerror"] = null;
  terminated = false;
  requests: SkinWorkerRequest[] = [];
  private readonly handle = createSkinWorkerHandler({ post: (response) => { const copy = structuredClone(response); queueMicrotask(() => this.onmessage?.({ data: copy })); } });

  postMessage(message: SkinWorkerRequest): void {
    this.requests.push(message);
    this.handle(structuredClone(message));
  }

  terminate(): void {
    this.terminated = true;
  }
}

/** A worker that never answers on its own: the test sends the answers by hand. */
class HeldWorker implements SkinWorkerLike {
  onmessage: SkinWorkerLike["onmessage"] = null;
  onerror: SkinWorkerLike["onerror"] = null;
  onmessageerror: SkinWorkerLike["onmessageerror"] = null;
  terminated = false;
  requests: SkinWorkerRequest[] = [];

  postMessage(message: SkinWorkerRequest): void {
    this.requests.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  answer(response: SkinWorkerResponse): void {
    this.onmessage?.({ data: response });
  }
}

const sampleBase = (raw: RgbaImage) => buildSkinBase(null, raw, 0, "face");

describe("skin analysis worker", () => {
  it("returns what the synchronous buildSkinBase returns, with the caller's own pixels put back", async () => {
    const raw = picture();
    const face = detection();
    const client = createSkinBaseClient({ createWorker: () => new LoopbackWorker() });
    const viaWorker = await client.build({ detection: face, raw, selected: 0, scope: "face" });
    const direct = buildSkinBase(face, raw, 0, "face");
    assert.ok(direct.masks.faceWidth > 0, "the fixture face is found");
    assert.equal(viaWorker.raw, raw);
    assert.deepEqual(viaWorker, direct);
    const all = await client.build({ detection: face, raw, selected: 0, scope: "all" });
    assert.deepEqual(all, buildSkinBase(face, raw, 0, "all"));
    client.dispose();
  });

  it("runs on one worker for consecutive finished requests and leaves it running", async () => {
    const workers: LoopbackWorker[] = [];
    const client = createSkinBaseClient({ createWorker: () => { const w = new LoopbackWorker(); workers.push(w); return w; } });
    const raw = picture(32);
    await client.build({ detection: null, raw, selected: 0, scope: "face" });
    await client.build({ detection: null, raw, selected: 0, scope: "face" });
    assert.equal(workers.length, 1);
    assert.equal(workers[0].terminated, false);
    assert.deepEqual(workers[0].requests.map((request) => request.id), [1, 2]);
    client.dispose();
    assert.equal(workers[0].terminated, true);
  });

  it("lets only the newest request through: the older one is cancelled, its worker stopped, its late answer ignored", async () => {
    const workers: HeldWorker[] = [];
    const client = createSkinBaseClient({ createWorker: () => { const w = new HeldWorker(); workers.push(w); return w; } });
    const raw = picture(32);
    const older = client.build({ detection: null, raw, selected: 0, scope: "face" });
    const olderOutcome = older.then(() => "resolved", (error: unknown) => (error instanceof SkinBaseError ? error.kind : "other"));
    const newer = client.build({ detection: null, raw, selected: 1, scope: "all" });
    assert.equal(await olderOutcome, "cancelled");
    assert.equal(workers.length, 2, "the cancelled request's worker was replaced");
    assert.equal(workers[0].terminated, true);
    assert.equal(workers[1].terminated, false);
    // A stale answer from the first worker, and one with a wrong id from the second, are both dropped.
    const base = sampleBase(raw);
    const { raw: _raw, ...data } = base;
    void _raw;
    workers[0].answer({ type: "base", id: 1, base: data });
    workers[1].answer({ type: "base", id: 1, base: data });
    let settled = false;
    void newer.then(() => { settled = true; });
    await Promise.resolve();
    assert.equal(settled, false);
    workers[1].answer({ type: "base", id: 2, base: data });
    assert.deepEqual(await newer, base);
  });

  it("cancel() rejects the running request with kind cancelled and does nothing when idle", async () => {
    const workers: HeldWorker[] = [];
    const client = createSkinBaseClient({ createWorker: () => { const w = new HeldWorker(); workers.push(w); return w; } });
    client.cancel();
    assert.equal(workers.length, 0);
    const pending = client.build({ detection: null, raw: picture(32), selected: 0, scope: "face" });
    client.cancel();
    await assert.rejects(pending, (error: unknown) => error instanceof SkinBaseError && error.kind === "cancelled");
    assert.equal(workers[0].terminated, true);
  });

  it("reports a failed analysis and a crashed worker as kind failed, and a disposed client as disposed", async () => {
    const workers: HeldWorker[] = [];
    const client = createSkinBaseClient({ createWorker: () => { const w = new HeldWorker(); workers.push(w); return w; } });
    const raw = picture(32);
    const first = client.build({ detection: null, raw, selected: 0, scope: "face" });
    workers[0].answer({ type: "error", id: 1, message: "bad mask" });
    await assert.rejects(first, (error: unknown) => error instanceof SkinBaseError && error.kind === "failed" && /bad mask/.test(error.message));
    const second = client.build({ detection: null, raw, selected: 0, scope: "face" });
    workers[1].onerror?.({ message: "worker crashed" });
    await assert.rejects(second, (error: unknown) => error instanceof SkinBaseError && error.kind === "failed");
    client.dispose();
    await assert.rejects(client.build({ detection: null, raw, selected: 0, scope: "face" }), (error: unknown) => error instanceof SkinBaseError && error.kind === "disposed");
  });

  it("retires a worker that errors while idle, so the next build starts a fresh one instead of waiting on a dead one", async () => {
    const workers: HeldWorker[] = [];
    const client = createSkinBaseClient({ createWorker: () => { const w = new HeldWorker(); workers.push(w); return w; } });
    const raw = picture(32);
    const first = client.build({ detection: null, raw, selected: 0, scope: "face" });
    const { raw: _raw, ...data } = sampleBase(raw);
    void _raw;
    workers[0].answer({ type: "base", id: 1, base: data });
    await first;
    assert.equal(workers[0].terminated, false, "an idle worker that is healthy stays");
    workers[0].onerror?.({ message: "out of memory" });
    assert.equal(workers[0].terminated, true);
    const next = client.build({ detection: null, raw, selected: 0, scope: "face" });
    assert.equal(workers.length, 2, "build() started a new worker");
    assert.equal(workers[0].requests.length, 1, "nothing was posted to the dead one");
    workers[1].answer({ type: "base", id: 2, base: data });
    assert.deepEqual(await next, sampleBase(raw));
    // A second error event from the retired worker changes nothing.
    workers[0].onerror?.({ message: "late" });
    assert.equal(workers[1].terminated, false);
  });

  it("treats an answer the page cannot deserialize as a failure, running or idle", async () => {
    const workers: HeldWorker[] = [];
    const client = createSkinBaseClient({ createWorker: () => { const w = new HeldWorker(); workers.push(w); return w; } });
    const raw = picture(32);
    const running = client.build({ detection: null, raw, selected: 0, scope: "face" });
    workers[0].onmessageerror?.({});
    await assert.rejects(running, (error: unknown) => error instanceof SkinBaseError && error.kind === "failed");
    assert.equal(workers[0].terminated, true);
    const next = client.build({ detection: null, raw, selected: 0, scope: "face" });
    const { raw: _raw, ...data } = sampleBase(raw);
    void _raw;
    workers[1].answer({ type: "base", id: 2, base: data });
    await next;
    workers[1].onmessageerror?.({});
    assert.equal(workers[1].terminated, true, "idle: retired as well");
    const last = client.build({ detection: null, raw, selected: 0, scope: "face" });
    assert.equal(workers.length, 3, "build() after the idle fault started a new worker");
    client.dispose();
    await assert.rejects(last, (error: unknown) => error instanceof SkinBaseError && error.kind === "disposed");
  });

  it("answers a handler failure with an error message instead of throwing", () => {
    const sent: SkinWorkerResponse[] = [];
    const handle = createSkinWorkerHandler({ post: (response) => sent.push(response), build: () => { throw new Error("no face"); } });
    handle({ type: "build", id: 7, detection: null, raw: picture(8), selected: 0, scope: "face" });
    assert.deepEqual(sent, [{ type: "error", id: 7, message: "no face" }]);
  });

  it("transfers each buffer behind the result once and never the caller's pixels", () => {
    const raw = picture(48);
    const sent: { response: SkinWorkerResponse; transfer: ArrayBuffer[] }[] = [];
    const handle = createSkinWorkerHandler({ post: (response, transfer) => sent.push({ response, transfer }) });
    handle({ type: "build", id: 1, detection: detection(), raw, selected: 0, scope: "face" });
    const [{ response, transfer }] = sent;
    assert.equal(response.type, "base");
    assert.ok(transfer.length > 0);
    assert.equal(new Set(transfer).size, transfer.length);
    assert.ok(!transfer.includes(raw.data.buffer as ArrayBuffer));
    assert.ok(!("raw" in (response as Extract<SkinWorkerResponse, { type: "base" }>).base));
    const shared = new Float32Array(4);
    assert.deepEqual(transferBuffers({ a: shared, b: [shared, { c: new Uint8Array(2) }] }).length, 2);
  });

  it("is started through the literal new Worker(new URL(...)) form that Vite bundles, and the worker entry stays free of page code", () => {
    const accessor = readFileSync("ui/src/lib/retouch/skinBaseWorker.ts", "utf8");
    assert.match(accessor, /new Worker\(new URL\("\.\/skin\.worker\.ts", import\.meta\.url\), \{ type: "module" \}\)/);
    const entry = readFileSync("ui/src/lib/retouch/skin.worker.ts", "utf8");
    assert.doesNotMatch(entry, /renderer|react|document\.|window\./);
  });
});
