import assert from "node:assert/strict";
import { test } from "node:test";
import { parseFeedQuery, sliceFeed } from "../../lib/presetFeed/feedQuery";
import { FEED_CURATION, bestBatchIndex, categoryForPreset } from "../../lib/presetFeed/curation";
import { FEED_CATEGORY_OPTIONS, bestCards, filterCardsByCategory, mergeCardMetrics } from "./feedCategories";
import { feedPhotoStyle } from "../../ui/src/lib/photoStyles";
import {
  FAILURE_BACKOFF_BASE_MS, FEED_MAX_BYTES, REFRESH_INTERVAL_MS, THUMB_MAX_BYTES,
  cardsOf, createPresetFeed, parseFeedUrl, thumbUrl, type FeedFetchResponse,
} from "./presetFeedCore";
import { FEED_ADDRESS, THUMB_ADDRESS, encode, feedOf, image, item, jpeg, json, reply, sample, setup, webp } from "./presetFeedTestKit";

test("데스크톱과 같은 피드는 같은 목록과 문장이 된다", async () => {
  // Given
  const feed = feedOf([
    item("2026-10-28-lunchclaude", { title: "excluded by policy" }),
    item("new", { title: "Same title", cover: "thumbs/n.webp", images: ["thumbs/n.webp"], aspect: "16:9", publishedAt: "2026-10-28T09:00:00.000Z" }),
    item("dup", { title: "Same title", publishedAt: "2026-10-27T09:00:00.000Z" }),
    item("tall", { title: "Tall", aspect: "4:5", publishedAt: "2026-10-26T09:00:00.000Z", cover: "thumbs/t.webp", images: ["thumbs/t.webp"] }),
    item("none", { title: "No ratio", aspect: null, publishedAt: "2026-10-25T09:00:00.000Z", cover: "thumbs/z.webp", images: ["thumbs/z.webp"] }),
  ]);
  const { routes, session } = setup();
  routes.set(FEED_ADDRESS, () => json(feed));
  const parsedQuery = parseFeedQuery({ limit: "60" });
  assert.ok(parsedQuery.ok);
  // When
  const { status, cards } = await session.load(false);
  const desktop = sliceFeed(feed, parsedQuery.query, (path) => path).presets;
  // Then
  assert.equal(status, "ready");
  assert.deepEqual(cards.map((card) => card.id), desktop.map((preset) => preset.id));
  assert.deepEqual(cards.map((card) => card.id), ["new", "tall", "none"]);
  desktop.forEach((preset, index) => {
    const card = cards[index];
    assert.equal(card.title, preset.title);
    assert.equal(card.family, preset.family);
    assert.equal(card.cover, preset.cover);
    assert.equal(card.aspect, preset.aspect);
    assert.equal(card.publishedAt, preset.publishedAt);
    assert.deepEqual(card.style, feedPhotoStyle(preset));
    assert.equal(card.style.prompt, feedPhotoStyle(preset).prompt);
    assert.equal(card.framing, preset.framing ?? null);
    assert.equal(card.people, preset.people ?? null);
  });
  assert.deepEqual(cards.map((card) => card.ratio), ["16:9", "3:4", "2:3"]);
});

test("라이브 피드 JSON의 구도·인원 태그를 보존하고 누락·null은 미지정으로, 잘못된 값은 거절한다", async () => {
  const tagged = feedOf([
    item("portrait", { framing: "portrait", people: 1, publishedAt: "2026-10-28T06:00:00.000Z" }),
    item("upper", { framing: "upper", people: 1, publishedAt: "2026-10-28T05:00:00.000Z" }),
    item("full", { framing: "full", people: 1, publishedAt: "2026-10-28T04:00:00.000Z" }),
    item("group", { framing: "full", people: 2, publishedAt: "2026-10-28T03:00:00.000Z" }),
    item("nulled", { framing: null, people: null, publishedAt: "2026-10-28T02:00:00.000Z" }),
    item("legacy", { publishedAt: "2026-10-28T01:00:00.000Z" }),
  ]);
  const { routes, session, files } = setup();
  routes.set(FEED_ADDRESS, () => json(tagged));
  const { status, cards } = await session.load(false);
  assert.equal(status, "ready");
  assert.deepEqual(
    cards.map((card) => ({ id: card.id, framing: card.framing, people: card.people })),
    [
      { id: "portrait", framing: "portrait", people: 1 },
      { id: "upper", framing: "upper", people: 1 },
      { id: "full", framing: "full", people: 1 },
      { id: "group", framing: "full", people: 2 },
      { id: "nulled", framing: null, people: null },
      { id: "legacy", framing: null, people: null },
    ],
  );
  const kept = files.get("feed.json");
  routes.set(FEED_ADDRESS, () => json({ ...tagged, presets: [{ ...item("bad"), framing: "closeup", people: 1 }] }));
  assert.equal((await session.load(true)).status, "offline");
  routes.set(FEED_ADDRESS, () => json({ ...tagged, presets: [{ ...item("bad-people"), framing: "portrait", people: 0 }] }));
  assert.equal((await session.load(true)).status, "offline");
  assert.equal(files.get("feed.json"), kept);
});

test("피드와 썸네일 요청은 자격 증명 없이 redirect 차단으로 고정 주소에만 간다", async () => {
  // Given
  const { routes, calls, session, files } = setup();
  routes.set(FEED_ADDRESS, () => json(sample()));
  routes.set(THUMB_ADDRESS + "a.webp", () => image(webp()));
  // When
  const { cards } = await session.load(false);
  const uri = await session.cover(cards[0].cover);
  // Then
  assert.deepEqual(calls.map((call) => call.url), [FEED_ADDRESS, THUMB_ADDRESS + "a.webp"]);
  for (const { init } of calls) {
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.deepEqual(Object.keys(init.headers).filter((name) => /cookie|authorization/i.test(name)), []);
  }
  assert.equal(uri, "file:///cache/preset-feed/thumbs/a.webp");
  assert.ok(files.has("thumbs/a.webp"));
});

test("6시간 안에는 다시 받지 않고, 지나면 ETag로 조건부 요청하며 304면 캐시를 유지한다", async () => {
  // Given
  const { routes, calls, session, clock } = setup();
  routes.set(FEED_ADDRESS, () => json(sample(), { etag: '"v1"' }));
  await session.load(false);
  // When
  clock.now += REFRESH_INTERVAL_MS - 1;
  const early = await session.load(false);
  clock.now += 2;
  routes.set(FEED_ADDRESS, (init) => {
    assert.equal(init.headers["if-none-match"], '"v1"');
    return reply({ status: 304 });
  });
  const later = await session.load(false);
  // Then
  assert.equal(calls.length, 2);
  assert.equal(early.status, "ready");
  assert.deepEqual(later.cards.map((card) => card.id), ["one", "two"]);
});

test("reload(force)는 주기 안에서도 다시 받고 가리키지 않는 썸네일을 지운다", async () => {
  // Given
  const { routes, calls, session, files } = setup();
  routes.set(FEED_ADDRESS, () => json(sample()));
  routes.set(THUMB_ADDRESS + "a.webp", () => image(webp()));
  routes.set(THUMB_ADDRESS + "b.webp", () => image(webp()));
  await session.load(false);
  await session.cover("thumbs/a.webp");
  await session.cover("thumbs/b.webp");
  routes.set(FEED_ADDRESS, () => json(feedOf([item("one")])));
  // When
  const { cards } = await session.load(true);
  // Then
  assert.equal(calls.filter((call) => call.url === FEED_ADDRESS).length, 2);
  assert.deepEqual(cards.map((card) => card.id), ["one"]);
  assert.deepEqual([...files.keys()].filter((name) => name.startsWith("thumbs/")), ["thumbs/a.webp"]);
});

test("네트워크 실패는 캐시가 없으면 offline, 있으면 캐시를 보이고 백오프 뒤에 재시도한다", async () => {
  // Given
  const first = setup();
  // When
  const none = await first.session.load(false);
  // Then
  assert.equal(none.status, "offline");
  assert.deepEqual(none.cards, []);
  // Given
  const { routes, calls, session, clock } = setup();
  routes.set(FEED_ADDRESS, () => json(sample()));
  await session.load(false);
  routes.delete(FEED_ADDRESS);
  clock.now += REFRESH_INTERVAL_MS;
  // When
  const failed = await session.load(false);
  const blocked = await session.load(false);
  clock.now += FAILURE_BACKOFF_BASE_MS;
  routes.set(FEED_ADDRESS, () => json(feedOf([item("fresh")])));
  const retried = await session.load(false);
  // Then
  assert.equal(failed.status, "offline");
  assert.deepEqual(failed.cards.map((card) => card.id), ["one", "two"]);
  assert.equal(blocked.status, "offline");
  assert.equal(calls.length, 3);
  assert.deepEqual(retried.cards.map((card) => card.id), ["fresh"]);
});

test("실패한 갱신 뒤에도 reload는 백오프를 건너뛴다", async () => {
  // Given
  const { routes, calls, session } = setup();
  await session.load(false);
  await session.load(false);
  assert.equal(calls.length, 1);
  routes.set(FEED_ADDRESS, () => json(sample()));
  // When
  const forced = await session.load(true);
  // Then
  assert.equal(forced.status, "ready");
  assert.equal(calls.length, 2);
});

test("설정 주소 부정 입력은 받아들이지 않는다", () => {
  // Given
  const bad = [
    undefined, "", "off", "  ", "not a url", "http://feed.example.test/preset-feed/feed.json",
    "ftp://feed.example.test/feed.json", "https://user:pw@feed.example.test/feed.json",
    "https://feed.example.test/feed.json?token=1", "https://feed.example.test/feed.json#x",
    "https://feed.example.test/preset-feed/", "https://feed.example.test", "file:///feed.json", "javascript:alert(1)",
  ];
  // Then
  for (const raw of bad) assert.equal(parseFeedUrl(raw), null, String(raw));
  assert.equal(parseFeedUrl(" " + FEED_ADDRESS + " ")?.href, FEED_ADDRESS);
});

test("주소가 없으면 어떤 요청도 보내지 않고 error다", async () => {
  // Given
  const { calls, session } = setup({ feedUrl: null });
  // When
  const snapshot = await session.load(true);
  // Then
  assert.equal(snapshot.status, "error");
  assert.equal(await session.cover("thumbs/a.webp"), undefined);
  assert.equal(calls.length, 0);
});

test("썸네일 경로 부정 입력은 요청 없이 거절한다", async () => {
  // Given
  const feed = FEED_ADDRESS && new URL(FEED_ADDRESS);
  const bad = [
    "../x.webp", "thumbs/../x.webp", "thumbs/a/../b.webp", "https://evil.example.test/thumbs/a.webp", "//evil.example.test/thumbs/a.webp",
    "/thumbs/a.webp", "thumbs/a.webp?x=1", "thumbs/a.webp#x", "thumbs/a.svg", "thumbs/a%2e.webp", "thumbs/a%2fb.webp",
    "thumbs/sub/a.webp", "thumbs/a.webp\n", "thumbs/.webp", "thumbs\\a.webp", "thumbs/a b.webp", "", "feed.json",
    "thumbs/" + "a".repeat(65) + ".webp",
  ];
  const { routes, calls, session } = setup();
  routes.set(FEED_ADDRESS, () => json(sample()));
  await session.load(false);
  const before = calls.length;
  // Then
  for (const path of bad) {
    assert.equal(thumbUrl(feed, path), null, path);
    assert.equal(await session.cover(path), undefined, path);
  }
  assert.equal(await session.cover("thumbs/not-in-feed.webp"), undefined);
  assert.equal(calls.length, before);
  assert.equal(thumbUrl(feed, "thumbs/a.webp")?.href, THUMB_ADDRESS + "a.webp");
});

test("redirect는 던져지든 응답으로 오든 거절하고 저장하지 않는다", async () => {
  // Given
  const thrown = setup();
  thrown.routes.set(FEED_ADDRESS, () => { throw new Error("Redirect is not allowed when redirect mode is 'error'"); });
  const answered = setup();
  answered.routes.set(FEED_ADDRESS, () => reply({ status: 302, headers: { location: "https://evil.example.test/feed.json" } }));
  const followed = setup();
  followed.routes.set(FEED_ADDRESS, () => reply({ redirected: true, chunks: [encode(sample())] }));
  // When
  const results = await Promise.all([thrown, answered, followed].map(({ session }) => session.load(false)));
  // Then
  assert.deepEqual(results.map((result) => result.status), ["error", "error", "error"]);
  for (const { files } of [thrown, answered, followed]) assert.equal(files.has("feed.json"), false);
});

test("썸네일 redirect도 거절하고 파일을 남기지 않는다", async () => {
  // Given
  const { routes, session, files } = setup();
  routes.set(FEED_ADDRESS, () => json(sample()));
  routes.set(THUMB_ADDRESS + "a.webp", () => reply({ status: 301, headers: { location: "https://evil.example.test/a.webp" } }));
  await session.load(false);
  // When
  const uri = await session.cover("thumbs/a.webp");
  // Then
  assert.equal(uri, undefined);
  assert.equal(files.has("thumbs/a.webp"), false);
});

test("피드 응답 크기 상한은 content-length와 스트림 누적 양쪽에서 막고 본문을 취소한다", async () => {
  // Given
  const declared = setup();
  const declaredCancel = { value: false };
  declared.routes.set(FEED_ADDRESS, () => reply({ headers: { "content-length": String(FEED_MAX_BYTES + 1) }, chunks: [encode(sample())], cancelled: declaredCancel }));
  const streamed = setup();
  const streamedCancel = { value: false };
  const megabyte = new Uint8Array(1024 * 1024);
  streamed.routes.set(FEED_ADDRESS, () => reply({ chunks: Array.from({ length: 12 }, () => megabyte), cancelled: streamedCancel }));
  const exact = setup();
  exact.routes.set(FEED_ADDRESS, () => reply({ chunks: [new Uint8Array(FEED_MAX_BYTES)] }));
  // When
  const results = await Promise.all([declared, streamed, exact].map(({ session }) => session.load(false)));
  // Then
  assert.deepEqual(results.map((result) => result.status), ["error", "error", "error"]);
  assert.equal(declaredCancel.value, true);
  assert.equal(streamedCancel.value, true);
  for (const { files } of [declared, streamed, exact]) assert.equal(files.has("feed.json"), false);
});

test("썸네일 상한은 초과하면 저장하지 않고 상한 크기는 받는다", async () => {
  // Given
  const { routes, session, files } = setup();
  routes.set(FEED_ADDRESS, () => json(sample()));
  routes.set(THUMB_ADDRESS + "a.webp", () => image(webp(THUMB_MAX_BYTES + 1)));
  routes.set(THUMB_ADDRESS + "b.webp", () => image(webp(THUMB_MAX_BYTES)));
  await session.load(false);
  // When
  const over = await session.cover("thumbs/a.webp");
  const exact = await session.cover("thumbs/b.webp");
  // Then
  assert.equal(over, undefined);
  assert.equal(files.has("thumbs/a.webp"), false);
  assert.equal(exact, "file:///cache/preset-feed/thumbs/b.webp");
});

test("스키마를 어긴 피드는 이전 캐시를 건드리지 않는다", async () => {
  // Given
  const { routes, session, files } = setup();
  routes.set(FEED_ADDRESS, () => json(sample()));
  await session.load(false);
  const kept = files.get("feed.json");
  routes.set(FEED_ADDRESS, () => json({ ...sample(), presets: [item("../escape", { cover: "thumbs/../x.webp" })] }));
  // When
  const snapshot = await session.load(true);
  // Then
  assert.equal(snapshot.status, "offline");
  assert.deepEqual(snapshot.cards.map((card) => card.id), ["one", "two"]);
  assert.equal(files.get("feed.json"), kept);
});

test("JSON이 아니거나 HTTP 오류인 피드는 error이고 빈 피드는 empty다", async () => {
  // Given
  const text = setup();
  text.routes.set(FEED_ADDRESS, () => reply({ chunks: [new TextEncoder().encode("<html>")] }));
  const missing = setup();
  missing.routes.set(FEED_ADDRESS, () => reply({ status: 404 }));
  const empty = setup();
  empty.routes.set(FEED_ADDRESS, () => json(feedOf([])));
  // When
  const results = await Promise.all([text, missing, empty].map(({ session }) => session.load(false)));
  // Then
  assert.deepEqual(results.map((result) => result.status), ["error", "error", "empty"]);
});

test("멈춘 요청은 제한 시간 뒤 offline이 된다", async () => {
  // Given
  const { routes, session } = setup({ timeoutMs: 20 });
  routes.set(FEED_ADDRESS, () => new Promise<FeedFetchResponse>(() => undefined));
  // When
  const snapshot = await session.load(false);
  // Then
  assert.equal(snapshot.status, "offline");
});

test("다른 주소에서 받은 캐시는 쓰지 않는다", async () => {
  // Given
  const first = setup();
  first.routes.set(FEED_ADDRESS, () => json(sample()));
  await first.session.load(false);
  const other = "https://other.example.test/preset-feed/feed.json";
  const calls: string[] = [];
  const moved = createPresetFeed({
    feedUrl: parseFeedUrl(other), store: first.store, now: () => first.clock.now,
    fetch: async (url) => { calls.push(url); throw new TypeError("offline"); },
  });
  // When
  const snapshot = await moved.load(false, new AbortController().signal);
  // Then
  assert.equal(snapshot.status, "offline");
  assert.deepEqual(calls, [other]);
});

test("썸네일은 한 번만 받고, 같은 순간의 호출은 요청을 합치며, 깨진 파일은 다시 받는다", async () => {
  // Given
  const { routes, calls, session, files } = setup();
  routes.set(FEED_ADDRESS, () => json(sample()));
  routes.set(THUMB_ADDRESS + "a.webp", () => image(webp()));
  await session.load(false);
  // When
  const [one, two] = await Promise.all([session.cover("thumbs/a.webp"), session.cover("thumbs/a.webp")]);
  const again = await session.cover("thumbs/a.webp");
  files.set("thumbs/a.webp", jpeg());
  const repaired = await session.cover("thumbs/a.webp");
  // Then
  assert.equal(one, two);
  assert.equal(again, one);
  assert.equal(repaired, one);
  assert.equal(calls.filter((call) => call.url.endsWith("a.webp")).length, 2);
  assert.deepEqual(files.get("thumbs/a.webp"), webp());
});

test("이미지가 아닌 응답이나 이름과 다른 형식은 저장하지 않고, 실패는 백오프 뒤에 다시 시도한다", async () => {
  // Given
  const { routes, calls, session, files, clock } = setup();
  routes.set(FEED_ADDRESS, () => json(sample()));
  await session.load(false);
  const address = THUMB_ADDRESS + "a.webp";
  const cases: FeedFetchResponse[] = [
    image(webp(), "text/html"), image(jpeg(), "image/webp"), image(webp(), "image/jpeg"), image(new Uint8Array(40), "image/webp"), reply({ status: 404 }),
  ];
  for (const response of cases) {
    routes.set(address, () => response);
    // When
    const uri = await session.cover("thumbs/a.webp");
    // Then
    assert.equal(uri, undefined);
    clock.now += 15 * 60_000;
  }
  assert.equal(files.has("thumbs/a.webp"), false);
  assert.equal(calls.filter((call) => call.url === address).length, cases.length);
  // When: 실패 직후 재호출은 요청하지 않는다
  routes.set(address, () => image(webp()));
  const before = calls.length;
  assert.equal(await session.cover("thumbs/a.webp"), "file:///cache/preset-feed/thumbs/a.webp");
  assert.equal(calls.length, before + 1);
  const blocked = setup();
  blocked.routes.set(FEED_ADDRESS, () => json(sample()));
  await blocked.session.load(false);
  assert.equal(await blocked.session.cover("thumbs/a.webp"), undefined);
  const attempted = blocked.calls.length;
  assert.equal(await blocked.session.cover("thumbs/a.webp"), undefined);
  assert.equal(blocked.calls.length, attempted);
});

test("베스트 10은 KST 주 단위로 바뀌고 순서가 고정이다", () => {
  // Given
  const week0 = Date.UTC(2026, 10, 30, 0, 0, 0);
  const week1 = week0 + 7 * 24 * 60 * 60 * 1000;
  const ids: string[] = FEED_CURATION.best.flatMap((batch) => [...batch]);
  const cards = cardsOf(feedOf(ids.map((id) => item(id, { title: id }))));
  // When
  const first = bestCards(cards, week0).map((card) => card.id);
  const second = bestCards(cards, week1).map((card) => card.id);
  // Then
  const index = bestBatchIndex(week0);
  assert.equal(first.length, 10);
  assert.deepEqual(first, FEED_CURATION.best[index]);
  assert.deepEqual(second, FEED_CURATION.best[(index + 1) % FEED_CURATION.best.length]);
  assert.notDeepEqual(first, second);
  assert.deepEqual(bestCards(cards, week0 + 3 * 60 * 60 * 1000).map((card) => card.id), first);
});

test("카테고리 칩은 전체와 7개이며 필터는 그 카테고리의 카드만 남긴다", () => {
  // Given
  const cards = cardsOf(feedOf([
    item("2026-11-29-morning", { title: "a", family: "x" }),
    item("2026-11-30-lunch", { title: "b", family: "x" }),
    item("2026-11-27-lunch", { title: "c", family: "x" }),
  ]));
  const target = categoryForPreset(cards[0]!);
  // When
  const filtered = filterCardsByCategory(cards, target);
  // Then
  assert.equal(FEED_CATEGORY_OPTIONS.length, 8);
  assert.equal(FEED_CATEGORY_OPTIONS[0]?.value, "all");
  assert.equal(filterCardsByCategory(cards, "all").length, cards.length);
  assert.ok(filtered.length >= 1 && filtered.every((card) => categoryForPreset(card) === target));
  assert.deepEqual(filtered.map((card) => card.id), cards.filter((card) => categoryForPreset(card) === target).map((card) => card.id));
});

test("mergeCardMetrics keeps feed views over server zero and supports generations ranking", () => {
  const nowMs = Date.UTC(2026, 11, 4, 12, 0, 0);
  const cards = cardsOf(feedOf([
    item("run-a", { title: "a", metrics: { threadsViews: 9000 } }),
    item("run-b", { title: "b", metrics: { threadsViews: 1000 } }),
  ]));
  const merged = mergeCardMetrics(cards, {
    "run-a": { threadsViews: 0, likes: 0, generations: 2 },
    "run-b": { threadsViews: 0, likes: 0, generations: 15 },
  });
  const byId = new Map(merged.map((c) => [c.id, c]));
  assert.equal(byId.get("run-a")?.metrics?.threadsViews, 9000);
  assert.equal(byId.get("run-a")?.metrics?.generations, 2);
  assert.deepEqual(bestCards(merged, nowMs, undefined, "threads_views").map((c) => c.id), ["run-a", "run-b"]);
  assert.deepEqual(bestCards(merged, nowMs, undefined, "generations").map((c) => c.id), ["run-b", "run-a"]);
});
