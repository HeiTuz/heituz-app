import assert from "node:assert/strict";
import test from "node:test";
import { SegmentsSession, groupSegments, type SegmentView } from "../ui/src/lib/segments.ts";

const ready: SegmentView = { state: "ready", items: [
  { index: 7, name: "cat", file: "segments/hash/7.png", url: "/generated/segments/hash/7.png", width: 30, height: 40 },
] };

function onState(session: SegmentsSession, filename: string, state: SegmentView["state"]) {
  return new Promise<SegmentView>(resolve => {
    const stop = session.subscribe(() => {
      if (session.snapshot(filename).state === state) { stop(); resolve(session.snapshot(filename)); }
    });
  });
}

test("browsing old images reads state without submitting; explicit start submits only that filename", async t => {
  const session = new SegmentsSession(), posts: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      return Response.json(ready);
    }
    return Response.json({ state: "none", items: [] });
  });
  await session.observe("old/folder.png");
  await session.observe("other.png");
  assert.deepEqual(posts, []);
  await session.start("old/folder.png");
  assert.deepEqual(posts, [{ filename: "old/folder.png" }]);
  assert.equal(session.snapshot("old/folder.png").state, "ready");
  assert.equal(session.snapshot("other.png").state, "none");
});

test("a completed create generation is only read, however often it is recorded or observed; the press on \"split image\" is the one submit", { timeout: 3000 }, async t => {
  const session = new SegmentsSession(), posts: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push(String(init.body)); return Response.json(ready); }
    return Response.json({ state: "none", items: [] });
  });
  session.recordGeneration({ image: "/generated/new.png", filename: "new.png" });
  session.recordGeneration({ image: "/generated/new.png", filename: "new.png" });
  assert.deepEqual(posts, []);
  await session.observe("new.png");
  await session.observe("new.png");
  session.recordGeneration({ image: "/generated/new.png", filename: "new.png" });
  assert.deepEqual(posts, [], "a result on show waits for the press: nothing is sent");
  assert.equal(session.snapshot("new.png").state, "none");
  await session.start("new.png");
  assert.deepEqual(posts, [JSON.stringify({ filename: "new.png" })]);
});

test("late responses stay with their source when another image is being observed", async t => {
  const session = new SegmentsSession();
  let release: (response: Response) => void = () => { throw new Error("request not started"); };
  const held = new Promise<Response>(resolve => { release = resolve; });
  t.mock.method(globalThis, "fetch", (url: string) =>
    url.includes("first.png") ? held : Promise.resolve(Response.json({ state: "signedOut", items: [] })));
  const first = session.observe("first.png");
  await session.observe("second.png");
  release(Response.json(ready));
  await first;
  assert.deepEqual(session.snapshot("first.png"), ready);
  assert.equal(session.snapshot("second.png").state, "signedOut");
});

test("running state polls with GET and failure requires an explicit retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const session = new SegmentsSession();
  let posts = 0, reads = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts += 1;
      return Response.json(posts === 1 ? { state: "running", items: [] } : ready);
    }
    reads += 1;
    return Response.json(reads === 1 ? { state: "none", items: [] }
      : { state: "failed", code: "CLOUD_SEGMENT_RATE_LIMITED", items: [] });
  });
  await session.start("retry.png");
  const failed = onState(session, "retry.png", "failed");
  t.mock.timers.tick(1500);
  await failed;
  t.mock.timers.tick(60_000);
  assert.equal(posts, 1);
  assert.equal(reads, 2);
  await session.start("retry.png");
  assert.equal(session.snapshot("retry.png").state, "ready");
  assert.equal(posts, 2);
});

test("signed-out auto attempt and cached results never upload", { timeout: 3000 }, async t => {
  const session = new SegmentsSession(), methods: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    methods.push(init?.method ?? "GET");
    return Response.json(url.includes("cached.png") ? ready : { state: "signedOut", items: [] });
  });
  const signedOut = onState(session, "signed.png", "signedOut");
  session.recordGeneration({ image: "", filename: "signed.png" });
  await session.observe("signed.png");
  await signedOut;
  const cached = onState(session, "cached.png", "ready");
  session.recordGeneration({ image: "", filename: "cached.png" });
  await session.observe("cached.png");
  await cached;
  assert.deepEqual(methods, ["GET", "GET"]);
});

test("groups provider names while retaining non-contiguous indexes and filtering measured tiny areas", () => {
  const first = ready.items[0];
  assert.ok(first);
  const groups = groupSegments([
    first, { ...first, index: 19, areaRatio: 0.002 }, { ...first, index: 21, areaRatio: 0.00199 },
    { ...first, index: 80, name: "tree" },
  ]);
  assert.deepEqual(groups.map(group => [group.name, group.segments.map(item => item.index)]),
    [["cat", [7, 19]], ["tree", [80]]]);
});

test("concurrent explicit starts share one POST even while the initial read is held", async t => {
  const session = new SegmentsSession();
  let release: (response: Response) => void = () => { throw new Error("request not started"); };
  const held = new Promise<Response>(resolve => { release = resolve; });
  let posts = 0;
  t.mock.method(globalThis, "fetch", (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return held;
    posts += 1;
    return Promise.resolve(Response.json(ready));
  });
  const one = session.start("same.png"), two = session.start("same.png");
  release(Response.json({ state: "none", items: [] }));
  await Promise.all([one, two]);
  assert.equal(posts, 1);
});

test("an authentication failure during segmentation becomes a signed-out prompt", async t => {
  const session = new SegmentsSession();
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => Response.json(
    init?.method === "POST" ? { state: "failed", items: [], code: "CLOUD_SESSION_REQUIRED" }
      : { state: "none", items: [] },
  ));
  await session.start("expired.png");
  assert.equal(session.snapshot("expired.png").state, "signedOut");
});

test("photo edit observes even a recorded generation without auto-start, then explicit start submits", async t => {
  const session = new SegmentsSession(), posts: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      return Response.json(ready);
    }
    return Response.json({ state: "none", items: [] });
  });
  session.recordGeneration({ image: "/generated/personal.png", filename: "personal.png" });
  await session.observe("personal.png", false);
  await session.observe("personal.png", false);
  assert.equal(session.snapshot("personal.png").state, "none");
  assert.deepEqual(posts, []);
  await session.start("personal.png");
  assert.equal(session.snapshot("personal.png").state, "ready");
  assert.deepEqual(posts, [{ filename: "personal.png" }]);
});
