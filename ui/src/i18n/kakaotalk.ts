import type { Locale } from "./index";

const labels = {
  ko: {
    title: "카카오톡으로 에이전트 사용", hint: "전용 대화방에서 요청하고 HeiTuz의 에이전트 세션으로 이어갑니다.",
    state: { "not-installed": "연결 도구 필요", "not-authenticated": "카카오톡 로그인 필요", disconnected: "연결 안 됨", connected: "연결됨", error: "연결 오류" },
    checking: "상태 확인 중", refresh: "상태 새로고침", rooms: "대화방 불러오기", room: "연결할 대화방", choose: "대화방을 선택하세요", empty: "참여 중인 대화방이 없습니다.",
    connect: "선택한 방 연결", disconnect: "연결 해제", failed: "확인하지 못했습니다. 연결 도구와 로그인 상태를 확인하고 다시 시도하세요.",
    setup: "처음에는 이 컴퓨터의 터미널에서 연결 도구를 설치하고 로그인하세요. 휴대폰에서 기기 인증이 필요합니다.",
    roomHelp: "카카오톡 앱에서 전용 방을 만든 뒤 목록에서 선택하세요. 여기서는 오픈채팅방을 만들거나 참여할 수 없습니다.",
    consent: "연결하면 이 앱이 실행되는 동안 선택한 방을 읽고, 내 계정이 보낸 /heituz 명령을 처리해 같은 계정으로 답합니다. 생성 요청은 에이전트 세션의 계정·사용량을 사용합니다.",
    usage: "카톡에서 /heituz 뒤에 요청을 보내세요. 다른 사람의 메시지와 연결 전 메시지는 실행하지 않습니다.",
    example: "/heituz /help", activeRoom: "연결된 대화방", openAgent: "에이전트에서 계속하기", docs: "설치·로그인 안내", account: "카카오 공식 봇 API가 아닌 agent-messenger 연결 도구를 사용합니다.",
  },
  en: {
    title: "Use the agent from KakaoTalk", hint: "Send requests in a dedicated chat and continue them in a HeiTuz agent session.",
    state: { "not-installed": "Connector needed", "not-authenticated": "KakaoTalk login needed", disconnected: "Disconnected", connected: "Connected", error: "Connection error" },
    checking: "Checking status", refresh: "Refresh status", rooms: "Load chats", room: "Chat to connect", choose: "Choose a chat", empty: "No joined chats found.",
    connect: "Connect selected chat", disconnect: "Disconnect", failed: "Could not check. Verify the connector and login, then try again.",
    setup: "First install the connector and sign in from this computer's terminal. Confirm the device on your phone.",
    roomHelp: "Create a dedicated chat in KakaoTalk, then select it here. Creating or joining open chats is not supported here.",
    consent: "While this app runs, the connection reads the selected chat, processes /heituz commands from your account and replies as that account. Generation uses the agent session's account and quota.",
    usage: "Send /heituz followed by your request. Other people's messages and messages from before connection are not run.",
    example: "/heituz /help", activeRoom: "Connected chat", openAgent: "Continue in Agent", docs: "Setup and login guide", account: "Uses the agent-messenger connector, not Kakao's official bot API.",
  },
  "zh-Hans": {
    title: "通过 KakaoTalk 使用智能体", hint: "在专用聊天室发送请求，并在 HeiTuz 智能体会话中继续。",
    state: { "not-installed": "需要连接工具", "not-authenticated": "需要登录 KakaoTalk", disconnected: "未连接", connected: "已连接", error: "连接错误" },
    checking: "正在检查", refresh: "刷新状态", rooms: "加载聊天室", room: "要连接的聊天室", choose: "请选择聊天室", empty: "没有已加入的聊天室。",
    connect: "连接所选聊天室", disconnect: "断开连接", failed: "无法检查。请确认连接工具和登录状态后重试。",
    setup: "首次使用时，在本机终端安装连接工具并登录，然后在手机上确认设备。",
    roomHelp: "在 KakaoTalk 中创建专用聊天室后在此选择。此处不支持创建或加入开放聊天室。",
    consent: "应用运行时会读取所选聊天室，处理您本人账号发送的 /heituz 命令，并以同一账号回复。生成请求使用智能体会话的账号和额度。",
    usage: "发送 /heituz 加上您的请求。不会执行他人的消息或连接前的消息。",
    example: "/heituz /help", activeRoom: "已连接聊天室", openAgent: "在智能体中继续", docs: "安装与登录指南", account: "使用 agent-messenger 连接工具，而非 Kakao 官方机器人 API。",
  },
  "zh-Hant": {
    title: "透過 KakaoTalk 使用代理", hint: "在專用聊天室傳送請求，並在 HeiTuz 代理工作階段中繼續。",
    state: { "not-installed": "需要連接工具", "not-authenticated": "需要登入 KakaoTalk", disconnected: "未連接", connected: "已連接", error: "連接錯誤" },
    checking: "正在檢查", refresh: "重新整理狀態", rooms: "載入聊天室", room: "要連接的聊天室", choose: "請選擇聊天室", empty: "沒有已加入的聊天室。",
    connect: "連接所選聊天室", disconnect: "中斷連接", failed: "無法檢查。請確認連接工具及登入狀態後重試。",
    setup: "首次使用時，在本機終端安裝連接工具並登入，再於手機上確認裝置。",
    roomHelp: "在 KakaoTalk 建立專用聊天室後在此選擇。此處不支援建立或加入開放聊天室。",
    consent: "應用程式執行時會讀取所選聊天室，處理您本人帳號傳送的 /heituz 指令，並以同一帳號回覆。生成請求使用代理工作階段的帳號與額度。",
    usage: "傳送 /heituz 加上您的請求。不會執行他人的訊息或連接前的訊息。",
    example: "/heituz /help", activeRoom: "已連接聊天室", openAgent: "在代理中繼續", docs: "安裝與登入指南", account: "使用 agent-messenger 連接工具，而非 Kakao 官方機器人 API。",
  },
} as const;

export const kakaotalkLabels = (locale: Locale) => labels[locale];
