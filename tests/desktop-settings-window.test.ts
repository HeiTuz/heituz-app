import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { RESTART_KEYS, pendingRestartKeys, startedWithOf } from "../desktop/lib/settings-pending.mjs";
import { SETTINGS_TEXT_LOCALES, settingsText } from "../desktop/lib/settings-text.mjs";
import { PHONE_LOCALES, resolvePhoneLocale } from "../desktop/lib/phone-text.mjs";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const saved = { port: 47333, devLogging: false, nodeBinary: "", configDir: "", autoUpdate: true };

describe("settings window: restart-pending keys", () => {
  it("is empty when the saved values equal what the server started with", () => {
    assert.deepEqual(pendingRestartKeys(saved, startedWithOf(saved)), []);
  });

  it("lists each restart-bound key whose saved value differs, in a fixed order", () => {
    const started = startedWithOf(saved);
    assert.deepEqual(pendingRestartKeys({ ...saved, port: 47400 }, started), ["port"]);
    assert.deepEqual(pendingRestartKeys({ ...saved, configDir: "/x", devLogging: true, nodeBinary: "/n" }, started), ["devLogging", "nodeBinary", "configDir"]);
  });

  it("ignores settings the running server does not read at start", () => {
    assert.deepEqual(pendingRestartKeys({ ...saved, autoUpdate: false, startHidden: true }, startedWithOf(saved)), []);
  });

  it("reports a changed development switch", () => {
    assert.deepEqual(pendingRestartKeys({ ...saved, developmentFeatures: false }, startedWithOf({ ...saved, developmentFeatures: true })), ["developmentFeatures"]);
  });

  it("is empty when no server of this app is running", () => {
    assert.deepEqual(pendingRestartKeys({ ...saved, port: 1 }, null), []);
    assert.deepEqual(pendingRestartKeys({ ...saved, port: 1 }, undefined), []);
  });

  it("clears once the restarted server has started with the saved values", () => {
    const next = { ...saved, port: 47400 };
    assert.deepEqual(pendingRestartKeys(next, startedWithOf(saved)), ["port"]);
    assert.deepEqual(pendingRestartKeys(next, startedWithOf(next)), []);
    assert.deepEqual(Object.keys(startedWithOf(next)), [...RESTART_KEYS]);
  });
});

describe("settings window: four locales", () => {
  it("covers the same locales and the same keys as the phone section", () => {
    assert.deepEqual([...SETTINGS_TEXT_LOCALES].sort(), [...PHONE_LOCALES].sort());
    const keys = Object.keys(settingsText("en")).sort();
    for (const locale of PHONE_LOCALES) {
      assert.deepEqual(Object.keys(settingsText(locale)).sort(), keys, locale);
      for (const [key, value] of Object.entries(settingsText(locale))) assert.ok(String(value).length > 0, locale + "." + key);
    }
  });

  it("picks the locale with the phone section's rule", () => {
    for (const tag of ["ko-KR", "en-US", "zh-CN", "zh-TW", "zh-Hant-HK", "fr", ""]) {
      assert.equal(settingsText(tag).lang, resolvePhoneLocale(tag));
    }
  });

  it("gives every data-t label of the page a word in every locale", () => {
    const html = read("../desktop/pages/settings.html");
    const used = [...html.matchAll(/data-t="(\w+)"/g)].map((m) => m[1]);
    assert.ok(used.length > 20);
    for (const locale of PHONE_LOCALES) for (const key of used) assert.ok(key in settingsText(locale), locale + "." + key);
  });

  it("keeps the restart notice wording and avoids the banned terms", () => {
    assert.equal(settingsText("ko").pendingNotice, "저장한 설정은 서버를 다시 시작하면 적용됩니다.");
    const banned = /무료|免费|免費|free mode|for free|free path|앱 크레딧|app credits?|积分|積分|구독|订阅|訂閱|subscription/i;
    for (const locale of PHONE_LOCALES) for (const [key, value] of Object.entries(settingsText(locale))) assert.doesNotMatch(String(value), banned, locale + "." + key);
  });
});
