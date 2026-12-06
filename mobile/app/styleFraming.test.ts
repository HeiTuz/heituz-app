import assert from "node:assert/strict";
import { test } from "node:test";
import { cardsOf } from "./presetFeedCore.ts";
import { feedOf, item } from "./presetFeedTestKit.ts";
import {
  faceOnlyReference, framingOfStyle, resolveStyleFraming, styleReference, untaggedFraming, type StyleFraming,
} from "./styleFraming.ts";

const photo = "/photo.png";
const face = "/face.png";
const body = "/body.png";
const base = { inputPath: photo, faceSheet: face, bodySheet: null as string | null, bodyPending: false };

function framing(framing: StyleFraming["framing"], people: number | null): StyleFraming {
  return { framing, people };
}

test("태그가 없거나 여러 사람이면 내 얼굴이 꺼지고 일반 사진은 한 장이다", () => {
  const missing = styleReference({ ...base, framing: untaggedFraming, source: "photo" });
  assert.equal(missing.faceEnabled, false);
  assert.match(missing.faceReason ?? "", /지정되지 않아/);
  assert.equal(missing.path, null);
  assert.equal(missing.count, 1);
  const group = styleReference({ ...base, framing: framing("upper", 2), source: "face" });
  assert.equal(group.kind, "blocked");
  assert.match(group.faceReason ?? "", /여러 사람/);
  assert.equal(group.path, null);
});

test("얼굴과 상반신은 얼굴 시트 한 장이고 일반 사진에는 시트를 붙이지 않는다", () => {
  const portrait = styleReference({ ...base, framing: framing("portrait", 1), source: "face" });
  assert.equal(portrait.kind, "face-sheet");
  assert.equal(portrait.path, face);
  assert.equal(portrait.count, 1);
  const upper = styleReference({ ...base, framing: framing("upper", 1), source: "face" });
  assert.equal(upper.path, face);
  const device = styleReference({ ...base, framing: framing("portrait", 1), source: "photo", bodySheet: body });
  assert.equal(device.kind, "photo");
  assert.equal(device.path, null);
  assert.equal(device.count, 1);
});

test("전신 시트 준비와 없음은 체형 고르기와 얼굴만으로 만들기로 갈린다", () => {
  const pending = styleReference({ ...base, framing: framing("full", 1), source: "face", bodyPending: true });
  assert.equal(pending.kind, "waiting-body");
  assert.equal(pending.primary, "wait");
  assert.equal(pending.primaryLabel, "체형 반영 중");
  assert.equal(pending.faceOnly, true);
  const missing = styleReference({ ...base, framing: framing("full", 1), source: "face" });
  assert.equal(missing.primary, "pick-body");
  assert.equal(missing.faceOnly, true);
  const ready = styleReference({ ...base, framing: framing("full", 1), source: "face", bodySheet: body });
  assert.equal(ready.kind, "body-sheet");
  assert.equal(ready.path, body);
  assert.equal(ready.count, 1);
  const only = faceOnlyReference(face);
  assert.equal(only.kind, "face-only");
  assert.equal(only.path, face);
  assert.equal(only.count, 1);
});

test("시트가 없으면 등록이고 사진이 없으면 고르기만 된다", () => {
  const enroll = styleReference({ ...base, faceSheet: null, framing: framing("portrait", 1), source: "face" });
  assert.equal(enroll.primary, "enroll");
  assert.equal(enroll.count, 0);
  const full = styleReference({ ...base, faceSheet: null, framing: framing("full", 1), source: "face", bodyPending: true });
  assert.equal(full.primary, "enroll");
  const empty = styleReference({ ...base, inputPath: null, framing: framing("portrait", 1), source: "photo" });
  assert.equal(empty.primary, "pick-photo");
  assert.equal(empty.count, 0);
});

test("라이브 피드 카드의 실제 태그가 StyleDetail 선택으로 이어진다", () => {
  const cards = cardsOf(feedOf([
    item("portrait", { framing: "portrait", people: 1, publishedAt: "2026-10-28T06:00:00.000Z" }),
    item("upper", { framing: "upper", people: 1, publishedAt: "2026-10-28T05:00:00.000Z" }),
    item("full", { framing: "full", people: 1, publishedAt: "2026-10-28T04:00:00.000Z" }),
    item("group", { framing: "upper", people: 2, publishedAt: "2026-10-28T03:00:00.000Z" }),
    item("partial", { framing: "portrait", publishedAt: "2026-10-28T02:00:00.000Z" }),
    item("legacy", { publishedAt: "2026-10-28T01:00:00.000Z" }),
  ]));
  const byId = new Map(cards.map((card) => [card.id, card]));
  assert.equal(styleReference({ ...base, framing: resolveStyleFraming(byId.get("portrait")!), source: "face" }).kind, "face-sheet");
  assert.equal(styleReference({ ...base, framing: resolveStyleFraming(byId.get("upper")!), source: "face" }).kind, "face-sheet");
  assert.equal(styleReference({ ...base, framing: resolveStyleFraming(byId.get("full")!), source: "face" }).kind, "need-body");
  assert.equal(styleReference({ ...base, framing: resolveStyleFraming(byId.get("full")!), source: "face", bodySheet: body }).kind, "body-sheet");

  const group = styleReference({ ...base, framing: resolveStyleFraming(byId.get("group")!), source: "face" });
  assert.equal(group.kind, "blocked");
  assert.equal(group.faceEnabled, false);
  assert.match(group.faceReason ?? "", /여러 사람/);

  for (const id of ["partial", "legacy"]) {
    const untagged = styleReference({ ...base, framing: resolveStyleFraming(byId.get(id)!), source: "face" });
    assert.equal(untagged.kind, "blocked");
    assert.equal(untagged.faceEnabled, false);
    assert.match(untagged.faceReason ?? "", /지정되지 않아/);
  }
  assert.deepEqual(framingOfStyle(byId.get("legacy")!), untaggedFraming);
});

test("시험 구도 선택 시에만 피드 태그를 덮어쓰고 비양수 인원은 미지정으로 막는다", () => {
  const portraitCard = cardsOf(feedOf([item("portrait", { framing: "portrait", people: 1 })]))[0]!;
  const nonPositive = styleReference({ ...base, framing: framing("portrait", 0), source: "face" });
  assert.equal(nonPositive.faceEnabled, false);
  assert.match(nonPositive.faceReason ?? "", /지정되지 않아/);

  const overridden = styleReference({
    ...base,
    framing: resolveStyleFraming(portraitCard, { framing: "full", people: 1 }),
    source: "face",
    bodySheet: body,
  });
  assert.equal(overridden.kind, "body-sheet");
  assert.equal(overridden.path, body);
  assert.deepEqual(resolveStyleFraming(portraitCard, null), { framing: "portrait", people: 1 });
});
