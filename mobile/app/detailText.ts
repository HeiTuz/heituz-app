import type { Translate } from "../../ui/src/components/canvas-mode/retouch/faceRows";
import type { AppLocale } from "./i18nCore";
import { DETAIL_TEXT, type DetailKey } from "./detailTextTable";

const prefix = "canvas.retouch.";

/** 인물 탭 문구를 로케일별로 읽는 번역 함수. 데스크톱 faceRows·skinRows가 받는 Translate와 같은 형태다. */
export function textFor(locale: AppLocale): Translate {
  const table: Record<string, string> = DETAIL_TEXT[locale];
  return (key, vars = {}) => {
    const text = table[key.startsWith(prefix) ? key.slice(prefix.length) : key] ?? key;
    return text.replace(/\{(\w+)\}/g, (match, name: string) => String(vars[name] ?? match));
  };
}

export const detailWord = (locale: AppLocale, key: DetailKey): string => DETAIL_TEXT[locale][key];
