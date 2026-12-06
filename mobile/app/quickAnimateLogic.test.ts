import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildQuickAnimateInput, canStartQuick, consumeMedia, isMp4, isVideoPath, parsePending, QUICK_ANIMATE_BUTTON,
  quickAttemptId, quickButtonLabel, quickJobsReducer, shouldAutoQuote, type QuickJob, type QuickQuote,
} from "./quickAnimateLogic.ts";
import { flowReducer, initialFlowState, type CloudReceipt, type WorkItem } from "./firstFlow.ts";

const quote: QuickQuote = { credits: 4, before: 10, quoteId: "q1", attempt: "a1", input: null };
const receipt: CloudReceipt = { jobId: "j", quoteId: "q1", quotedCredits: 4, chargedCredits: 4, balanceBefore: 10, balanceAfter: 6 };

test("input is the exact Grok Imagine 1.5 (6s 720p) quick-animate product", () => {
  const input = buildQuickAnimateInput("QUJD");
  assert.deepEqual(input, { kind: "video", modelId: "grok-imagine-lite", preset: "quick-animate", durationSeconds: 6,
    resolution: "720p", images: [{ b64: "QUJD" }] });
  assert.equal(QUICK_ANIMATE_BUTTON, "4 크레딧으로 퀵 애니메이트 만들기");
});

test("mp4 detection needs ftyp at bytes 4..8", () => {
  const ok = Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  assert.equal(isMp4(ok), true);
  assert.equal(isMp4(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])), false);
  assert.equal(isMp4(Uint8Array.from([0, 0, 0, 24, 0x66, 0x74])), false);
});

test("attempt ids are stable, valid and change with the attempt number", () => {
  const first = quickAttemptId("cloud-job:1/x", 0);
  assert.equal(first, quickAttemptId("cloud-job:1/x", 0));
  assert.notEqual(first, quickAttemptId("cloud-job:1/x", 1));
  assert.notEqual(first, quickAttemptId("cloud-job:1/y", 0));
  assert.match(first, /^[A-Za-z0-9_-]{1,128}$/);
  assert.match(quickAttemptId("é".repeat(300), 3), /^[A-Za-z0-9_-]{1,128}$/);
});

test("opening only quotes; charging needs an explicit start from a ready quote", () => {
  assert.equal(shouldAutoQuote(undefined, false), true);
  assert.equal(shouldAutoQuote(undefined, true), false);
  assert.equal(shouldAutoQuote({ phase: "quoting" }, false), false);
  assert.equal(canStartQuick(undefined, 99), false);
  assert.equal(canStartQuick({ phase: "quoting" }, 99), false);
  assert.equal(canStartQuick({ phase: "ready", quote }, 3), false);
  assert.equal(canStartQuick({ phase: "ready", quote }, 4), true);
  assert.equal(canStartQuick({ phase: "running", quote }, 99), false);
});

test("a timed-out job is re-checked with the same attempt, a released one needs a new quote", () => {
  const wait = quickJobsReducer({}, { type: "failed", itemId: "i", kind: "run", keepAttempt: true, error: "e" });
  assert.equal(canStartQuick(wait.i, 0), true);
  assert.match(quickButtonLabel(wait.i), /추가 차감 없음/);
  const ended = quickJobsReducer({}, { type: "failed", itemId: "i", kind: "run", keepAttempt: false, error: "e" });
  assert.equal(canStartQuick(ended.i, 99), false);
  assert.equal(quickButtonLabel(ended.i), QUICK_ANIMATE_BUTTON);
});

test("job reducer keeps a running job when a new quote request arrives and drops done jobs", () => {
  let jobs = quickJobsReducer({}, { type: "quoting", itemId: "i" });
  jobs = quickJobsReducer(jobs, { type: "ready", itemId: "i", quote });
  jobs = quickJobsReducer(jobs, { type: "running", itemId: "i", quote });
  const again = quickJobsReducer(jobs, { type: "quoting", itemId: "i" });
  assert.equal(again.i.phase, "running");
  const done: QuickJob | undefined = quickJobsReducer(jobs, { type: "done", itemId: "i" }).i;
  assert.equal(done, undefined);
});

test("video paths bypass the photo converter", async () => {
  const seen: string[] = [];
  const photo = async (path: string) => { seen.push("photo:" + path); return true; };
  const raw = async (path: string) => { seen.push("raw:" + path); return true; };
  await consumeMedia("file:///edits/1-2.mp4", photo, raw);
  await consumeMedia("file:///edits/1-2.png", photo, raw);
  assert.deepEqual(seen, ["raw:file:///edits/1-2.mp4", "photo:file:///edits/1-2.png"]);
  assert.equal(isVideoPath("/a/b.MP4"), true);
  assert.equal(isVideoPath("/a/b.png"), false);
});

test("pending attempts parse defensively", () => {
  assert.deepEqual(parsePending('{"a":"qa-x-1","b":3,"c":"bad id"}'), { a: "qa-x-1" });
  assert.deepEqual(parsePending("not json"), {});
  assert.deepEqual(parsePending("[1]"), {});
});

test("saveQuickAnimate keeps the PNG path and ignores a second video", () => {
  const item: WorkItem = { id: "w", sourceId: "w", path: "file:///edits/1-1.png", trial: true };
  const state = { ...initialFlowState, items: [item] };
  const saved = flowReducer(state, { type: "saveQuickAnimate", itemId: "w", videoPath: "file:///edits/1-2.mp4", receipt });
  assert.equal(saved.items[0].path, "file:///edits/1-1.png");
  assert.equal(saved.items[0].videoPath, "file:///edits/1-2.mp4");
  assert.deepEqual(saved.items[0].videoReceipt, receipt);
  const second = flowReducer(saved, { type: "saveQuickAnimate", itemId: "w", videoPath: "file:///edits/9-9.mp4", receipt });
  assert.equal(second, saved);
  assert.equal(flowReducer(state, { type: "saveQuickAnimate", itemId: "none", videoPath: "x", receipt }), state);
});
