import ko from "./ko.json";
import en from "./en.json";
import zhHant from "./zh-Hant.json";
import zhHans from "./zh-Hans.json";
import { loadSystemLocale, type Locale } from "./locale";

const dictionaries = { ko, en, "zh-Hant": zhHant, "zh-Hans": zhHans } as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRec = Record<string, any>;

function getPath(obj: AnyRec, path: string): unknown {
  return path.split(".").reduce<unknown>((o, k) => {
    if (o == null) return undefined;
    return (o as AnyRec)[k];
  }, obj);
}

function format(str: string, vars: Record<string, string | number>): string {
  return str.replace(/\{(\w+)\}/g, (_m, k: string) =>
    k in vars ? String(vars[k]) : `{${k}}`,
  );
}

export function translate(
  locale: Locale,
  key: string,
  vars?: Record<string, string | number>,
): string {
  const primary = getPath(dictionaries[locale], key);
  const fallback =
    typeof primary === "string" ? primary : getPath(dictionaries.en, key);
  const raw = typeof fallback === "string" ? fallback : key;
  return vars ? format(raw, vars) : raw;
}

/**
 * For plain modules that Node-side tests bundle: the app store (and its Vite-only imports) stays out of the chain, so the locale
 * is the stored choice (`setLocale` saves it on every change) instead of the store's field.
 */
export function translateStored(key: string, vars?: Record<string, string | number>): string {
  return translate(loadSystemLocale(), key, vars);
}
