import { jsonFetch } from "./api-core";
import type { KakaoTalkChat, KakaoTalkStatus } from "../../../shared/kakaotalk";

export type KakaotalkConnection = KakaoTalkStatus;
export type KakaotalkChat = KakaoTalkChat;

const endpoint = "/api/agent/kakaotalk";
export const readKakaotalk = (signal?: AbortSignal) => jsonFetch<KakaotalkConnection>(endpoint, { signal });
export const listKakaotalkChats = () => jsonFetch<{ chats: KakaotalkChat[] }>(`${endpoint}/chats`);
export const connectKakaotalk = (chatId: string) => jsonFetch<KakaotalkConnection>(`${endpoint}/connect`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId }),
});
export const disconnectKakaotalk = () => jsonFetch<KakaotalkConnection>(`${endpoint}/disconnect`, { method: "POST" });
