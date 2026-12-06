import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cancelAlbumScrollSample,
  finishAlbumScrollSample,
  startAlbumScrollSample,
  summarizeFrameGaps,
} from "./albumScrollProbe.ts";

function buildTimes(gaps: readonly number[], start = 100): number[] {
  const times = [start];
  let cursor = start;
  for (const gap of gaps) {
    cursor += gap;
    times.push(cursor);
  }
  return times;
}

test("summarizeFrameGaps handles empty and single-frame inputs", () => {
  assert.deepEqual(summarizeFrameGaps([]), {
    frameCount: 0,
    medianMs: null,
    p95Ms: null,
    p99Ms: null,
    maxMs: null,
    over33Count: 0,
    over33Ratio: 0,
  });
  assert.deepEqual(summarizeFrameGaps([100]), {
    frameCount: 1,
    medianMs: null,
    p95Ms: null,
    p99Ms: null,
    maxMs: null,
    over33Count: 0,
    over33Ratio: 0,
  });
});

test("summarizeFrameGaps computes steady 60fps intervals", () => {
  const times = buildTimes(Array.from({ length: 60 }, () => 16));
  assert.deepEqual(summarizeFrameGaps(times), {
    frameCount: 61,
    medianMs: 16,
    p95Ms: 16,
    p99Ms: 16,
    maxMs: 16,
    over33Count: 0,
    over33Ratio: 0,
  });
});

test("summarizeFrameGaps sorts intervals and computes p95, p99, median, and over33 metrics", () => {
  const rawGaps = [
    45, ...Array.from({ length: 45 }, () => 16),
    120, 33, ...Array.from({ length: 4 }, () => 20),
    45, ...Array.from({ length: 45 }, () => 16),
    45, 45,
  ];
  assert.equal(rawGaps.length, 100);
  const summary = summarizeFrameGaps(buildTimes(rawGaps));
  assert.deepEqual(summary, {
    frameCount: 101,
    medianMs: 16,
    p95Ms: 33,
    p99Ms: 45,
    maxMs: 120,
    over33Count: 5,
    over33Ratio: 0.05,
  });
  const oddSummary = summarizeFrameGaps([0, 10, 50, 70]);
  assert.equal(oddSummary.frameCount, 4);
  assert.equal(oddSummary.medianMs, 20);
  assert.equal(oddSummary.p95Ms, 40);
  assert.equal(oddSummary.p99Ms, 40);
  assert.equal(oddSummary.maxMs, 40);
  assert.equal(oddSummary.over33Count, 1);
  assert.ok(Math.abs(oddSummary.over33Ratio - 1 / 3) < 1e-12);
});

function mockRaf(t: test.TestContext) {
  const prevEnv = process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT;
  const oldRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
  const oldCancel = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame");
  const queue: Array<(time: number) => void> = [];
  let cancelledId: number | null = null;
  let rafCalls = 0;
  let cancelCalls = 0;
  Object.defineProperty(globalThis, "requestAnimationFrame", {
    configurable: true,
    value: (cb: (time: number) => void) => { rafCalls += 1; queue.push(cb); return 42; },
  });
  Object.defineProperty(globalThis, "cancelAnimationFrame", {
    configurable: true,
    value: (id: number) => { cancelCalls += 1; cancelledId = id; },
  });
  const restore = () => {
    if (oldRaf) Object.defineProperty(globalThis, "requestAnimationFrame", oldRaf);
    else Reflect.deleteProperty(globalThis, "requestAnimationFrame");
    if (oldCancel) Object.defineProperty(globalThis, "cancelAnimationFrame", oldCancel);
    else Reflect.deleteProperty(globalThis, "cancelAnimationFrame");
    if (prevEnv === undefined) delete process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT;
    else process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT = prevEnv;
  };
  const info = t.mock.method(console, "info", () => undefined);
  return { queue, info, counts: () => ({ rafCalls, cancelCalls, cancelledId }), restore };
}

test("albumScrollProbe exports are zero-overhead no-ops when audit env is not 1", (t) => {
  const env = mockRaf(t);
  try {
    for (const mode of [undefined, "0", "true"]) {
      if (mode === undefined) delete process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT;
      else process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT = mode;
      startAlbumScrollSample("grid", 5000);
      finishAlbumScrollSample({ thumbCount: 20, failedThumbCount: 1, run: 1 });
      cancelAlbumScrollSample();
    }
    assert.equal(env.counts().rafCalls, 0);
    assert.equal(env.counts().cancelCalls, 0);
    assert.equal(env.info.mock.calls.length, 0);
  } finally {
    env.restore();
  }
});

test("albumScrollProbe logs HeiTuzAlbumScrollSummary when audit env is 1", (t) => {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const env = mockRaf(t);
  try {
    process.env.EXPO_PUBLIC_HEITUZ_CAPTURE_AUDIT = "1";
    startAlbumScrollSample("sheet", 2500);
    for (const step of [16, 16, 40, 16]) {
      now += step;
      env.queue.shift()?.(now);
    }
    now += 12;
    finishAlbumScrollSample({ thumbCount: 64, failedThumbCount: 2, run: 2 });
    assert.equal(env.counts().cancelledId, 42);
    assert.equal(env.info.mock.calls.length, 1);
    assert.equal(env.info.mock.calls[0].arguments[0], "HeiTuzAlbumScrollSummary");
    assert.deepEqual(JSON.parse(String(env.info.mock.calls[0].arguments[1])), {
      scope: "sheet", photoCount: 2500, dev: false, run: 2, durationMs: 100,
      frameCount: 4, medianMs: 16, p95Ms: 40, p99Ms: 40, maxMs: 40,
      over33Count: 1, over33Ratio: 1 / 3, thumbCount: 64, failedThumbCount: 2,
    });
  } finally {
    env.restore();
  }
});
