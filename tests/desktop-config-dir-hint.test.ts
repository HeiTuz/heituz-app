import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { displayPath, SETTINGS_TEXT_LOCALES, settingsText } from "../desktop/lib/settings-text.mjs";
import { resolveConfigDir } from "../lib/appPaths.ts";

/** Linux stage 3 (c): the settings folder hint shows this machine's default folder, not the macOS one. */
const UI_LOCALES = ["en", "ko", "zh-Hans", "zh-Hant"];
const uiText = (locale: string) => JSON.parse(readFileSync(join(import.meta.dirname, "..", "ui", "src", "i18n", `${locale}.json`), "utf8"));

describe("settings folder hint", () => {
  it("shows the folder resolveConfigDir gives on each platform, under ~ when it is in the home folder", () => {
    const cases = [
      { platform: "linux", home: "/home/box", shown: "~/.heituz" },
      { platform: "darwin", home: "/Users/u", shown: "~/Library/Application Support/HeiTuz" },
    ] as const;
    for (const { platform, home, shown } of cases) {
      const configDir = resolveConfigDir({}, home, platform);
      for (const locale of SETTINGS_TEXT_LOCALES) {
        const text = settingsText(locale, { configDir, home });
        assert.ok(text.configDirHint.includes(shown), `${platform}/${locale}: ${text.configDirHint}`);
        assert.ok(!text.configDirHint.includes("{path}"), `${platform}/${locale}`);
        assert.equal(text.configDirPlaceholder, shown);
      }
    }
    assert.ok(!settingsText("en", { configDir: "/home/box/.heituz", home: "/home/box" }).configDirHint.includes("Library"));
  });

  it("keeps a folder outside home, or one set by IMGGEN2_CONFIG_DIR, as it is", () => {
    const configDir = resolveConfigDir({ IMGGEN2_CONFIG_DIR: "/srv/imggen2" }, "/home/box", "linux");
    assert.equal(configDir, "/srv/imggen2");
    assert.ok(settingsText("ko", { configDir, home: "/home/box" }).configDirHint.includes("/srv/imggen2"));
    assert.equal(displayPath("/home/boxer/x", "/home/box"), "/home/boxer/x", "a sibling folder is not shortened");
    assert.equal(displayPath("/home/box", "/home/box"), "~");
    assert.equal(displayPath("", "/home/box"), "");
  });

  it("never leaves an empty hint when the folder is not known", () => {
    for (const locale of SETTINGS_TEXT_LOCALES) {
      const text = settingsText(locale);
      assert.ok(text.configDirHint.length > 0 && !text.configDirHint.includes("{path}"), locale);
      assert.ok(text.configDirPlaceholder.length > 0, locale);
    }
  });

  it("the app window's hint takes the folder from the desktop in all four locales, with a fallback for an older desktop", () => {
    for (const locale of UI_LOCALES) {
      const paths = uiText(locale).settings.desktop.paths.configDir;
      assert.ok(paths.hint.includes("{path}"), locale);
      assert.ok(!paths.hint.includes("Library"), locale);
      assert.ok(typeof paths.hintUnknown === "string" && paths.hintUnknown.length > 0 && !paths.hintUnknown.includes("{path}"), locale);
    }
    const rows = readFileSync(join(import.meta.dirname, "..", "ui", "src", "components", "settings", "DesktopPathRows.tsx"), "utf8");
    assert.match(rows, /info\?\.defaultConfigDir/);
  });

  it("the settings window gets the folder from the main process, not from its HTML", () => {
    const html = readFileSync(join(import.meta.dirname, "..", "desktop", "pages", "settings.html"), "utf8");
    assert.ok(!html.includes("Library/Application Support"));
    const ipc = readFileSync(join(import.meta.dirname, "..", "desktop", "lib", "ipc.mjs"), "utf8");
    assert.match(ipc, /settingsText\(app\.getLocale\(\), \{ configDir: actions\.defaultConfigDir/);
  });
});
