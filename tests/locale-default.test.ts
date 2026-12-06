import assert from "node:assert/strict";
import test from "node:test";
import { loadLocale, loadSystemLocale } from "../ui/src/i18n/locale.ts";

const globals = globalThis as unknown as Record<string, unknown>;

/** Runs `body` with a stand-in `localStorage` and `navigator`, and puts the real ones back. */
function withBrowser(stored: string | null, language: string, body: () => void): void {
  const saved = { storage: Object.getOwnPropertyDescriptor(globals, "localStorage"), navigator: Object.getOwnPropertyDescriptor(globals, "navigator") };
  Object.defineProperty(globals, "localStorage", { configurable: true, value: { getItem: () => stored } });
  Object.defineProperty(globals, "navigator", { configurable: true, value: { language } });
  try { body(); } finally {
    for (const [name, descriptor] of [["localStorage", saved.storage], ["navigator", saved.navigator]] as const) {
      if (descriptor) Object.defineProperty(globals, name, descriptor); else delete globals[name];
    }
  }
}

test("the stored choice wins over the browser language", () => {
  withBrowser("en", "ko-KR", () => assert.equal(loadLocale(), "en"));
  withBrowser("zh-Hant", "en-US", () => assert.equal(loadLocale(), "zh-Hant"));
});

test("without a stored choice every browser starts with English menus", () => {
  withBrowser(null, "ko-KR", () => assert.equal(loadLocale(), "en"));
  withBrowser(null, "zh-TW", () => assert.equal(loadLocale(), "en"));
  withBrowser(null, "zh-CN", () => assert.equal(loadLocale(), "en"));
  withBrowser(null, "en-US", () => assert.equal(loadLocale(), "en"));
  withBrowser(null, "ja-JP", () => assert.equal(loadLocale(), "en"));
  withBrowser(null, "", () => assert.equal(loadLocale(), "en"));
});

test("the app's system-language entry point opens Korean on a Korean system", () => {
  withBrowser(null, "ko-KR", () => assert.equal(loadSystemLocale(), "ko"));
  withBrowser(null, "ko", () => assert.equal(loadSystemLocale(), "ko"));
});

test("an explicit language still wins at the system-language entry point", () => {
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    withBrowser(locale, "ko-KR", () => assert.equal(loadSystemLocale(), locale));
  }
});

test("the system-language entry point handles Chinese variants and unsupported languages", () => {
  for (const [language, expected] of [
    ["zh-TW", "zh-Hant"], ["zh-HK", "zh-Hant"], ["zh-Hant-TW", "zh-Hant"],
    ["zh-CN", "zh-Hans"], ["zh-Hans", "zh-Hans"], ["en-US", "en"], ["ja-JP", "en"],
  ]) {
    withBrowser(null, language, () => assert.equal(loadSystemLocale(), expected));
  }
});

test("invalid stored values do not prevent system-language selection", () => {
  withBrowser("invalid", "ko-KR", () => assert.equal(loadSystemLocale(), "ko"));
});

test("disabled storage does not prevent system-language selection", () => {
  withBrowser(null, "ko-KR", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true, get() { throw new DOMException("disabled", "SecurityError"); },
    });
    assert.equal(loadSystemLocale(), "ko");
  });
});
