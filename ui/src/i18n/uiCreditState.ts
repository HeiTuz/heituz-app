import type { Locale } from "./locale";

/**
 * The words behind a model row's facts (lib/modelRowFacts.ts): the one line that says what a row makes it worth choosing, and the
 * folded line that says its limit. The price line and the state of a credit row are the dictionary's `credit.row.*` and
 * `credit.cost.account`, which `creditRowOf` names. One table per line, so the terminology gate reads each as a plain
 * `Record<Locale, string>`. The model-specific strengths ("good at rendering text") are not here: they belong to the model list
 * that draws the rows (B3a), which has the capability data.
 */

export const uiCreditValueAccount = {
  ko: "내 AI 계정으로 만들어요",
  en: "Made with your own AI account",
  "zh-Hans": "使用你自己的 AI 账号生成",
  "zh-Hant": "使用你自己的 AI 帳號生成",
} satisfies Record<Locale, string>;

export const uiCreditValueCredits = {
  ko: "HeiTuz 크레딧으로 만들어요",
  en: "Made with HeiTuz credits",
  "zh-Hans": "使用 HeiTuz 点数生成",
  "zh-Hant": "使用 HeiTuz 點數生成",
} satisfies Record<Locale, string>;

export const uiCreditLimitAccount = {
  ko: "만드는 양은 내 AI 계정의 사용 한도를 따라요.",
  en: "How much you can make follows your AI account's usage limit.",
  "zh-Hans": "可生成的数量取决于你的 AI 账号的使用额度。",
  "zh-Hant": "可生成的數量取決於你的 AI 帳號的使用額度。",
} satisfies Record<Locale, string>;

export const uiCreditLimitCredits = {
  ko: "만들기 전에 크레딧을 확인하고, 잔액이 모자라면 알려 드려요.",
  en: "Credits are checked before anything is made, and you are told if the balance is short.",
  "zh-Hans": "生成前会先确认点数，余额不足时会提醒你。",
  "zh-Hant": "生成前會先確認點數，餘額不足時會提醒你。",
} satisfies Record<Locale, string>;

export const uiCreditLimitFrom = {
  ko: "프롬프트 길이에 따라 더 들 수 있어요.",
  en: "It can cost more depending on the length of the prompt.",
  "zh-Hans": "视提示词的长度，可能需要更多点数。",
  "zh-Hant": "視提示詞的長度，可能需要更多點數。",
} satisfies Record<Locale, string>;

export type CreditFactKey = "valueAccount" | "valueCredits" | "limitAccount" | "limitCredits" | "limitFrom";

const facts: Record<CreditFactKey, Record<Locale, string>> = {
  valueAccount: uiCreditValueAccount,
  valueCredits: uiCreditValueCredits,
  limitAccount: uiCreditLimitAccount,
  limitCredits: uiCreditLimitCredits,
  limitFrom: uiCreditLimitFrom,
};

/** The words of a fact key in a language. Named for what it returns: the i18n dictionary contract reads every `t(...)` call as a JSON key. */
export function uiCreditFactText(locale: Locale, key: CreditFactKey): string {
  return facts[key][locale];
}
