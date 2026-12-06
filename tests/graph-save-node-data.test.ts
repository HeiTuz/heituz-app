import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeForSave } from "../ui/src/lib/graphSaveNodeData";
import { splitInFlight, splitStateOf } from "../ui/src/lib/splitNode";

/**
 * A node that is working is saved as not working (nothing waits for it after a reload), except a split node: its request is `split`, and the
 * `status` saved beside it must not say "empty" over a result list. The saved node is judged by what a reopened page reads: `split.state` for
 * "is it working" and `status` only for the display word.
 */

const IMAGE = { serverNodeId: null, imageUrl: null, prompt: "" };
const item = (name: string, index: number) => ({ filename: name, url: `/generated/${name}`, role: index === 1 ? "base" : "layer", index });
const layers = (split: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ ...IMAGE, nodeType: "image-layers", status: "pending", pendingRequestId: null, pendingPhase: "submitting", pendingStartedAt: 5, split, ...extra }) as never;
const saved = (data: ReturnType<typeof layers>) => sanitizeForSave(data) as Record<string, unknown> & { split: Record<string, unknown> };

test("a layers node with a request under way keeps the request and is not saved as busy or as empty over its earlier result", () => {
  const earlier = saved(layers({ engine: "kie-layers", state: "running", requestId: "req-1", source: { filename: "up.png" },
    items: [item("a.png", 1), item("b.png", 2)], pick: { filename: "a.png" } }, { serverNodeId: "a", imageUrl: "/generated/a.png" }));
  assert.equal(earlier.status, "ready");
  assert.equal(earlier.pendingPhase, null);
  assert.equal(earlier.pendingStartedAt, null);
  assert.ok(splitInFlight(splitStateOf(earlier as never)), "split.state still says the request is open");
  assert.equal(splitStateOf(earlier as never).requestId, "req-1");
});

test("a layers node whose first request is under way is saved as empty with the request kept", () => {
  const first = saved(layers({ engine: "kie-layers", state: "submitting", requestId: "req-2", source: { filename: "up.png" }, items: [], pick: null }));
  assert.equal(first.status, "empty");
  assert.equal(splitStateOf(first as never).state, "submitting");
  assert.equal(splitStateOf(first as never).requestId, "req-2");
});

test("a segment node copying a cut-out keeps its result's status", () => {
  const hash = "a".repeat(64);
  const segments = saved({ ...IMAGE, nodeType: "image-segment", status: "pending", pendingPhase: "promote", pendingStartedAt: 7,
    split: { engine: "cloud-segment", state: "ready", requestId: null, source: { filename: "up.png" }, sourceHash: hash, pick: null,
      items: [{ filename: `segments/${hash}/0.png`, url: `/generated/segments/${hash}/0.png`, role: "segment", index: 0 }] } } as never);
  assert.equal(segments.status, "ready");
  assert.equal(segments.pendingPhase, null);
});

test("an image node that is working is still saved as empty with its request kept for recovery", () => {
  const image = sanitizeForSave({ ...IMAGE, status: "pending", pendingRequestId: "req-3", pendingPhase: "submitting", pendingStartedAt: 9 } as never);
  assert.equal(image.status, "empty");
  assert.equal(image.pendingRequestId, null);
  assert.equal(image.recoveryRequestId, "req-3");
});

test("a node that is not working is saved as it is", () => {
  const done = saved(layers({ engine: "kie-layers", state: "ready", requestId: "req-4", source: null, items: [item("a.png", 1)], pick: null }, { status: "ready", pendingPhase: null }));
  assert.equal(done.status, "ready");
});
