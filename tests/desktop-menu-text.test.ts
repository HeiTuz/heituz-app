import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MENU_LOCALES, fillText, menuText } from "../desktop/lib/menu-text.mjs";
import { initialUpdateState, reduceUpdateState, tooltipSuffix, trayUpdateItem } from "../desktop/lib/update-state.mjs";

const flatten = (value: unknown, prefix = ""): Record<string, string> =>
  Object.entries(value as Record<string, unknown>).reduce((acc, [key, item]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof item === "string" ? { ...acc, [path]: item } : { ...acc, ...flatten(item, path) };
  }, {} as Record<string, string>);

describe("desktop menu text", () => {
  it("keeps the same keys and placeholders in all four locales", () => {
    const en = flatten(menuText("en"));
    for (const locale of MENU_LOCALES) {
      const text = flatten(menuText(locale));
      assert.deepEqual(Object.keys(text).sort(), Object.keys(en).sort(), locale);
      for (const [key, value] of Object.entries(text)) {
        assert.deepEqual(value.match(/\{\w+\}/g)?.sort(), en[key].match(/\{\w+\}/g)?.sort(), `${locale} ${key}`);
        assert.ok(value.trim().length > 0, `${locale} ${key}`);
      }
    }
  });

  it("avoids the banned pricing words and resolves OS locale tags", () => {
    for (const locale of MENU_LOCALES) {
      assert.doesNotMatch(Object.values(flatten(menuText(locale))).join("\n"), /무료|구독|충전|免费|訂閱|订阅|充值|免費/);
    }
    assert.equal(menuText("ko-KR"), menuText("ko"));
    assert.equal(menuText("zh-TW"), menuText("zh-Hant"));
    assert.equal(menuText("zh-CN"), menuText("zh-Hans"));
    assert.equal(menuText("fr"), menuText("en"));
  });

  it("shows Korean labels for the app menu, tray menu and update items", () => {
    const ko = menuText("ko");
    assert.equal(ko.menu.quit, "HeiTuz 종료");
    assert.equal(ko.menu.restartServer, "서버 다시 시작");
    assert.equal(ko.tray.running, "서버 실행 중");
    assert.equal(ko.popup.open, "HeiTuz 열기");
    const available = reduceUpdateState(initialUpdateState({ active: true, currentVersion: "3.16.1" }), { type: "available", version: "3.17.0" });
    assert.equal(trayUpdateItem(available, "ko-KR")?.label, "업데이트 v3.17.0 다운로드");
    assert.equal(trayUpdateItem({ ...available, phase: "downloaded" }, "ko")?.label, "다시 시작하여 업데이트 (v3.17.0)");
    assert.equal(tooltipSuffix({ ...available, phase: "downloaded" }, "ko"), " — 업데이트 v3.17.0 준비됨");
    assert.equal(trayUpdateItem(available)?.label, "Download Update v3.17.0");
  });

  it("fills placeholders and leaves unknown ones empty", () => {
    assert.equal(fillText("v{version} {x}", { version: "1" }), "v1 ");
  });
});
