export type Locale = "ko" | "en" | "zh-Hant" | "zh-Hans";

export const SUPPORTED_LOCALES: readonly Locale[] = ["ko", "en", "zh-Hant", "zh-Hans"];

/** Explicit choices win. Callers without a system language retain the English fallback. */
export function loadLocale(systemLanguage = ""): Locale {
  try {
    const raw = localStorage.getItem("imggen2.locale");
    if (raw === "ko" || raw === "en" || raw === "zh-Hant" || raw === "zh-Hans") return raw;
  } catch { /* storage disabled */ }
  const language = systemLanguage.toLowerCase();
  if (/^ko(?:-|$)/.test(language)) return "ko";
  if (/^zh(?:-|$)/.test(language)) return /hant|-tw|-hk|-mo/.test(language) ? "zh-Hant" : "zh-Hans";
  return "en";
}

export function loadSystemLocale(): Locale {
  return loadLocale(typeof navigator === "undefined" ? "" : navigator.language);
}

export function saveLocale(locale: Locale): void {
  try { localStorage.setItem("imggen2.locale", locale); }
  catch { /* storage disabled */ }
}
