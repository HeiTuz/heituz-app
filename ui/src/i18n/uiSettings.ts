import type { Locale } from "./locale";

/**
 * The words of the settings page that the redesign adds (plan v2 P4 B9): the five tabs that move between its blocks, and the lines of
 * the two account blocks. One plain `Record<Locale, string>` per sentence so the terminology gate reads each as it is; a screen picks one
 * by name and locale. The older settings words stay in the four dictionaries.
 */

// ---- the five tabs of the settings page ----

export const uiSettingsTabAccount = {
  ko: "계정",
  en: "Account",
  "zh-Hans": "账号",
  "zh-Hant": "帳號",
} satisfies Record<Locale, string>;

export const uiSettingsTabCredits = {
  ko: "크레딧",
  en: "Credits",
  "zh-Hans": "点数",
  "zh-Hant": "點數",
} satisfies Record<Locale, string>;

export const uiSettingsTabDefaults = {
  ko: "생성 기본값",
  en: "Generation defaults",
  "zh-Hans": "生成默认值",
  "zh-Hant": "生成預設值",
} satisfies Record<Locale, string>;

export const uiSettingsTabExternal = {
  ko: "외부 AI 도구",
  en: "External AI tools",
  "zh-Hans": "外部 AI 工具",
  "zh-Hant": "外部 AI 工具",
} satisfies Record<Locale, string>;

export const uiSettingsTabApp = {
  ko: "앱",
  en: "App",
  "zh-Hans": "应用",
  "zh-Hant": "應用程式",
} satisfies Record<Locale, string>;

// ---- the account blocks ----

export const uiSettingsPromptAccountLead = {
  ko: "프롬프트 다듬기는 위에서 연결한 ChatGPT·Grok 계정으로도 할 수 있어요. Claude Code로 다듬으려면 여기서 연결하세요.",
  en: "Prompt polishing can also run on the ChatGPT and Grok accounts you connected above. To polish with Claude Code, connect it here.",
  "zh-Hans": "提示词润色也可以使用上面已连接的 ChatGPT、Grok 账号。若要用 Claude Code 润色，请在这里连接。",
  "zh-Hant": "提示詞潤飾也可以使用上方已連線的 ChatGPT、Grok 帳號。若要用 Claude Code 潤飾，請在這裡連線。",
} satisfies Record<Locale, string>;

export const uiSettingsPromptViaImageAccount = {
  ko: "이미지 계정의 연결을 그대로 써요",
  en: "Uses the image account's connection",
  "zh-Hans": "沿用图像账号的连接",
  "zh-Hant": "沿用影像帳號的連線",
} satisfies Record<Locale, string>;
