import assert from "node:assert/strict";
import { test } from "node:test";
import { prefetchCovers, watchCover, watchFeed, type FeedFetchResponse } from "./presetFeedCore";
import { FEED_ADDRESS, THUMB_ADDRESS, feedOf, image, item, json, sample, setup, started, stalledBody, webp } from "./presetFeedTestKit";

test("화면이 꺼지면 진행 중인 피드 요청과 본문을 중단하고 보고도 실패 기록도 남기지 않는다", async () => {
  // Given
  const { routes, calls, raw, files } = setup();
  const stalled = stalledBody();
  const begun = started();
  let requestSignal: AbortSignal | undefined;
  routes.set(FEED_ADDRESS, (init) => { requestSignal = init.signal; begun.mark(); return stalled.response; });
  const reports: unknown[] = [];
  const stop = watchFeed(raw, false, (snapshot) => reports.push(snapshot));
  await begun.reached;
  // When
  stop();
  await stalled.cancelled;
  // Then
  assert.equal(requestSignal?.aborted, true);
  assert.deepEqual(reports, []);
  assert.equal(files.size, 0);
  routes.set(FEED_ADDRESS, () => json(sample()));
  const next = await raw.load(false, new AbortController().signal);
  assert.equal(next.status, "ready");
  assert.equal(calls.length, 2);
});

test("응답 전의 피드 요청도 중단되고 aborted로 끝난다", async () => {
  // Given
  const { routes, raw } = setup();
  const begun = started();
  let requestSignal: AbortSignal | undefined;
  routes.set(FEED_ADDRESS, (init) => { requestSignal = init.signal; begun.mark(); return new Promise<FeedFetchResponse>(() => undefined); });
  const caller = new AbortController();
  const pending = raw.load(false, caller.signal);
  const rejected = assert.rejects(pending, { code: "aborted" });
  await begun.reached;
  // When
  caller.abort();
  // Then
  await rejected;
  assert.equal(requestSignal?.aborted, true);
});

test("미리 중단된 신호는 요청을 보내지 않는다", async () => {
  // Given
  const { routes, calls, raw } = setup();
  routes.set(FEED_ADDRESS, () => json(sample()));
  const caller = new AbortController();
  caller.abort();
  // Then
  await assert.rejects(raw.load(false, caller.signal), { code: "aborted" });
  assert.equal(calls.length, 0);
});

test("같은 요청을 기다리는 호출이 남아 있으면 한 쪽이 중단해도 요청은 계속되고, 모두 중단하면 멈춘다", async () => {
  // Given
  const shared = setup();
  const begun = started();
  let release = () => {};
  let sharedSignal: AbortSignal | undefined;
  shared.routes.set(FEED_ADDRESS, (init) => {
    sharedSignal = init.signal;
    begun.mark();
    return new Promise<FeedFetchResponse>((resolve) => { release = () => resolve(json(sample())); });
  });
  const first = new AbortController();
  const second = new AbortController();
  const firstLoad = shared.raw.load(false, first.signal);
  const secondLoad = shared.raw.load(false, second.signal);
  const firstRejected = assert.rejects(firstLoad, { code: "aborted" });
  await begun.reached;
  // When
  first.abort();
  await firstRejected;
  // Then
  assert.equal(sharedSignal?.aborted, false);
  release();
  assert.equal((await secondLoad).status, "ready");
  assert.equal(shared.calls.length, 1);
  // Given
  const both = setup();
  const bothBegun = started();
  let bothSignal: AbortSignal | undefined;
  both.routes.set(FEED_ADDRESS, (init) => { bothSignal = init.signal; bothBegun.mark(); return new Promise<FeedFetchResponse>(() => undefined); });
  const a = new AbortController();
  const b = new AbortController();
  const aRejected = assert.rejects(both.raw.load(false, a.signal), { code: "aborted" });
  const bRejected = assert.rejects(both.raw.load(false, b.signal), { code: "aborted" });
  await bothBegun.reached;
  // When
  a.abort();
  b.abort();
  // Then
  await Promise.all([aRejected, bRejected]);
  assert.equal(bothSignal?.aborted, true);
});

test("화면이 꺼지면 진행 중인 표지 요청을 중단하고 실패로 세지 않아 곧바로 다시 받을 수 있다", async () => {
  // Given
  const { routes, calls, raw, session, files } = setup();
  routes.set(FEED_ADDRESS, () => json(sample()));
  await session.load(false);
  const stalled = stalledBody();
  const begun = started();
  let requestSignal: AbortSignal | undefined;
  routes.set(THUMB_ADDRESS + "a.webp", (init) => { requestSignal = init.signal; begun.mark(); return stalled.response; });
  const reports: string[] = [];
  const stop = watchCover(raw, "thumbs/a.webp", (uri) => reports.push(uri));
  await begun.reached;
  // When
  stop();
  await stalled.cancelled;
  // Then
  assert.equal(requestSignal?.aborted, true);
  assert.deepEqual(reports, []);
  assert.equal(files.has("thumbs/a.webp"), false);
  routes.set(THUMB_ADDRESS + "a.webp", () => image(webp()));
  assert.equal(await session.cover("thumbs/a.webp"), "file:///cache/preset-feed/thumbs/a.webp");
  assert.equal(calls.length, 3);
});

test("미리 받기는 동시 한도 중 2개까지만 쓰고 나머지 자리는 보이는 카드가 가져간다", async () => {
  // Given
  const { routes, raw } = setup();
  const names = Array.from({ length: 8 }, (_unused, n) => `p${n}`);
  routes.set(FEED_ADDRESS, () => json(feedOf(names.map((name) => item(name, { cover: `thumbs/${name}.webp`, images: [`thumbs/${name}.webp`] })))));
  await raw.load(false, new AbortController().signal);
  const order: string[] = [];
  const gates: Array<() => void> = [];
  names.forEach((name) => routes.set(THUMB_ADDRESS + name + ".webp", async () => {
    order.push(name);
    await new Promise<void>((resolve) => gates.push(resolve));
    return image(webp());
  }));
  const stop = prefetchCovers(raw, names.slice(0, 6).map((name) => `thumbs/${name}.webp`));
  // When
  const shownCards = names.slice(6).map((name) => raw.cover(`thumbs/${name}.webp`, new AbortController().signal));
  await new Promise<void>((resolve) => setImmediate(resolve));
  // Then: 2 warm-ups were already running, the two shown covers took the other slots
  assert.deepEqual(order.slice(2).sort(), ["p6", "p7"]);
  stop();
  gates.splice(0).forEach((open) => open());
  await Promise.all(shownCards);
});

test("받고 있던 미리 받기를 카드가 이어받은 뒤 미리 받기를 끊어도 같은 표지를 한 번만 받는다", async () => {
  // Given
  const { routes, raw } = setup();
  routes.set(FEED_ADDRESS, () => json(feedOf([item("a", { cover: "thumbs/a.webp", images: ["thumbs/a.webp"] })])));
  await raw.load(false, new AbortController().signal);
  let fetches = 0;
  let open = () => undefined as void;
  routes.set(THUMB_ADDRESS + "a.webp", async () => {
    fetches += 1;
    await new Promise<void>((resolve) => { open = resolve; });
    return image(webp());
  });
  const stop = prefetchCovers(raw, ["thumbs/a.webp"]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  // When
  const card = raw.cover("thumbs/a.webp", new AbortController().signal);
  stop();
  await new Promise<void>((resolve) => setImmediate(resolve));
  open();
  // Then
  assert.ok(await card);
  assert.equal(fetches, 1);
});

test("미리 받기가 실패해도 나중에 그 표지를 보여 주는 카드는 곧바로 다시 시도한다", async () => {
  // Given
  const { routes, raw } = setup();
  routes.set(FEED_ADDRESS, () => json(feedOf([item("a", { cover: "thumbs/a.webp", images: ["thumbs/a.webp"] })])));
  await raw.load(false, new AbortController().signal);
  routes.set(THUMB_ADDRESS + "a.webp", () => Promise.reject(new TypeError("offline")));
  const stop = prefetchCovers(raw, ["thumbs/a.webp"]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  stop();
  routes.set(THUMB_ADDRESS + "a.webp", () => image(webp()));
  // When
  const uri = await raw.cover("thumbs/a.webp", new AbortController().signal);
  // Then
  assert.ok(uri);
});
