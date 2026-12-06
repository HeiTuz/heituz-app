/**
 * Questions the main process asks natively before it does something the app window (a served page) requested and that a
 * page must not decide alone: pointing the server at another Node program or settings folder, replacing a server another
 * program started, and the phone switch (opening the LAN, a new token, showing the token). A bundled desktop page (file:) is
 * the user's own window and is not asked.
 */
import { resolvePhoneLocale } from "./phone-text.mjs";

const TEXT = {
  en: {
    pathsMessage: "Let HeiTuz use these paths?",
    pathsDetail: "The app window asked to change:\n{lines}\nThe server uses them the next time it starts. Continue only if you set this yourself.",
    labels: { nodeBinary: "Node program", configDir: "Settings folder" },
    bundledMessage: "Replace the running HeiTuz server with the bundled one?",
    bundledDetail: "A server another program started is in use. HeiTuz asks it to stop and starts its own.",
    bundledUnverified: "That server did not say whether it is generating, because it asks for its own sign-in token. A generation still running there may end without a result.",
    phoneOnMessage: "Let phones on the same network reach HeiTuz?",
    phoneOnDetail: "The app window asked to turn on phone access. The server restarts and listens on the local network, and anyone who has the token can sign in. Continue only if you asked for this.",
    rotateMessage: "Reissue the phone sign-in token?",
    rotateDetail: "The app window asked for a new token. The server restarts and every phone that is signed in is signed out. Continue only if you asked for this.",
    revealMessage: "Show the phone sign-in token in the app window?",
    revealDetail: "The token signs in to HeiTuz from any phone on the network. Continue only if you want to read or type it yourself.",
    allow: "Continue",
    cancel: "Cancel",
  },
  ko: {
    pathsMessage: "HeiTuz가 이 경로를 쓰도록 할까요?",
    pathsDetail: "앱 창이 아래 항목을 바꾸려고 합니다.\n{lines}\n서버는 다음에 시작할 때부터 이 경로를 씁니다. 직접 바꾼 것이 아니라면 계속하지 마세요.",
    labels: { nodeBinary: "Node 프로그램", configDir: "설정 폴더" },
    bundledMessage: "실행 중인 HeiTuz 서버를 내장 서버로 바꿀까요?",
    bundledDetail: "다른 프로그램이 시작한 서버를 쓰고 있습니다. 그 서버에 종료를 요청하고 HeiTuz의 서버를 새로 시작합니다.",
    bundledUnverified: "그 서버는 자체 로그인 토큰을 요구해서 생성 중인지 확인하지 못했습니다. 그 서버에서 생성이 진행 중이면 결과 없이 끝날 수 있습니다.",
    phoneOnMessage: "같은 네트워크의 휴대폰이 HeiTuz에 접속하도록 할까요?",
    phoneOnDetail: "앱 창이 휴대폰 접속을 켜려고 합니다. 서버를 다시 시작해 로컬 네트워크에서 받게 되며, 토큰을 아는 사람은 누구나 로그인할 수 있습니다. 직접 요청한 것이 아니라면 계속하지 마세요.",
    rotateMessage: "휴대폰 로그인 토큰을 다시 만들까요?",
    rotateDetail: "앱 창이 새 토큰을 요청했습니다. 서버를 다시 시작하고 로그인한 휴대폰은 모두 로그아웃됩니다. 직접 요청한 것이 아니라면 계속하지 마세요.",
    revealMessage: "앱 창에 휴대폰 로그인 토큰을 보여 줄까요?",
    revealDetail: "이 토큰으로 같은 네트워크의 어느 휴대폰에서든 HeiTuz에 로그인할 수 있습니다. 직접 읽거나 입력하려는 경우에만 계속하세요.",
    allow: "계속",
    cancel: "취소",
  },
  "zh-Hans": {
    pathsMessage: "要让 HeiTuz 使用这些路径吗？",
    pathsDetail: "应用窗口请求更改以下项目：\n{lines}\n服务器下次启动时开始使用。如果不是你自己设置的，请不要继续。",
    labels: { nodeBinary: "Node 程序", configDir: "设置文件夹" },
    bundledMessage: "要用内置服务器替换正在运行的 HeiTuz 服务器吗？",
    bundledDetail: "当前使用的是其他程序启动的服务器。HeiTuz 会请求它停止，并启动自己的服务器。",
    bundledUnverified: "该服务器需要它自己的登录令牌，因此无法确认它是否正在生成。如果那里仍有生成在进行，可能会没有结果就结束。",
    phoneOnMessage: "要让同一网络中的手机访问 HeiTuz 吗？",
    phoneOnDetail: "应用窗口请求开启手机访问。服务器会重新启动并在本地网络中监听，知道令牌的人都可以登录。如果不是你自己要求的，请不要继续。",
    rotateMessage: "要重新生成手机登录令牌吗？",
    rotateDetail: "应用窗口请求新的令牌。服务器会重新启动，所有已登录的手机都会退出登录。如果不是你自己要求的，请不要继续。",
    revealMessage: "要在应用窗口中显示手机登录令牌吗？",
    revealDetail: "凭此令牌，网络中的任何手机都可以登录 HeiTuz。只有在你想自己查看或输入时才继续。",
    allow: "继续",
    cancel: "取消",
  },
  "zh-Hant": {
    pathsMessage: "要讓 HeiTuz 使用這些路徑嗎？",
    pathsDetail: "應用程式視窗要求變更以下項目：\n{lines}\n伺服器下次啟動時開始使用。如果不是你自己設定的，請不要繼續。",
    labels: { nodeBinary: "Node 程式", configDir: "設定資料夾" },
    bundledMessage: "要用內建伺服器取代正在執行的 HeiTuz 伺服器嗎？",
    bundledDetail: "目前使用的是其他程式啟動的伺服器。HeiTuz 會請求它停止，並啟動自己的伺服器。",
    bundledUnverified: "該伺服器需要它自己的登入權杖，因此無法確認它是否正在產生。如果那裡仍有產生在進行，可能會沒有結果就結束。",
    phoneOnMessage: "要讓同一網路中的手機連線到 HeiTuz 嗎？",
    phoneOnDetail: "應用程式視窗要求開啟手機連線。伺服器會重新啟動並在區域網路中接聽，知道權杖的人都可以登入。如果不是你自己要求的，請不要繼續。",
    rotateMessage: "要重新產生手機登入權杖嗎？",
    rotateDetail: "應用程式視窗要求新的權杖。伺服器會重新啟動，所有已登入的手機都會登出。如果不是你自己要求的，請不要繼續。",
    revealMessage: "要在應用程式視窗中顯示手機登入權杖嗎？",
    revealDetail: "憑此權杖，網路中的任何手機都可以登入 HeiTuz。只有在你想自己查看或輸入時才繼續。",
    allow: "繼續",
    cancel: "取消",
  },
};

export function servedConfirmText(tag) {
  return TEXT[resolvePhoneLocale(tag)];
}

/** `dialog.showMessageBox` options for the path question; `paths` maps a setting key to the value the page wants. */
export function pathsDialog(text, paths) {
  const lines = Object.entries(paths).map(([key, value]) => `${text.labels[key] ?? key}: ${value}`).join("\n");
  return { type: "warning", buttons: [text.allow, text.cancel], defaultId: 1, cancelId: 1, message: text.pathsMessage, detail: text.pathsDetail.replace("{lines}", lines) };
}

const question = (text, message, detail) => ({ type: "warning", buttons: [text.allow, text.cancel], defaultId: 1, cancelId: 1, message, detail });

/** `unverified`: the other server would not say whether it is generating (it wants its own token), so the question says so. */
export function bundledDialog(text, { unverified = false } = {}) {
  return question(text, text.bundledMessage, unverified ? `${text.bundledDetail}\n\n${text.bundledUnverified}` : text.bundledDetail);
}

/** The phone questions: `kind` is "on" (open the LAN), "rotate" (new token, phones signed out) or "reveal" (the token itself to the page). */
export function phoneDialog(text, kind) {
  const prefix = { on: "phoneOn", rotate: "rotate", reveal: "reveal" }[kind];
  return question(text, text[`${prefix}Message`], text[`${prefix}Detail`]);
}

/** `getParent()` is the window to attach the question to (or null); `locale()` is the app's language tag. */
export function createServedConfirm({ dialog, getParent, locale }) {
  const ask = async (options) => {
    const parent = getParent();
    const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    return response === 0;
  };
  return {
    confirmPathChange: (paths) => ask(pathsDialog(servedConfirmText(locale()), paths)),
    confirmUseBundled: (options) => ask(bundledDialog(servedConfirmText(locale()), options)),
    confirmPhoneOn: () => ask(phoneDialog(servedConfirmText(locale()), "on")),
    confirmPhoneRotate: () => ask(phoneDialog(servedConfirmText(locale()), "rotate")),
    confirmPhoneReveal: () => ask(phoneDialog(servedConfirmText(locale()), "reveal")),
  };
}
