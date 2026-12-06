import { useAppStore } from "../store/useAppStore";
import { translate } from "./translate";

export type { Locale } from "./locale";
export { loadLocale, loadSystemLocale, saveLocale, SUPPORTED_LOCALES } from "./locale";
export { translate } from "./translate";

/**
 * Module-level translator — works outside React components (e.g. inside zustand
 * store actions, timers, async callbacks). Reads the current locale from the
 * store at call time so switching languages re-translates without caching stale
 * strings.
 */
export function t(key: string, vars?: Record<string, string | number>): string {
  const locale = useAppStore.getState().locale;
  return translate(locale, key, vars);
}

/**
 * React hook for components. Re-renders on locale change.
 */
export function useI18n() {
  const locale = useAppStore((s) => s.locale);
  return {
    locale,
    t: (key: string, vars?: Record<string, string | number>) =>
      translate(locale, key, vars),
  };
}
