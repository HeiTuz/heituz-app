import type { Locale } from "./locale";

/**
 * The words the redesign adds to the feedback surfaces (plan v2 P4 B2a): the toast a first result opens with and the one a result finished
 * on another screen carries, the quiet second action of the "account limit" card, and the credit lines of a request in doubt. One plain
 * `Record<Locale, string>` per sentence so the terminology gate reads each as it is; a screen picks one by name and locale. The older
 * feedback words (the toasts, the error cards, the connection strip) stay in the four dictionaries.
 */

export const uiFeedbackSavedToLibrary = {
  ko: "라이브러리에 저장됨",
  en: "Saved to your library",
  "zh-Hans": "已保存到作品库",
  "zh-Hant": "已儲存到作品庫",
} satisfies Record<Locale, string>;

export const uiFeedbackView = {
  ko: "보기",
  en: "View",
  "zh-Hans": "查看",
  "zh-Hant": "檢視",
} satisfies Record<Locale, string>;

/** The second action of the "account limit reached" card: go on with a credit model. `{n}` is the credits one image takes. */
export const uiFeedbackCreditAlternative = {
  ko: "크레딧 모델로 이어서 만들기 · 약 {n} 크레딧",
  en: "Continue with a credit model · about {n} credits",
  "zh-Hans": "改用点数模型继续生成 · 约 {n} 点数",
  "zh-Hant": "改用點數模型繼續生成 · 約 {n} 點數",
} satisfies Record<Locale, string>;

/** The same, where the model's price is a start (a long prompt or many references can cost more). */
export const uiFeedbackCreditAlternativeFrom = {
  ko: "크레딧 모델로 이어서 만들기 · 약 {n} 크레딧부터",
  en: "Continue with a credit model · from about {n} credits",
  "zh-Hans": "改用点数模型继续生成 · 约 {n} 点数起",
  "zh-Hant": "改用點數模型繼續生成 · 約 {n} 點數起",
} satisfies Record<Locale, string>;

/** What to do next with a request in doubt that was paid in credits: look at the balance where it is shown. */
export const uiFeedbackHoldCreditsNext = {
  ko: "설정의 크레딧에서 잔액을 확인한 뒤, 이 목록에서 지우거나 새로 생성하세요.",
  en: "Check your balance under Credits in Settings, then remove this from the list or generate anew.",
  "zh-Hans": "先在设置的点数中查看余额，再从列表中移除，或重新生成。",
  "zh-Hant": "先在設定的點數中查看餘額，再從清單中移除，或重新生成。",
} satisfies Record<Locale, string>;

/** The button of a request in doubt that opens the credits block of the settings. */
export const uiFeedbackHoldViewCredits = {
  ko: "크레딧 보기",
  en: "View credits",
  "zh-Hans": "查看点数",
  "zh-Hant": "查看點數",
} satisfies Record<Locale, string>;

/** `{n}` filled in, the way every table of this module is read. */
export function uiFeedbackText(table: Record<Locale, string>, locale: Locale, vars: Record<string, string | number> = {}): string {
  return Object.entries(vars).reduce((text, [name, value]) => text.split(`{${name}}`).join(String(value)), table[locale]);
}
