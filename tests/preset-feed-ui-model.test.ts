import test from "node:test";
import assert from "node:assert/strict";
import { formatFeedDate, sizeForAspect } from "../ui/src/lib/presetFeedModel.ts";
import { fetchPresetFeed, presetFeedUrl } from "../ui/src/lib/api-presets.ts";

test("a ratio the form lists asks for that size", () => {
  assert.equal(sizeForAspect("1:1"), "1024x1024");
  assert.equal(sizeForAspect("3:2"), "1536x1024");
  assert.equal(sizeForAspect("2:3"), "1024x1536");
  assert.equal(sizeForAspect("4:3"), "1360x1024");
  assert.equal(sizeForAspect("3:4"), "1024x1360");
  assert.equal(sizeForAspect("4:5"), "1024x1280");
  assert.equal(sizeForAspect("16:9"), "1824x1024");
  assert.equal(sizeForAspect("9:16"), "1024x1824");
  assert.equal(sizeForAspect("6:8"), "1024x1360", "the same ratio written differently");
  // The custom-size rule gives 1024x1280 for an exact 4:5 as well, so only a ratio near it shows that the entry is listed.
  assert.equal(sizeForAspect("13:16"), "1024x1280", "within 2% of 4:5, so the listed entry rather than a custom 1024x1264");
});

test("a ratio it does not list becomes a custom size: short side 1024, long side a multiple of 16", () => {
  assert.equal(sizeForAspect("5:4"), "1280x1024");
  assert.equal(sizeForAspect("7:9"), "1024x1312", "between 3:4 and 4:5 and within 2% of neither");
  assert.equal(sizeForAspect("21:9"), "2384x1024");
  assert.equal(sizeForAspect("9:21"), "1024x2384");
  assert.equal(sizeForAspect("2:1"), "2048x1024");
});

test("a ratio wider than the GPT lane's 3:1 limit becomes the closest supported one, 3:1; no readable ratio asks for nothing", () => {
  assert.equal(sizeForAspect("4:1"), "3072x1024");
  assert.equal(sizeForAspect("1:4"), "1024x3072");
  assert.equal(sizeForAspect("3:1"), "3072x1024");
  assert.equal(sizeForAspect("1:3"), "1024x3072");
  assert.equal(sizeForAspect("21:1"), "3072x1024", "the nearest supported ratio, not the nearest listed size");
  for (const aspect of [null, "", "wide", "0:4", "4:0", "100:1", "3:"]) assert.equal(sizeForAspect(aspect), null, String(aspect));
});

test("every size it asks for is one the GPT lane takes: multiples of 16, short side 1024 or more, long side 3840 or less, ratio 3:1 at most, 655,360 to 8,294,400 pixels", () => {
  for (const aspect of ["1:1", "3:2", "4:5", "5:4", "21:9", "9:21", "2:1", "7:5", "5:7", "3:1", "1:3", "4:1", "1:4", "40:1"]) {
    const size = sizeForAspect(aspect);
    assert.match(size ?? "", /^\d+x\d+$/, aspect);
    const [w, h] = size!.split("x").map(Number) as [number, number];
    assert.ok(w % 16 === 0 && h % 16 === 0 && Math.min(w, h) >= 1024 && Math.max(w, h) <= 3840 && Math.max(w, h) / Math.min(w, h) <= 3, `${aspect} -> ${size}`);
    assert.ok(w * h >= 655_360 && w * h <= 8_294_400, `${aspect} -> ${size} pixels`);
  }
});

test("the date is the day the post was made, in the app's language, whatever the time zone", () => {
  assert.equal(formatFeedDate("2026-10-13", "ko"), "10월 13일");
  assert.equal(formatFeedDate("2026-10-13", "en"), "Oct 13");
  assert.equal(formatFeedDate("2026-01-01", "ko"), "1월 1일");
  assert.equal(formatFeedDate("garbage", "ko"), "garbage");
});

test("an answer that is not a feed page is a failure, so the screens show the failure instead of an empty list", async () => {
  const realFetch = globalThis.fetch;
  try {
    for (const body of [{ ok: true }, { presets: "no" }, null]) {
      globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      await assert.rejects(fetchPresetFeed({ limit: 8 }), /Unexpected preset feed response/);
    }
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, status: "none", presets: [], total: 0, families: [], nextCursor: null }), { status: 200 });
    assert.equal((await fetchPresetFeed({ limit: 8 })).presets.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the list address carries only the filters that are set", () => {
  assert.equal(presetFeedUrl({}), "/api/presets/feed");
  assert.equal(presetFeedUrl({ limit: 8 }), "/api/presets/feed?limit=8");
  assert.equal(presetFeedUrl({ limit: 24, cursor: "abc", family: "night snap", q: "  flash light " }), "/api/presets/feed?limit=24&cursor=abc&family=night+snap&q=flash+light");
  assert.equal(presetFeedUrl({ family: null, q: "   ", cursor: null }), "/api/presets/feed");
});
