import type { Locale } from "./locale";

/**
 * The words of the model picker and the create form's option chips (plan v2 P4 B3a): the two sections of the list, the line that says what an
 * account row costs, the folded limit label, and the hints of the chips and of the footer summary that jump to a control. A row's billing
 * badge, its price line for a credit row and its value line are the dictionary's and `uiCreditState`'s words, so the list and the cost line say
 * the same thing. One plain `Record<Locale, string>` per sentence, so the terminology gate reads each as it is; a screen picks one by key and
 * locale (`uiModelPickerText`). `{name}` is filled by the caller.
 */

const table = {
  // ---- the two sections of the model list (decision O4) ----
  sectionAccount: {
    ko: "내 계정",
    en: "My account",
    "zh-Hans": "我的账号",
    "zh-Hant": "我的帳號",
  },
  sectionCredits: {
    ko: "크레딧 모델",
    en: "Credit models",
    "zh-Hans": "点数模型",
    "zh-Hant": "點數模型",
  },
  // ---- the price line of a row that bills the user's own account ----
  accountPrice: {
    ko: "크레딧은 쓰지 않아요",
    en: "No credits are used",
    "zh-Hans": "不会使用点数",
    "zh-Hant": "不會使用點數",
  },
  limitLabel: {
    ko: "한계",
    en: "Limit",
    "zh-Hans": "限制",
    "zh-Hant": "限制",
  },
  // ---- the option chips under the model, and the footer summary ----
  chipsLabel: {
    ko: "자주 바꾸는 옵션",
    en: "Options you change often",
    "zh-Hans": "常用选项",
    "zh-Hant": "常用選項",
  },
  chipJump: {
    ko: "{name} 설정으로 이동",
    en: "Go to the {name} setting",
    "zh-Hans": "前往{name}设置",
    "zh-Hant": "前往{name}設定",
  },
  chipFixed: {
    ko: "이 모델에서는 바꿀 수 없어요",
    en: "This model does not let you change it",
    "zh-Hans": "此模型不能更改",
    "zh-Hant": "此模型不能更改",
  },
  summaryJump: {
    ko: "{name} 바꾸기",
    en: "Change {name}",
    "zh-Hans": "更改{name}",
    "zh-Hant": "更改{name}",
  },
} satisfies Record<string, Record<Locale, string>>;

export type UiModelPickerKey = keyof typeof table;

/** The words of a key in a language, `{name}` placeholders filled from `vars`. Named for what it returns: the i18n dictionary contract reads every `t(...)` call as a JSON key. */
export function uiModelPickerText(locale: Locale, key: UiModelPickerKey, vars?: Readonly<Record<string, string | number>>): string {
  const text: string = table[key][locale];
  return vars ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole)) : text;
}
