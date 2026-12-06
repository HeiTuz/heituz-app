import type { Locale } from "./locale";

/**
 * The words of the credit surfaces (plan v2 P4 BC): the short confirmation of a firm credit price, the provisional price, the raise of the
 * one-run limit, the way back from the payment page, the beta exit, the line after a run and the settings block's additions. One plain
 * `Record<Locale, string>` per sentence, so the terminology gate reads each as it is; a screen picks one by key and locale (`uiCreditText`).
 * `{n}`, `{m}`, `{have}`, `{after}`, `{need}`, `{model}` and `{date}` are filled by the caller. Nothing here is a free path, a top-up, pressure
 * or scarcity: what HeiTuz sells is credits, and a price that is only a start is never called a limit.
 */

const table = {
  // ---- the short confirmation of a firm credit price (one credit step) ----
  compactTitle: {
    ko: "{n} 크레딧을 사용해 만들까요?",
    en: "Use {n} credits to make this?",
    "zh-Hans": "使用 {n} 点数来生成吗？",
    "zh-Hant": "使用 {n} 點數來生成嗎？",
  },
  compactModel: {
    ko: "{model} · {n}장",
    en: "{model} · {n} image(s)",
    "zh-Hans": "{model} · {n} 张",
    "zh-Hant": "{model} · {n} 張",
  },
  compactBalance: {
    ko: "잔액 {have} → {after}",
    en: "Balance {have} → {after}",
    "zh-Hans": "余额 {have} → {after}",
    "zh-Hant": "餘額 {have} → {after}",
  },
  compactConfirm: {
    ko: "{n} 크레딧으로 만들기",
    en: "Make it for {n} credits",
    "zh-Hans": "用 {n} 点数生成",
    "zh-Hant": "用 {n} 點數生成",
  },
  // ---- the same words when the price is a ceiling (the server may charge less) ----
  compactTitleUpTo: {
    ko: "최대 {n} 크레딧을 사용해 만들까요?",
    en: "Use up to {n} credits to make this?",
    "zh-Hans": "最多使用 {n} 点数来生成吗？",
    "zh-Hant": "最多使用 {n} 點數來生成嗎？",
  },
  compactBalanceUpTo: {
    ko: "잔액 {have} → {after} 이상",
    en: "Balance {have} → {after} or more",
    "zh-Hans": "余额 {have} → 至少 {after}",
    "zh-Hant": "餘額 {have} → 至少 {after}",
  },
  compactConfirmUpTo: {
    ko: "최대 {n} 크레딧으로 만들기",
    en: "Make it for up to {n} credits",
    "zh-Hans": "最多用 {n} 点数生成",
    "zh-Hant": "最多用 {n} 點數生成",
  },
  fullAmountUpTo: {
    ko: "이번 실행에 최대 {n} 크레딧을 사용해요",
    en: "This run uses up to {n} credits",
    "zh-Hans": "本次运行最多使用 {n} 点数",
    "zh-Hant": "本次執行最多使用 {n} 點數",
  },
  details: {
    ko: "자세히",
    en: "Details",
    "zh-Hans": "详情",
    "zh-Hant": "詳情",
  },
  runMax: {
    ko: "이번 실행 최대 {n} 크레딧",
    en: "Up to {n} credits for this run",
    "zh-Hans": "本次最多 {n} 点数",
    "zh-Hant": "本次最多 {n} 點數",
  },
  // ---- the full dialog's amount line (several steps) ----
  fullAmount: {
    ko: "이번 실행에 {n} 크레딧을 사용해요",
    en: "This run uses {n} credits",
    "zh-Hans": "本次运行将使用 {n} 点数",
    "zh-Hant": "本次執行將使用 {n} 點數",
  },
  fullBalance: {
    ko: "잔액 {have} → {after}",
    en: "Balance {have} → {after}",
    "zh-Hans": "余额 {have} → {after}",
    "zh-Hant": "餘額 {have} → {after}",
  },
  // ---- a price that is only a start (provisional) ----
  provisionalFrom: {
    ko: "약 {n} 크레딧부터",
    en: "From about {n} credits",
    "zh-Hans": "约 {n} 点数起",
    "zh-Hant": "約 {n} 點數起",
  },
  provisionalMore: {
    ko: "프롬프트 길이에 따라 더 들 수 있어요",
    en: "It can cost more depending on the length of the prompt",
    "zh-Hans": "视提示词的长度，可能需要更多点数",
    "zh-Hant": "視提示詞的長度，可能需要更多點數",
  },
  provisionalBalance: {
    ko: "잔액 {have} · 예상 {n} 이상",
    en: "Balance {have} · estimated {n} or more",
    "zh-Hans": "余额 {have} · 预计 {n} 以上",
    "zh-Hant": "餘額 {have} · 預計 {n} 以上",
  },
  provisionalAck: {
    ko: "프롬프트 길이에 따라 크레딧이 더 들 수 있다는 것을 알아요",
    en: "I understand it can use more credits depending on the length of the prompt",
    "zh-Hans": "我知道视提示词的长度，点数可能会更多",
    "zh-Hant": "我知道視提示詞的長度，點數可能會更多",
  },
  provisionalReason: {
    ko: "위 확인란을 체크하면 만들 수 있어요",
    en: "Tick the box above to go ahead",
    "zh-Hans": "勾选上方确认框后即可生成",
    "zh-Hant": "勾選上方確認框後即可產生",
  },
  provisionalConfirm: {
    ko: "약 {n} 크레딧부터 만들기",
    en: "Make it from about {n} credits",
    "zh-Hans": "约 {n} 点数起生成",
    "zh-Hant": "約 {n} 點數起產生",
  },
  // ---- the limit of one run ----
  raiseCap: {
    ko: "이번 실행 상한을 {n} 크레딧으로 올리기",
    en: "Raise the limit of this run to {n} credits",
    "zh-Hans": "将本次运行的上限提高到 {n} 点数",
    "zh-Hant": "將本次執行的上限提高到 {n} 點數",
  },
  // ---- back from the payment page ----
  paying: {
    ko: "결제 확인 중",
    en: "Checking your payment",
    "zh-Hans": "正在确认付款",
    "zh-Hant": "正在確認付款",
  },
  payingHint: {
    ko: "결제를 마치고 이 창으로 돌아오면 잔액을 다시 확인해요.",
    en: "Come back to this window after paying and the balance is checked again.",
    "zh-Hans": "付款后回到此窗口，会重新确认余额。",
    "zh-Hant": "付款後回到此視窗，會重新確認餘額。",
  },
  resumeReady: {
    ko: "결제를 확인했어요. 이어서 실행할 수 있어요.",
    en: "Your payment is confirmed. You can continue.",
    "zh-Hans": "已确认付款，可以继续运行。",
    "zh-Hant": "已確認付款，可以繼續執行。",
  },
  resumeConfirm: {
    ko: "이어서 실행 · {n} 크레딧",
    en: "Continue · {n} credits",
    "zh-Hans": "继续运行 · {n} 点数",
    "zh-Hant": "繼續執行 · {n} 點數",
  },
  resumeConfirmFrom: {
    ko: "이어서 실행 · 약 {n} 크레딧부터",
    en: "Continue · from about {n} credits",
    "zh-Hans": "继续运行 · 约 {n} 点数起",
    "zh-Hant": "繼續執行 · 約 {n} 點數起",
  },
  // ---- the beta exit ----
  betaCopyHint: {
    ko: "이 계정은 아직 크레딧 베타에 등록되지 않았어요. 계정 ID를 복사해 베타 담당자에게 전해 주세요.",
    en: "This account is not registered for the credit beta yet. Copy the account ID and send it to the beta contact.",
    "zh-Hans": "此账号尚未登记为点数测试用户。请复制账号 ID 并发给测试负责人。",
    "zh-Hant": "此帳號尚未登記為點數測試使用者。請複製帳號 ID 並傳給測試負責人。",
  },
  betaApply: {
    ko: "베타 신청하기",
    en: "Apply for the beta",
    "zh-Hans": "申请测试",
    "zh-Hant": "申請測試",
  },
  // ---- after a run ----
  afterRun: {
    ko: "약 {n} 크레딧 사용(예상) · 잔액 {m}",
    en: "About {n} credits used (estimated) · Balance {m}",
    "zh-Hans": "约使用 {n} 点数（预计）· 余额 {m}",
    "zh-Hant": "約使用 {n} 點數（預計）· 餘額 {m}",
  },
  afterRunHeld: {
    ko: "결과를 확인하는 동안 크레딧이 임시 보류될 수 있어요 · 잔액 {m}",
    en: "Credits may be on temporary hold while the result is checked · Balance {m}",
    "zh-Hans": "确认结果期间，点数可能会被临时保留 · 余额 {m}",
    "zh-Hant": "確認結果期間，點數可能會被暫時保留 · 餘額 {m}",
  },
  stepCredits: {
    ko: "약 {n} 크레딧 사용(예상)",
    en: "About {n} credits used (estimated)",
    "zh-Hans": "约使用 {n} 点数（预计）",
    "zh-Hant": "約使用 {n} 點數（預計）",
  },
  // ---- the form's cost line ----
  quoteNone: {
    ko: "견적 없음",
    en: "No quote",
    "zh-Hans": "暂无报价",
    "zh-Hant": "暫無報價",
  },
  loginInline: {
    ko: "HeiTuz 로그인",
    en: "Sign in to HeiTuz",
    "zh-Hans": "登录 HeiTuz",
    "zh-Hant": "登入 HeiTuz",
  },
  // ---- the settings' credit block ----
  // The count is made on the cheapest model that has a stated price (creditPlanModel `sampleImagesOf`): the words say so, so the number is not read as what
  // the model the person mostly uses would make.
  planSample: {
    ko: "가장 저렴한 모델로 약 {n}장",
    en: "About {n} images on the lowest-priced model",
    "zh-Hans": "按最低价模型约 {n} 张",
    "zh-Hant": "按最低價模型約 {n} 張",
  },
  planSampleFrom: {
    ko: "가장 저렴한 모델로 약 {n}장까지",
    en: "Up to about {n} images on the lowest-priced model",
    "zh-Hans": "按最低价模型最多约 {n} 张",
    "zh-Hant": "按最低價模型最多約 {n} 張",
  },
  cancelAndExpiry: {
    ko: "해지는 언제든 할 수 있어요. 남은 크레딧은 표시된 만료일까지 쓸 수 있어요.",
    en: "You can cancel at any time. Remaining credits can be used until the expiry date shown.",
    "zh-Hans": "随时可以取消。剩余点数可在所示到期日之前使用。",
    "zh-Hant": "隨時可以取消。剩餘點數可在所示到期日之前使用。",
  },
} satisfies Record<string, Record<Locale, string>>;

export type UiCreditKey = keyof typeof table;

/** The words of a key in a language, `{name}` placeholders filled from `vars`. Named for what it returns: the i18n dictionary contract reads every `t(...)` call as a JSON key. */
export function uiCreditText(locale: Locale, key: UiCreditKey, vars?: Readonly<Record<string, string | number>>): string {
  const text: string = table[key][locale];
  return vars ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole)) : text;
}
