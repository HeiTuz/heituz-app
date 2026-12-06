import { useCallback } from "react";
import { useAppStore } from "../../store/useAppStore";
import { segmentEditText, type SegmentEditKey } from "../../i18n/segmentEdit";

export type SegmentEditT = (key: SegmentEditKey, vars?: Record<string, string | number>) => string;

/** The partial-edit dialog's translator: re-renders on a language change like `useI18n`, over this dialog's own table. */
export function useSegmentEditText(): SegmentEditT {
  const locale = useAppStore(state => state.locale);
  return useCallback((key, vars) => segmentEditText(locale, key, vars), [locale]);
}
