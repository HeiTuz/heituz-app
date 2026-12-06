import type { Locale } from "../i18n/locale";

/** The app's four locales mapped to astryx catalog ids. astryx only localizes its own strings (menu, dialog, palette). */
export const ASTRYX_LOCALE: Record<Locale, string> = {
  ko: "ko-KR",
  en: "en",
  "zh-Hans": "zh-CN",
  "zh-Hant": "zh-TW",
};

/** Dynamic so a locale's catalog is only fetched when the app is in that locale (en is built in). */
export async function loadAstryxMessages(locale: Locale): Promise<Record<string, unknown> | undefined> {
  switch (locale) {
    case "ko":
      return { "ko-KR": (await import("@astryxdesign/core/locales/ko-KR.generated.js")).default };
    case "zh-Hans":
      return { "zh-CN": (await import("@astryxdesign/core/locales/zh-CN.generated.js")).default };
    case "zh-Hant":
      return { "zh-TW": (await import("@astryxdesign/core/locales/zh-TW.generated.js")).default };
    default:
      return undefined;
  }
}
