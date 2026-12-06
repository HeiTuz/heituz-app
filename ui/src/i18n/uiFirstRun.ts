import type { UIMode } from "../types";
import type { Locale } from "./locale";

/**
 * The words of the shell and first-run changes (plan v2 P3-A): the "back to" label of the settings, the card that follows a first
 * connection, the first-create block of the plan dialog, and the node-mode hint of the builder and library tabs. One plain
 * `Record<Locale, string>` per sentence so the terminology gate reads each as it is; a screen picks one by name and locale.
 */

// ---- the settings' close button: "back to <the screen the settings were opened over>" ----

export const uiFirstRunBackHome = {
  ko: "홈으로 돌아가기",
  en: "Back to Home",
  "zh-Hans": "返回首页",
  "zh-Hant": "返回首頁",
} satisfies Record<Locale, string>;

export const uiFirstRunBackCreate = {
  ko: "만들기로 돌아가기",
  en: "Back to Create",
  "zh-Hans": "返回制作",
  "zh-Hant": "返回製作",
} satisfies Record<Locale, string>;

export const uiFirstRunBackStyles = {
  ko: "스타일로 돌아가기",
  en: "Back to Styles",
  "zh-Hans": "返回风格",
  "zh-Hant": "返回風格",
} satisfies Record<Locale, string>;

export const uiFirstRunBackAgent = {
  ko: "에이전트로 돌아가기",
  en: "Back to Agent",
  "zh-Hans": "返回智能体",
  "zh-Hant": "返回智慧代理",
} satisfies Record<Locale, string>;

export const uiFirstRunBackEdit = {
  ko: "편집으로 돌아가기",
  en: "Back to Edit",
  "zh-Hans": "返回编辑",
  "zh-Hant": "返回編輯",
} satisfies Record<Locale, string>;

export const uiFirstRunBackLibrary = {
  ko: "라이브러리로 돌아가기",
  en: "Back to Library",
  "zh-Hans": "返回作品库",
  "zh-Hant": "返回作品庫",
} satisfies Record<Locale, string>;

export const uiFirstRunBackWorkflows = {
  ko: "워크플로로 돌아가기",
  en: "Back to Workflows",
  "zh-Hans": "返回工作流",
  "zh-Hant": "返回工作流程",
} satisfies Record<Locale, string>;

export const uiFirstRunBackAssets = {
  ko: "에셋으로 돌아가기",
  en: "Back to Assets",
  "zh-Hans": "返回素材",
  "zh-Hant": "返回素材",
} satisfies Record<Locale, string>;

const BACK: Record<UIMode, Record<Locale, string>> = {
  home: uiFirstRunBackHome,
  classic: uiFirstRunBackCreate,
  styles: uiFirstRunBackStyles,
  agent: uiFirstRunBackAgent,
  "photo-edit": uiFirstRunBackEdit,
  library: uiFirstRunBackLibrary,
  node: uiFirstRunBackWorkflows,
  "asset-gen": uiFirstRunBackAssets,
};

/** The settings' close button: where it goes back to, by the (normalized) screen under the settings. */
export function settingsBackLabel(locale: Locale, mode: UIMode): string {
  return BACK[mode][locale];
}

// ---- what follows a first connection ----

export const uiFirstRunConnectedTitle = {
  ko: "계정이 연결됐어요",
  en: "Your account is connected",
  "zh-Hans": "账号已连接",
  "zh-Hant": "帳號已連線",
} satisfies Record<Locale, string>;

export const uiFirstRunFirstImage = {
  ko: "첫 이미지 만들기",
  en: "Make your first image",
  "zh-Hans": "生成第一张图片",
  "zh-Hant": "生成第一張圖片",
} satisfies Record<Locale, string>;

export const uiFirstRunAnotherAccount = {
  ko: "다른 계정도 연결",
  en: "Connect another account",
  "zh-Hans": "再连接其他账号",
  "zh-Hant": "再連線其他帳號",
} satisfies Record<Locale, string>;

// ---- the first-create block at the top of the plan dialog ----

export const uiFirstRunPlanLead = {
  ko: "처음 만드는 이미지예요. 지금 기본값은 아래와 같아요.",
  en: "This is your first image. Your current defaults are below.",
  "zh-Hans": "这是你的第一张图片。当前默认设置如下。",
  "zh-Hant": "這是你的第一張圖片。目前的預設設定如下。",
} satisfies Record<Locale, string>;

export const uiFirstRunPlanChange = {
  ko: "설정 바꾸기",
  en: "Change settings",
  "zh-Hans": "更改设置",
  "zh-Hant": "變更設定",
} satisfies Record<Locale, string>;

// ---- the builder and library tabs in the workflow screen ----

export const uiFirstRunPickNode = {
  ko: "노드를 먼저 고르세요",
  en: "Select a node first",
  "zh-Hans": "请先选择一个节点",
  "zh-Hant": "請先選擇一個節點",
} satisfies Record<Locale, string>;

export const uiFirstRunNodeNoPrompt = {
  ko: "이 노드에는 프롬프트를 넣을 수 없어요",
  en: "This node has no prompt to add to",
  "zh-Hans": "此节点没有可插入的提示词",
  "zh-Hant": "此節點沒有可插入的提示詞",
} satisfies Record<Locale, string>;
