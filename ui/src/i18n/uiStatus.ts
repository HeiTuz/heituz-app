import type { Locale } from "./locale";

/**
 * The visible label of each status tone (components/ui/feedback: StatusNote, StatusMark). A status is never told by colour alone, so every
 * tone carries one of these next to its icon. One table per tone so the terminology gate reads each as a plain Record<Locale, string>.
 */
export type StatusTone = "error" | "warning" | "done" | "info" | "progress" | "stalled";

export const uiStatusError = {
  ko: "오류",
  en: "Error",
  "zh-Hans": "错误",
  "zh-Hant": "錯誤",
} satisfies Record<Locale, string>;

export const uiStatusWarning = {
  ko: "주의",
  en: "Warning",
  "zh-Hans": "注意",
  "zh-Hant": "注意",
} satisfies Record<Locale, string>;

export const uiStatusDone = {
  ko: "완료",
  en: "Done",
  "zh-Hans": "完成",
  "zh-Hant": "完成",
} satisfies Record<Locale, string>;

export const uiStatusInfo = {
  ko: "안내",
  en: "Info",
  "zh-Hans": "提示",
  "zh-Hant": "提示",
} satisfies Record<Locale, string>;

export const uiStatusProgress = {
  ko: "진행 중",
  en: "In progress",
  "zh-Hans": "进行中",
  "zh-Hant": "進行中",
} satisfies Record<Locale, string>;

export const uiStatusStalled = {
  ko: "응답 지연",
  en: "Not responding",
  "zh-Hans": "响应延迟",
  "zh-Hant": "回應延遲",
} satisfies Record<Locale, string>;

const labels: Record<StatusTone, Record<Locale, string>> = {
  error: uiStatusError,
  warning: uiStatusWarning,
  done: uiStatusDone,
  info: uiStatusInfo,
  progress: uiStatusProgress,
  stalled: uiStatusStalled,
};

/** The label of a tone in a language. Named for what it returns: the i18n dictionary contract reads every `t(...)` call as a JSON key. */
export function uiStatusLabel(locale: Locale, tone: StatusTone): string {
  return labels[tone][locale];
}
