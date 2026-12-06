import assert from "node:assert/strict";
import { test } from "node:test";
import { subjectOfPreset } from "../../lib/presetFeed/subject";
import { categoryForPreset } from "../../lib/presetFeed/curation";
import { FEED_CATEGORY_OPTIONS, cardsForTab, categoryOptionsFor, filterCardsByCategory, resolveFeedTab, viewerSexOf } from "./feedCategories";
import { cardsOf } from "./presetFeedCore";
import { feedOf, item } from "./presetFeedTestKit";

test("단어를 센 쪽이 주인공이고, 지나가는 반대 성별 단어는 판정을 뒤집지 않는다", () => {
  assert.equal(subjectOfPreset({ prompt: "A woman in a coat. She smiles and her hair moves." }), "f");
  assert.equal(subjectOfPreset({ prompt: "A man in a suit. He looks away, his jacket open, with his girlfriend out of frame." }), "m");
  assert.equal(subjectOfPreset({ prompt: "A woman by the window while a man walks past in the background. She looks up." }), "f");
  assert.equal(subjectOfPreset({ prompt: "A quiet room with warm light." }), "f");
  // 단어 경계: 부분 문자열은 세지 않는다.
  assert.equal(subjectOfPreset({ prompt: "The woman wears a shell necklace, there is a chef and a hero poster." }), "f");
});

test("인원이 1이 아니면 단어와 상관없이 group이고, 모르면(null) 단어로 판정한다", () => {
  const prompt = "A man and a woman. He holds her hand.";
  assert.equal(subjectOfPreset({ prompt, people: 2 }), "group");
  assert.equal(subjectOfPreset({ prompt: "A man. He smiles.", people: 1 }), "m");
  assert.equal(subjectOfPreset({ prompt: "A man. He smiles.", people: null }), "m");
});

test("카드는 피드 원문으로 subject를 가진다", () => {
  const cards = cardsOf(feedOf([
    item("she", { prompt: "A woman. She smiles.", framing: "upper", people: 1, publishedAt: "2026-10-28T06:00:00.000Z" }),
    item("he", { prompt: "A man. He smiles.", framing: "upper", people: 1, publishedAt: "2026-10-28T05:00:00.000Z" }),
    item("pair", { prompt: "A man and a woman.", framing: "upper", people: 2, publishedAt: "2026-10-28T04:00:00.000Z" }),
  ]));
  assert.deepEqual(cards.map((card) => [card.id, card.subject]), [["she", "f"], ["he", "m"], ["pair", "group"]]);
});

test("탭마다 자기 성별과 커플을 보여 주고 순서를 지킨다", () => {
  const cards = cardsOf(feedOf([
    item("a", { prompt: "A woman. She smiles.", framing: "upper", people: 1, publishedAt: "2026-10-28T06:00:00.000Z" }),
    item("b", { prompt: "A man. He smiles.", framing: "upper", people: 1, publishedAt: "2026-10-28T05:00:00.000Z" }),
    item("c", { prompt: "A man and a woman.", framing: "upper", people: 2, publishedAt: "2026-10-28T04:00:00.000Z" }),
  ]));
  assert.deepEqual(cardsForTab(cards, "f").map((card) => card.id), ["a", "c"]);
  assert.deepEqual(cardsForTab(cards, "m").map((card) => card.id), ["b", "c"]);
});

test("카테고리 칩은 그 카드에 있는 것만 남기고 전체는 늘 있다", () => {
  const cards = cardsOf(feedOf([
    item("x", { prompt: "A woman. She smiles.", framing: "upper", people: 1, publishedAt: "2026-10-28T06:00:00.000Z" }),
    item("y", { prompt: "A man. He smiles.", framing: "portrait", people: 1, publishedAt: "2026-10-28T05:00:00.000Z" }),
  ]));
  const mine = cardsForTab(cards, "m");
  const options = categoryOptionsFor(mine);
  assert.equal(options[0]?.value, "all");
  const present = new Set(mine.map((card) => categoryForPreset(card)));
  assert.deepEqual(options.slice(1).map((option) => option.value), FEED_CATEGORY_OPTIONS.map((o) => o.value).filter((v) => v !== "all" && present.has(v)));
  assert.ok(options.length <= FEED_CATEGORY_OPTIONS.length);
  for (const option of options) assert.ok(option.value === "all" || filterCardsByCategory(mine, option.value).length > 0);
  assert.deepEqual(categoryOptionsFor([]).map((option) => option.value), ["all"]);
});

test("보이는 탭: 남자 카드가 없으면 여자 고정, 있으면 고른 탭, 사용자 성별, 여자 순이다", () => {
  assert.equal(resolveFeedTab(false, "m", "m"), "f");
  assert.equal(resolveFeedTab(true, "f", "m"), "f");
  assert.equal(resolveFeedTab(true, null, "m"), "m");
  assert.equal(resolveFeedTab(true, null, null), "f");
});

test("사용자 성별은 새 체형 키에서만 나오고 옛 키나 값 없음은 null이다", () => {
  assert.equal(viewerSexOf("m_average"), "m");
  assert.equal(viewerSexOf("f_average"), "f");
  assert.equal(viewerSexOf("medium"), null);
  assert.equal(viewerSexOf(undefined), null);
});
