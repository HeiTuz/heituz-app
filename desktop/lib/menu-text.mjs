/** Native menu, tray and tray-popup labels in the app's four locales. */

import { resolvePhoneLocale } from "./phone-text.mjs";
import { nativeText } from "./native-text.mjs";

export const MENU_LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"];

const TEXT = {
  en: {
    menu: {
      settings: "Settings…", quit: "Quit HeiTuz", server: "Server", openApp: "Open HeiTuz", openBrowser: "Open in Browser",
      openGenerated: "Open Generated Folder", restartServer: "Restart Server", developmentFeatures: "Development Features", startServer: "Start Server", openLog: "Open Server Log",
      view: "View", back: "Back", reload: "Reload", forceReload: "Force Reload", devTools: "Toggle Developer Tools",
      actualSize: "Actual Size", zoomIn: "Zoom In", zoomOut: "Zoom Out",
    },
    tray: {
      starting: "Starting server…", running: "Server running", stopped: "Server stopped", error: "Server error",
      stoppedCli: "Server stopped (heituz stop)", showStatus: "Show Status", startAtLogin: "Start at Login",
      useBundled: "Use Bundled Server", whatsNew: "What's New in v{version}",
      balloonTitle: "HeiTuz is still running",
      balloonBody: "The local server keeps running in the notification area. Right-click the tray icon to quit.",
    },
    update: {
      check: "Check for Updates…", checking: "Checking for Updates…", current: "Up to date (v{version})",
      download: "Download Update v{version}", downloading: "Downloading Update v{version}… {progress}%",
      install: "Restart to Update (v{version})", installing: "Installing Update v{version}…", retry: "Retry Update v{version}",
      tipReady: " — Update v{version} ready", tipAvailable: " — Update v{version} available",
    },
    popup: {
      settings: "Settings", generating: "Generating", noJobs: "No active generations", recent: "Recent",
      nothing: "Nothing generated yet", loadFailed: "Couldn't load recent items: {error}", generation: "Generation",
      open: "Open HeiTuz", browser: "Browser", folder: "Folder", quit: "Quit",
      updateAvailable: "Update v{version} available", updateDownloading: "Downloading v{version}… {progress}%",
      updateReady: "Update v{version} is ready", updateFailed: "Update failed: {error}",
      restart: "Restart to Update", retry: "Retry", download: "Download",
    },
  },
  ko: {
    menu: {
      settings: "설정…", quit: "HeiTuz 종료", server: "서버", openApp: "HeiTuz 열기", openBrowser: "브라우저에서 열기",
      openGenerated: "생성 폴더 열기", restartServer: "서버 다시 시작", developmentFeatures: "개발 기능", startServer: "서버 시작", openLog: "서버 로그 열기",
      view: "보기", back: "뒤로", reload: "새로고침", forceReload: "강제 새로고침", devTools: "개발자 도구 전환",
      actualSize: "실제 크기", zoomIn: "확대", zoomOut: "축소",
    },
    tray: {
      starting: "서버 시작 중…", running: "서버 실행 중", stopped: "서버 중지됨", error: "서버 오류",
      stoppedCli: "서버 중지됨 (heituz stop)", showStatus: "상태 보기", startAtLogin: "로그인 시 시작",
      useBundled: "내장 서버 사용", whatsNew: "v{version} 새로운 기능",
      balloonTitle: "HeiTuz가 계속 실행 중입니다",
      balloonBody: "로컬 서버가 알림 영역에서 계속 실행됩니다. 종료하려면 트레이 아이콘을 오른쪽 클릭하세요.",
    },
    update: {
      check: "업데이트 확인…", checking: "업데이트 확인 중…", current: "최신 버전입니다 (v{version})",
      download: "업데이트 v{version} 다운로드", downloading: "업데이트 v{version} 다운로드 중… {progress}%",
      install: "다시 시작하여 업데이트 (v{version})", installing: "업데이트 v{version} 설치 중…", retry: "업데이트 v{version} 다시 시도",
      tipReady: " — 업데이트 v{version} 준비됨", tipAvailable: " — 업데이트 v{version} 사용 가능",
    },
    popup: {
      settings: "설정", generating: "생성 중", noJobs: "진행 중인 생성이 없습니다", recent: "최근",
      nothing: "아직 생성한 항목이 없습니다", loadFailed: "최근 항목을 불러오지 못했습니다: {error}", generation: "생성",
      open: "HeiTuz 열기", browser: "브라우저", folder: "폴더", quit: "종료",
      updateAvailable: "업데이트 v{version} 사용 가능", updateDownloading: "v{version} 다운로드 중… {progress}%",
      updateReady: "업데이트 v{version} 준비됨", updateFailed: "업데이트 실패: {error}",
      restart: "다시 시작하여 업데이트", retry: "다시 시도", download: "다운로드",
    },
  },
  "zh-Hans": {
    menu: {
      settings: "设置…", quit: "退出 HeiTuz", server: "服务器", openApp: "打开 HeiTuz", openBrowser: "在浏览器中打开",
      openGenerated: "打开生成文件夹", restartServer: "重启服务器", developmentFeatures: "开发功能", startServer: "启动服务器", openLog: "打开服务器日志",
      view: "视图", back: "返回", reload: "重新加载", forceReload: "强制重新加载", devTools: "切换开发者工具",
      actualSize: "实际大小", zoomIn: "放大", zoomOut: "缩小",
    },
    tray: {
      starting: "服务器启动中…", running: "服务器运行中", stopped: "服务器已停止", error: "服务器出错",
      stoppedCli: "服务器已停止 (heituz stop)", showStatus: "显示状态", startAtLogin: "登录时启动",
      useBundled: "使用内置服务器", whatsNew: "v{version} 新功能",
      balloonTitle: "HeiTuz 仍在运行",
      balloonBody: "本地服务器会在通知区域继续运行。右键点击托盘图标即可退出。",
    },
    update: {
      check: "检查更新…", checking: "正在检查更新…", current: "已是最新版本 (v{version})",
      download: "下载更新 v{version}", downloading: "正在下载更新 v{version}… {progress}%",
      install: "重启以更新 (v{version})", installing: "正在安装更新 v{version}…", retry: "重试更新 v{version}",
      tipReady: " — 更新 v{version} 已就绪", tipAvailable: " — 更新 v{version} 可用",
    },
    popup: {
      settings: "设置", generating: "生成中", noJobs: "没有进行中的生成", recent: "最近",
      nothing: "还没有生成内容", loadFailed: "无法加载最近项目：{error}", generation: "生成",
      open: "打开 HeiTuz", browser: "浏览器", folder: "文件夹", quit: "退出",
      updateAvailable: "更新 v{version} 可用", updateDownloading: "正在下载 v{version}… {progress}%",
      updateReady: "更新 v{version} 已就绪", updateFailed: "更新失败：{error}",
      restart: "重启以更新", retry: "重试", download: "下载",
    },
  },
  "zh-Hant": {
    menu: {
      settings: "設定…", quit: "結束 HeiTuz", server: "伺服器", openApp: "開啟 HeiTuz", openBrowser: "在瀏覽器中開啟",
      openGenerated: "開啟生成資料夾", restartServer: "重新啟動伺服器", developmentFeatures: "開發功能", startServer: "啟動伺服器", openLog: "開啟伺服器記錄",
      view: "檢視", back: "返回", reload: "重新載入", forceReload: "強制重新載入", devTools: "切換開發者工具",
      actualSize: "實際大小", zoomIn: "放大", zoomOut: "縮小",
    },
    tray: {
      starting: "伺服器啟動中…", running: "伺服器執行中", stopped: "伺服器已停止", error: "伺服器錯誤",
      stoppedCli: "伺服器已停止 (heituz stop)", showStatus: "顯示狀態", startAtLogin: "登入時啟動",
      useBundled: "使用內建伺服器", whatsNew: "v{version} 新功能",
      balloonTitle: "HeiTuz 仍在執行",
      balloonBody: "本機伺服器會在通知區域持續執行。在系統匣圖示上按右鍵即可結束。",
    },
    update: {
      check: "檢查更新…", checking: "正在檢查更新…", current: "已是最新版本 (v{version})",
      download: "下載更新 v{version}", downloading: "正在下載更新 v{version}… {progress}%",
      install: "重新啟動以更新 (v{version})", installing: "正在安裝更新 v{version}…", retry: "重試更新 v{version}",
      tipReady: " — 更新 v{version} 已就緒", tipAvailable: " — 更新 v{version} 可用",
    },
    popup: {
      settings: "設定", generating: "生成中", noJobs: "沒有進行中的生成", recent: "最近",
      nothing: "尚未生成任何內容", loadFailed: "無法載入最近項目：{error}", generation: "生成",
      open: "開啟 HeiTuz", browser: "瀏覽器", folder: "資料夾", quit: "結束",
      updateAvailable: "更新 v{version} 可用", updateDownloading: "正在下載 v{version}… {progress}%",
      updateReady: "更新 v{version} 已就緒", updateFailed: "更新失敗：{error}",
      restart: "重新啟動以更新", retry: "重試", download: "下載",
    },
  },
};

for (const locale of MENU_LOCALES) TEXT[locale].native = nativeText(locale);

export function menuText(tag) {
  return TEXT[resolvePhoneLocale(tag)];
}

/** Replaces {name} placeholders with the given values. */
export function fillText(template, values = {}) {
  return template.replace(/\{(\w+)\}/g, (_m, key) => String(values[key] ?? ""));
}
