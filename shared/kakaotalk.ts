export type KakaoTalkStatus = {
  readonly status: "not-installed" | "not-authenticated" | "disconnected" | "connected" | "error";
  readonly enabled: boolean;
  readonly chatId: string | null;
  readonly sessionId: string | null;
  readonly error: string | null;
};

export type KakaoTalkChat = {
  readonly id: string;
  readonly name: string;
  readonly type: string;
};
