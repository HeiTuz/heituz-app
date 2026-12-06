import type { Locale } from "./locale";

/**
 * The words of the create screen (plan v2 B3b): the head and why "move to workflow" is off, the empty result and the "pick up where you left off"
 * card, the "from this image" chips, the folded "more" part of the form, the one account step in the generate slot, and the phone's prompt sheet.
 * Names the dictionary already has (the screen's name, the library, "connect an account", "check again") are read from the dictionary, not repeated here.
 * One table per language, checked against the Korean one by the type. Not called `t`: the dictionary contract reads `t(...)` calls as JSON keys.
 */
const ko = {
  headerDescription: "프롬프트를 쓰고 만들어 보세요. 결과를 보고 고쳐서 다시 만들 수 있어요.",
  workflowBlockedSurface: "지금 화면에서는 워크플로로 옮길 수 없어요",
  workflowBlockedMode: "영상이나 여러 장 만들기는 워크플로로 옮길 수 없어요",
  workflowBlockedProvider: "고른 모델은 워크플로로 옮길 수 없어요",
  workflowBlockedCount: "한 번에 여러 장을 만들면 워크플로로 옮길 수 없어요",
  workflowBlockedImageLane: "출력 압축이나 미리보기 옵션을 끄면 옮길 수 있어요",
  workflowBlockedInsertedPrompts: "끼워 넣은 프롬프트 블록을 빼면 옮길 수 있어요",
  workflowBlockedStoryboard: "스토리보드를 끄면 옮길 수 있어요",
  workflowBlockedElements: "고른 요소를 빼면 옮길 수 있어요",
  workflowBlockedUrlReference: "URL 참조를 빼면 옮길 수 있어요",
  emptyTitle: "아직 만든 이미지가 없어요",
  emptyBody: "프롬프트를 쓰고 생성을 누르면 결과가 여기에 나와요.",
  emptyAction: "프롬프트 쓰기",
  recentTitle: "최근 결과 이어서 보기",
  recentBody: "지난번에 만든 결과를 열고 거기서 이어서 만들 수 있어요.",
  recentAction: "이어서 보기",
  recentImageAlt: "최근 결과",
  moreSummary: "더 보기",
  readinessAction: "준비 상태 확인",
  basisLabel: "기준 이미지",
  basisChip: "{name} 이미지 기준",
  promptWrite: "프롬프트 쓰기",
  promptEdit: "프롬프트 고치기",
  promptSheetClose: "닫기",
  entryChecking: "확인 중",
  entryCheckingReason: "계정이 연결돼 있는지 확인하고 있어요",
  entryUnreadable: "확인 못 함",
  entryUnreadableReason: "계정 상태를 읽지 못했어요. 다시 확인해 보세요",
  entryCreditsReason: "계정을 연결하거나 크레딧 모델로 만들 수 있어요",
  entryCreditSwitch: "크레딧 모델로 바꾸기 · 약 {n} 크레딧",
  entryCreditSwitchFrom: "크레딧 모델로 바꾸기 · 약 {n} 크레딧부터",
};
type Table = Record<keyof typeof ko, string>;

const en: Table = {
  headerDescription: "Write a prompt and make an image. See the result, then adjust it and make it again.",
  workflowBlockedSurface: "This screen cannot be moved to a workflow",
  workflowBlockedMode: "Video and several-image requests cannot be moved to a workflow",
  workflowBlockedProvider: "The chosen model cannot be moved to a workflow",
  workflowBlockedCount: "Making several images at once cannot be moved to a workflow",
  workflowBlockedImageLane: "Turn off output compression or the preview option to move it",
  workflowBlockedInsertedPrompts: "Remove the inserted prompt blocks to move it",
  workflowBlockedStoryboard: "Turn off the storyboard to move it",
  workflowBlockedElements: "Remove the chosen elements to move it",
  workflowBlockedUrlReference: "Remove the URL reference to move it",
  emptyTitle: "Nothing made yet",
  emptyBody: "Write a prompt and press Generate. The result appears here.",
  emptyAction: "Write a prompt",
  recentTitle: "Pick up your latest result",
  recentBody: "Open the last result you made and carry on from it.",
  recentAction: "Open it",
  recentImageAlt: "Latest result",
  moreSummary: "More",
  readinessAction: "Check readiness",
  basisLabel: "Base images",
  basisChip: "Based on {name}",
  promptWrite: "Write a prompt",
  promptEdit: "Edit the prompt",
  promptSheetClose: "Close",
  entryChecking: "Checking",
  entryCheckingReason: "Checking whether an account is connected",
  entryUnreadable: "Could not check",
  entryUnreadableReason: "The account state could not be read. Check again",
  entryCreditsReason: "Connect an account, or make it with a credit model",
  entryCreditSwitch: "Switch to a credit model · about {n} credits",
  entryCreditSwitchFrom: "Switch to a credit model · from about {n} credits",
};

const zhHans: Table = {
  headerDescription: "写下提示词来制作图像，看到结果后可以调整并再次制作。",
  workflowBlockedSurface: "当前页面无法转到工作流",
  workflowBlockedMode: "视频或一次多张的制作无法转到工作流",
  workflowBlockedProvider: "所选模型无法转到工作流",
  workflowBlockedCount: "一次制作多张时无法转到工作流",
  workflowBlockedImageLane: "关闭输出压缩或预览选项后即可转移",
  workflowBlockedInsertedPrompts: "移除插入的提示词块后即可转移",
  workflowBlockedStoryboard: "关闭分镜后即可转移",
  workflowBlockedElements: "移除所选元素后即可转移",
  workflowBlockedUrlReference: "移除 URL 参考后即可转移",
  emptyTitle: "还没有制作过图像",
  emptyBody: "写下提示词并点击生成，结果会显示在这里。",
  emptyAction: "写提示词",
  recentTitle: "继续查看最近的结果",
  recentBody: "打开上次制作的结果，并从它继续制作。",
  recentAction: "继续查看",
  recentImageAlt: "最近的结果",
  moreSummary: "更多",
  readinessAction: "检查准备情况",
  basisLabel: "基准图像",
  basisChip: "以 {name} 为基准",
  promptWrite: "写提示词",
  promptEdit: "修改提示词",
  promptSheetClose: "关闭",
  entryChecking: "检查中",
  entryCheckingReason: "正在确认是否已连接账号",
  entryUnreadable: "无法确认",
  entryUnreadableReason: "无法读取账号状态，请重新检查",
  entryCreditsReason: "可以连接账号，或改用点数模型生成",
  entryCreditSwitch: "改用点数模型 · 约 {n} 点数",
  entryCreditSwitchFrom: "改用点数模型 · 约 {n} 点数起",
};

const zhHant: Table = {
  headerDescription: "寫下提示詞來製作圖像，看到結果後可以調整並再次製作。",
  workflowBlockedSurface: "目前畫面無法移至工作流程",
  workflowBlockedMode: "影片或一次多張的製作無法移至工作流程",
  workflowBlockedProvider: "所選模型無法移至工作流程",
  workflowBlockedCount: "一次製作多張時無法移至工作流程",
  workflowBlockedImageLane: "關閉輸出壓縮或預覽選項後即可移動",
  workflowBlockedInsertedPrompts: "移除插入的提示詞區塊後即可移動",
  workflowBlockedStoryboard: "關閉分鏡後即可移動",
  workflowBlockedElements: "移除所選元素後即可移動",
  workflowBlockedUrlReference: "移除 URL 參考後即可移動",
  emptyTitle: "還沒有製作過圖像",
  emptyBody: "寫下提示詞並按下生成，結果會顯示在這裡。",
  emptyAction: "寫提示詞",
  recentTitle: "繼續查看最近的結果",
  recentBody: "開啟上次製作的結果，並從它繼續製作。",
  recentAction: "繼續查看",
  recentImageAlt: "最近的結果",
  moreSummary: "更多",
  readinessAction: "檢查準備情況",
  basisLabel: "基準圖像",
  basisChip: "以 {name} 為基準",
  promptWrite: "寫提示詞",
  promptEdit: "修改提示詞",
  promptSheetClose: "關閉",
  entryChecking: "檢查中",
  entryCheckingReason: "正在確認是否已連接帳號",
  entryUnreadable: "無法確認",
  entryUnreadableReason: "無法讀取帳號狀態，請重新檢查",
  entryCreditsReason: "可以連接帳號，或改用點數模型生成",
  entryCreditSwitch: "改用點數模型 · 約 {n} 點數",
  entryCreditSwitchFrom: "改用點數模型 · 約 {n} 點數起",
};

const tables: Record<Locale, Table> = { ko, en, "zh-Hans": zhHans, "zh-Hant": zhHant };

export type CreateKey = keyof typeof ko;

/** The text for `key` in `locale`, with `{name}`-style placeholders filled from `vars`. */
export function createText(locale: Locale, key: CreateKey, vars?: Record<string, string | number>): string {
  const text = tables[locale][key];
  return vars ? text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match)) : text;
}
