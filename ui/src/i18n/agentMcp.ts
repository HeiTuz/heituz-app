import type { Locale } from "./index";

const labels = {
  ko: {
    title: "외부 AI 도구 연결", hint: "Claude Code·Codex 같은 AI 도구가 HeiTuz를 도구(MCP)로 부르게 합니다. 각 도구의 공식 명령으로 등록하며, 이미 떠 있는 AI 도구는 다시 시작해야 새 도구가 보입니다.",
    name: { claude: "Claude Code", codex: "Codex", grok: "Grok CLI" },
    state: { registered: "연결됨", registered_elsewhere: "다른 HeiTuz 설치본에 연결됨", not_registered: "연결 안 됨", cli_missing: "설치되지 않음", check_failed: "확인 실패", checking: "확인 중" },
    connect: "연결", reconnect: "이 앱으로 다시 연결", disconnect: "연결 해제", recheck: "다시 확인",
    codexNote: "Codex는 이미지 생성이 60초 기본 시간에 끊기지 않도록 설정에 tool_timeout_sec = 600 한 줄을 더합니다(원래 파일은 config.toml.heituz-backup으로 남깁니다).",
    failed: "연결하지 못했습니다. AI 도구(CLI)에 로그인되어 있는지 확인한 뒤 다시 시도하세요.",
  },
  en: {
    title: "Connect external AI tools", hint: "Lets AI tools such as Claude Code and Codex call HeiTuz as a tool (MCP). Registration uses each tool's own command; AI tools already running must restart to see the new tools.",
    name: { claude: "Claude Code", codex: "Codex", grok: "Grok CLI" },
    state: { registered: "Connected", registered_elsewhere: "Connected to another HeiTuz install", not_registered: "Not connected", cli_missing: "Not installed", check_failed: "Couldn't check", checking: "Checking" },
    connect: "Connect", reconnect: "Connect to this app", disconnect: "Disconnect", recheck: "Check again",
    codexNote: "For Codex one line, tool_timeout_sec = 600, is added to its config so image generation is not cut off at its 60 s default (the original stays as config.toml.heituz-backup).",
    failed: "Couldn't connect. Check that you are signed in to the AI tool's CLI, then try again.",
  },
  "zh-Hans": {
    title: "连接外部 AI 工具", hint: "让 Claude Code、Codex 等 AI 工具以工具（MCP）方式调用 HeiTuz。使用各工具自己的命令注册；已在运行的 AI 工具需要重启才能看到新工具。",
    name: { claude: "Claude Code", codex: "Codex", grok: "Grok CLI" },
    state: { registered: "已连接", registered_elsewhere: "已连接到另一个 HeiTuz 安装", not_registered: "未连接", cli_missing: "未安装", check_failed: "无法检查", checking: "检查中" },
    connect: "连接", reconnect: "改为连接此应用", disconnect: "断开连接", recheck: "重新检查",
    codexNote: "对 Codex 会在其配置中添加一行 tool_timeout_sec = 600，以免图片生成在默认 60 秒处被中断（原文件保留为 config.toml.heituz-backup）。",
    failed: "无法连接。请确认已登录该 AI 工具的 CLI 后重试。",
  },
  "zh-Hant": {
    title: "連線外部 AI 工具", hint: "讓 Claude Code、Codex 等 AI 工具以工具（MCP）方式呼叫 HeiTuz。使用各工具自己的指令註冊；已在執行的 AI 工具需要重新啟動才能看到新工具。",
    name: { claude: "Claude Code", codex: "Codex", grok: "Grok CLI" },
    state: { registered: "已連接", registered_elsewhere: "已連接到另一個 HeiTuz 安裝", not_registered: "未連接", cli_missing: "未安裝", check_failed: "無法檢查", checking: "檢查中" },
    connect: "連接", reconnect: "改為連接此應用程式", disconnect: "中斷連接", recheck: "重新檢查",
    codexNote: "對 Codex 會在其設定中加入一行 tool_timeout_sec = 600，以免圖片生成在預設 60 秒處被中斷（原檔案保留為 config.toml.heituz-backup）。",
    failed: "無法連接。請確認已登入該 AI 工具的 CLI 後再試一次。",
  },
} as const;

export const agentMcpLabels = (locale: Locale) => labels[locale];
