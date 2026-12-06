/** The update dialogs (desktop/lib/updater.mjs) in the app's four locales. */

import { resolvePhoneLocale } from "./phone-text.mjs";

export const UPDATE_LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"];

const TEXT = {
  en: {
    title: "HeiTuz Update",
    readyTitle: "HeiTuz Update Ready",
    download: "Download Update",
    install: "Restart and Install",
    later: "Later",
    available: "HeiTuz {version} is available.",
    availableDetail: "Download the update now?",
    ready: "HeiTuz {version} is ready to install.",
    readyDetail: "HeiTuz will stop its local server and restart to finish the update.",
    upToDate: "HeiTuz is up to date.",
    checkFailed: "Unable to check for updates.",
  },
  ko: {
    title: "HeiTuz 업데이트",
    readyTitle: "HeiTuz 업데이트 준비됨",
    download: "업데이트 다운로드",
    install: "다시 시작하고 설치",
    later: "나중에",
    available: "HeiTuz {version} 버전을 받을 수 있습니다.",
    availableDetail: "지금 업데이트를 내려받을까요?",
    ready: "HeiTuz {version} 버전을 설치할 준비가 됐습니다.",
    readyDetail: "업데이트를 마치려면 HeiTuz가 로컬 서버를 멈추고 다시 시작합니다.",
    upToDate: "HeiTuz가 최신 버전입니다.",
    checkFailed: "업데이트를 확인하지 못했습니다.",
  },
  "zh-Hans": {
    title: "HeiTuz 更新",
    readyTitle: "HeiTuz 更新已就绪",
    download: "下载更新",
    install: "重启并安装",
    later: "稍后",
    available: "HeiTuz {version} 可用。",
    availableDetail: "现在下载更新吗？",
    ready: "HeiTuz {version} 已可安装。",
    readyDetail: "HeiTuz 将停止本地服务器并重启以完成更新。",
    upToDate: "HeiTuz 已是最新版本。",
    checkFailed: "无法检查更新。",
  },
  "zh-Hant": {
    title: "HeiTuz 更新",
    readyTitle: "HeiTuz 更新已就緒",
    download: "下載更新",
    install: "重新啟動並安裝",
    later: "稍後",
    available: "HeiTuz {version} 可供使用。",
    availableDetail: "現在下載更新嗎？",
    ready: "HeiTuz {version} 已可安裝。",
    readyDetail: "HeiTuz 將停止本機伺服器並重新啟動以完成更新。",
    upToDate: "HeiTuz 已是最新版本。",
    checkFailed: "無法檢查更新。",
  },
};

export function updateText(tag) {
  return TEXT[resolvePhoneLocale(tag)];
}
