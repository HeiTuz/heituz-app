/** The words of the phone-access section and its restart question, in the app's four locales. */

export const PHONE_LOCALES = ["ko", "en", "zh-Hans", "zh-Hant"];

const TEXT = {
  en: {
    title: "Phone access",
    toggle: "Connect from a phone on the same Wi-Fi",
    toggleHint: "Off by default. Turning it on restarts the server so the phone can reach it, and a token is needed to sign in.",
    address: "Address",
    token: "Token",
    copy: "Copy",
    reissue: "Reissue token",
    reissueHint: "A new token signs every phone out.",
    firewall: "If the Mac firewall asks about incoming connections, choose Allow.",
    noAddress: "No Wi-Fi address found. Connect this computer to the same Wi-Fi as the phone.",
    unavailable: "Another HeiTuz server is in use, so this switch cannot change it.",
  },
  ko: {
    title: "휴대폰 연결",
    toggle: "같은 Wi-Fi의 휴대폰에서 접속",
    toggleHint: "기본은 꺼짐입니다. 켜면 휴대폰이 닿도록 서버를 다시 시작하고, 로그인에는 토큰이 필요합니다.",
    address: "접속 주소",
    token: "토큰",
    copy: "복사",
    reissue: "토큰 다시 만들기",
    reissueHint: "새 토큰을 만들면 연결된 휴대폰이 모두 로그아웃됩니다.",
    firewall: "Mac 방화벽이 들어오는 연결을 묻으면 '허용'을 누르세요.",
    noAddress: "Wi-Fi 주소를 찾지 못했습니다. 이 컴퓨터를 휴대폰과 같은 Wi-Fi에 연결하세요.",
    unavailable: "다른 HeiTuz 서버를 쓰는 중이라 이 스위치로 바꿀 수 없습니다.",
  },
  "zh-Hans": {
    title: "手机连接",
    toggle: "允许同一 Wi-Fi 下的手机访问",
    toggleHint: "默认关闭。开启后会重启服务器以便手机连接，登录需要令牌。",
    address: "访问地址",
    token: "令牌",
    copy: "复制",
    reissue: "重新生成令牌",
    reissueHint: "生成新令牌后，所有已连接的手机都会退出登录。",
    firewall: "如果 Mac 防火墙询问是否允许传入连接，请选择“允许”。",
    noAddress: "未找到 Wi-Fi 地址。请让这台电脑连接到与手机相同的 Wi-Fi。",
    unavailable: "正在使用另一个 HeiTuz 服务器，无法通过此开关更改。",
  },
  "zh-Hant": {
    title: "手機連線",
    toggle: "允許同一 Wi-Fi 下的手機存取",
    toggleHint: "預設為關閉。開啟後會重新啟動伺服器讓手機連線，登入需要權杖。",
    address: "存取位址",
    token: "權杖",
    copy: "複製",
    reissue: "重新產生權杖",
    reissueHint: "產生新權杖後，所有已連線的手機都會登出。",
    firewall: "如果 Mac 防火牆詢問是否允許連入連線，請選擇「允許」。",
    noAddress: "找不到 Wi-Fi 位址。請讓這台電腦連上與手機相同的 Wi-Fi。",
    unavailable: "正在使用另一個 HeiTuz 伺服器，無法透過此開關變更。",
  },
};

/** `app.getLocale()` style tags ("ko", "zh-CN", "zh-TW", "en-US") to one of the four. */
export function resolvePhoneLocale(tag) {
  const value = String(tag ?? "").toLowerCase();
  if (value.startsWith("ko")) return "ko";
  if (value.startsWith("zh")) return /hant|-tw|-hk|-mo/.test(value) ? "zh-Hant" : "zh-Hans";
  return "en";
}

export function phoneText(tag) {
  return TEXT[resolvePhoneLocale(tag)];
}
