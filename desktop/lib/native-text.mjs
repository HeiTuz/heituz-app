import en from "./locales/en.json" with { type: "json" };
import ko from "./locales/ko.json" with { type: "json" };
import zhHans from "./locales/zh-Hans.json" with { type: "json" };
import zhHant from "./locales/zh-Hant.json" with { type: "json" };
import { resolvePhoneLocale } from "./phone-text.mjs";

const TEXT = { en, ko, "zh-Hans": zhHans, "zh-Hant": zhHant };

export function nativeText(locale) {
  return TEXT[resolvePhoneLocale(locale)];
}

