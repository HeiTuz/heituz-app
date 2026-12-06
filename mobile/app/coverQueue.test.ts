import assert from "node:assert/strict";
import { test } from "node:test";
import { COVER_LIMITS, createCoverLimiter, pickNext, type CoverTicket } from "./coverQueue";
import { FEED_ADDRESS, THUMB_ADDRESS, feedOf, image, item, setup, webp } from "./presetFeedTestKit";
import type { FeedFetchResponse } from "./presetFeedCore";

const urgent = (): CoverTicket => ({ urgent: true });
const idle = (): CoverTicket => ({ urgent: false });
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("pickNext는 급한 것을 먼저, 같은 급이면 도착 순으로 고르고 한도가 차면 고르지 않는다", () => {
  const limits = { total: 2, idle: 1 };
  assert.equal(pickNext([idle(), urgent(), urgent()], [], limits), 1);
  assert.equal(pickNext([idle(), idle()], [], limits), 0);
  assert.equal(pickNext([urgent()], [urgent(), idle()], limits), -1);
  assert.equal(pickNext([], [], limits), -1);
});

test("pickNext는 미리 받기를 idle 한도까지만 동시에 돌린다", () => {
  const limits = { total: 4, idle: 2 };
  assert.equal(pickNext([idle()], [idle(), idle()], limits), -1);
  assert.equal(pickNext([idle()], [idle(), urgent()], limits), 0);
  assert.equal(pickNext([urgent()], [idle(), idle()], limits), 0);
});

test("동시 다운로드는 한도를 넘지 않고 release하면 다음이 시작된다", async () => {
  // Given
  const limiter = createCoverLimiter({ total: 2, idle: 1 });
  const signal = new AbortController().signal;
  const started: number[] = [];
  const releases: Array<() => void> = [];
  [0, 1, 2].forEach((n) => void limiter.acquire(urgent(), signal).then((release) => { started.push(n); releases.push(release); }));
  await settle();
  // Then
  assert.deepEqual(started, [0, 1]);
  // When
  releases[0]();
  releases[0]();
  await settle();
  // Then
  assert.deepEqual(started, [0, 1, 2]);
});

test("미리 받기는 급한 요청 뒤로 가고, 급해지면 앞으로 온다", async () => {
  // Given
  const limiter = createCoverLimiter({ total: 1, idle: 1 });
  const signal = new AbortController().signal;
  const order: string[] = [];
  const first = await limiter.acquire(urgent(), signal);
  const late = idle();
  void limiter.acquire(idle(), signal).then((release) => { order.push("warm"); release(); });
  void limiter.acquire(late, signal).then((release) => { order.push("promoted"); release(); });
  void limiter.acquire(urgent(), signal).then((release) => { order.push("urgent"); release(); });
  limiter.promote(late);
  // When
  first();
  await settle();
  // Then
  assert.deepEqual(order, ["promoted", "urgent", "warm"]);
});

test("대기 중에 취소된 요청은 대기열에서 빠지고 뒤 요청을 막지 않는다", async () => {
  // Given
  const limiter = createCoverLimiter({ total: 1, idle: 1 });
  const first = await limiter.acquire(urgent(), new AbortController().signal);
  const stop = new AbortController();
  const cancelled = limiter.acquire(urgent(), stop.signal);
  const rejected = assert.rejects(cancelled, { code: "aborted" });
  let got = false;
  void limiter.acquire(urgent(), new AbortController().signal).then(() => { got = true; });
  // When
  stop.abort();
  await rejected;
  first();
  await settle();
  // Then
  assert.equal(got, true);
});

test("미리 중단된 신호는 자리를 받지 않는다", async () => {
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(createCoverLimiter().acquire(urgent(), stop.signal), { code: "aborted" });
});

test("커버 20장을 한꺼번에 요청해도 네트워크에는 4개만 동시에 나가고, 실패한 것도 자리를 돌려준다", async () => {
  // Given
  const { routes, session, raw } = setup();
  const names = Array.from({ length: 20 }, (_unused, n) => `t${String(n).padStart(2, "0")}`);
  routes.set(FEED_ADDRESS, () => reply200(feedOf(names.map((name) => item(name, { cover: `thumbs/${name}.webp`, images: [`thumbs/${name}.webp`] })))));
  await session.load(false);
  let inFlight = 0;
  let peak = 0;
  const gates: Array<() => void> = [];
  names.forEach((name, n) => routes.set(THUMB_ADDRESS + name + ".webp", async (): Promise<FeedFetchResponse> => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise<void>((resolve) => gates.push(resolve));
    inFlight -= 1;
    if (n % 5 === 0) throw new TypeError("Network request failed");
    return image(webp());
  }));
  // When
  const all = names.map((name) => raw.cover(`thumbs/${name}.webp`, new AbortController().signal));
  let done = false;
  void Promise.all(all).then(() => { done = true; });
  while (!done) {
    await settle();
    gates.splice(0).forEach((open) => open());
  }
  const results = await Promise.all(all);
  // Then
  assert.equal(peak, COVER_LIMITS.total);
  assert.equal(results.filter(Boolean).length, 16);
});

function reply200(value: unknown) {
  return image(new TextEncoder().encode(JSON.stringify(value)), "application/json");
}
