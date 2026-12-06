import assert from "node:assert/strict";
import { test } from "node:test";
import { faceGroupLabels, faceKeyLabels, directionHelp, type DirKind } from "../../ui/src/components/canvas-mode/retouch/faceRows";
import { skinKeyHelps, skinKeyLabels } from "../../ui/src/components/canvas-mode/retouch/skinRows";
import en from "../../ui/src/i18n/en.json";
import ko from "../../ui/src/i18n/ko.json";
import { portraitLabels } from "../../ui/src/i18n/retouchPortrait";
import { waistLabels } from "../../ui/src/i18n/retouchWaist";
import { bodyGroups, skinGroups } from "./bodySkinDetail";
import { detailWord, textFor } from "./detailText";
import { DETAIL_TEXT, type DetailKey } from "./detailTextTable";
import { faceGroups, photoSideLabels } from "./faceDetail";
import { ALL_LOCALES, translate } from "./i18nCore";

const desktop = { en: en.canvas.retouch, ko: ko.canvas.retouch } as Record<string, Record<string, string>>;
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
const kinds: DirKind[] = ["down", "big", "wide", "long", "short", "up", "right", "slim", "apart", "tilt", "thick", "full", "tall", "sym", "arch", "mouthTilt", "volume", "highlight", "doubleChin"];

/** 데스크톱 함수가 인물 탭에 쓸 수 있는 모든 문구 키를 모은다. */
function usedKeys(): string[] {
  const used = new Set<string>();
  const record = (key: string) => { used.add(key.replace("canvas.retouch.", "")); return key; };
  faceGroupLabels(record); faceKeyLabels(record); skinKeyLabels(record); skinKeyHelps(record);
  kinds.forEach((kind) => directionHelp(kind, record));
  for (const key of ["fgRatio", "sgSkin", "sgEyes", "akLipMakeup", "linkSides", "bodyLegs", "fkHeadZoom"]) used.add(key);
  return [...used];
}

test("모든 언어가 데스크톱이 쓰는 인물 탭 문구 키를 빠짐없이 가진다", () => {
  for (const locale of ALL_LOCALES) {
    for (const key of usedKeys()) {
      const value = (DETAIL_TEXT[locale] as Record<string, string>)[key];
      assert.ok(value && value.trim() !== "", `${locale}.${key}`);
    }
  }
});

test("en·ko 문구는 데스크톱 원문과 같고 ja·es·ar는 같은 자리표시자를 쓴다", () => {
  for (const key of usedKeys()) {
    for (const locale of ["en", "ko"] as const) {
      assert.equal((DETAIL_TEXT[locale] as Record<string, string>)[key], desktop[locale][key], `${locale}.${key}`);
    }
    for (const locale of ["ja", "es", "ar"] as const) {
      assert.deepEqual(placeholders((DETAIL_TEXT[locale] as Record<string, string>)[key]), placeholders(desktop.en[key]), `${locale}.${key}`);
    }
  }
});

test("허리 라벨과 사진 좌우 라벨도 데스크톱 원문을 따른다", () => {
  for (const locale of ["en", "ko"] as const) {
    const waist = waistLabels(locale);
    const words: Record<string, string> = {
      waistWidth: waist.width, waistTorso: waist.torso, waistNeckLength: waist.neckLength, waistWaistLength: waist.waistLength,
      waistHeight: waist.height, waistShoulder: waist.shoulder, waistTrapezius: waist.trapezius, waistNeckWidth: waist.neckWidth,
      waistChest: waist.chest, waistPelvis: waist.pelvis, waistArm: waist.arm, waistShape: waist.shape,
      waistLegThickness: waist.legThickness, waistThigh: waist.legMix[0], waistCalf: waist.legMix[1],
      photoLeft: portraitLabels(locale).photoLeft, photoRight: portraitLabels(locale).photoRight,
    };
    for (const [key, value] of Object.entries(words)) assert.equal(detailWord(locale, key as DetailKey), value, `${locale}.${key}`);
  }
});

test("얼굴·피부·체형 묶음이 어떤 언어에서도 키 이름이나 한국어로 새지 않는다", () => {
  for (const locale of ALL_LOCALES) {
    const groups = [...faceGroups(locale), ...skinGroups(locale), ...bodyGroups(locale)];
    const texts = groups.flatMap((group) => [group.label, ...group.fields.flatMap((field) => [field.label, field.help ?? ""])]);
    assert.ok(texts.length > 150);
    for (const text of texts) {
      assert.ok(!/^(fk|ak|sg|fg|skin|dir|help|waist)[A-Za-z]*$/.test(text), `${locale}: ${text}`);
      if (locale !== "ko") assert.ok(!/[가-힣]/.test(text), `${locale}: ${text}`);
    }
    assert.equal(textFor(locale)("canvas.retouch.linkSides"), DETAIL_TEXT[locale].linkSides);
    assert.notEqual(photoSideLabels(locale).left, photoSideLabels(locale).right);
    assert.notEqual(translate(locale, "editor.groupLength"), "editor.groupLength");
  }
});
