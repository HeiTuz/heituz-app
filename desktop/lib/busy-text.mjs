/** The busy-stop question (desktop/lib/busy-guard.mjs) in the app's four locales. */

import { resolvePhoneLocale } from "./phone-text.mjs";

export const BUSY_LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"];

const TEXT = {
  en: {
    quit: { message: "A generation is still running. Quit HeiTuz?", wait: "Wait until it finishes, then quit", now: "Quit now" },
    update: { message: "A generation is still running. Install the update?", wait: "Wait until it finishes, then install", now: "Install now" },
    restart: { message: "A generation is still running. Restart the server?", wait: "Wait until it finishes, then restart", now: "Restart now" },
    detailRunning: "Running generations: {count}. Stopping now loses their results, and the account usage they used may not come back. If you wait, HeiTuz goes ahead as soon as they finish.",
    detailUnknown: "HeiTuz could not check whether a generation is running. Stopping now may lose the result of one that is.",
    cancel: "Cancel",
    waiting: { quit: "Quitting when the generation finishes", update: "Installing the update when the generation finishes", restart: "Restarting when the generation finishes" },
    cancelWait: "Cancel waiting",
  },
  ko: {
    quit: { message: "생성 작업이 아직 진행 중입니다. HeiTuz를 종료할까요?", wait: "끝날 때까지 기다렸다 종료", now: "지금 종료" },
    update: { message: "생성 작업이 아직 진행 중입니다. 업데이트를 설치할까요?", wait: "끝날 때까지 기다렸다 설치", now: "지금 설치" },
    restart: { message: "생성 작업이 아직 진행 중입니다. 서버를 다시 시작할까요?", wait: "끝날 때까지 기다렸다 다시 시작", now: "지금 다시 시작" },
    detailRunning: "진행 중인 생성 {count}건. 지금 멈추면 그 결과를 받지 못하고, 이미 쓴 내 계정 사용량은 돌아오지 않을 수 있습니다. 기다리기를 고르면 작업이 끝나는 대로 진행합니다.",
    detailUnknown: "생성 작업이 진행 중인지 확인하지 못했습니다. 지금 멈추면 진행 중이던 작업의 결과를 받지 못할 수 있습니다.",
    cancel: "취소",
    waiting: { quit: "생성이 끝나면 종료합니다", update: "생성이 끝나면 업데이트를 설치합니다", restart: "생성이 끝나면 다시 시작합니다" },
    cancelWait: "대기 취소",
  },
  "zh-Hans": {
    quit: { message: "仍有生成任务在进行。要退出 HeiTuz 吗？", wait: "等完成后再退出", now: "立即退出" },
    update: { message: "仍有生成任务在进行。要安装更新吗？", wait: "等完成后再安装", now: "立即安装" },
    restart: { message: "仍有生成任务在进行。要重启服务器吗？", wait: "等完成后再重启", now: "立即重启" },
    detailRunning: "进行中的生成：{count} 个。现在停止会丢失这些结果，已经用掉的账号用量可能无法退回。选择等待后，任务一完成就会继续。",
    detailUnknown: "无法确认是否有生成任务在进行。现在停止可能会丢失进行中任务的结果。",
    cancel: "取消",
    waiting: { quit: "生成完成后退出", update: "生成完成后安装更新", restart: "生成完成后重启" },
    cancelWait: "取消等待",
  },
  "zh-Hant": {
    quit: { message: "仍有生成作業在進行。要結束 HeiTuz 嗎？", wait: "等完成後再結束", now: "立即結束" },
    update: { message: "仍有生成作業在進行。要安裝更新嗎？", wait: "等完成後再安裝", now: "立即安裝" },
    restart: { message: "仍有生成作業在進行。要重新啟動伺服器嗎？", wait: "等完成後再重新啟動", now: "立即重新啟動" },
    detailRunning: "進行中的生成：{count} 個。現在停止會遺失這些結果，已經用掉的帳號用量可能無法退回。選擇等待後，作業一完成就會繼續。",
    detailUnknown: "無法確認是否有生成作業在進行。現在停止可能會遺失進行中作業的結果。",
    cancel: "取消",
    waiting: { quit: "生成完成後結束", update: "生成完成後安裝更新", restart: "生成完成後重新啟動" },
    cancelWait: "取消等待",
  },
};

export function busyText(tag) {
  return TEXT[resolvePhoneLocale(tag)];
}
