import { useEffect, useState } from "react";
import { connectKakaotalk, disconnectKakaotalk, listKakaotalkChats, readKakaotalk } from "../lib/api-kakaotalk";
import type { KakaotalkChat, KakaotalkConnection } from "../lib/api-kakaotalk";

export function useKakaotalk() {
  const [connection, setConnection] = useState<KakaotalkConnection | null>(null);
  const [chats, setChats] = useState<readonly KakaotalkChat[] | null>(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void readKakaotalk(controller.signal).then((state) => {
      if (!controller.signal.aborted) { setConnection(state); setSelected(state.chatId ?? ""); }
    }, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setFailed(false);
    try { await action(); }
    catch (error) { if (error instanceof Error) setFailed(true); else throw error; }
    finally { setBusy(false); }
  };
  const refresh = () => run(async () => {
    const state = await readKakaotalk();
    setConnection(state); setSelected(state.chatId ?? ""); setChats(null);
  });
  const loadChats = () => run(async () => {
    const result = await listKakaotalkChats();
    setChats(result.chats);
    setSelected((current) => result.chats.some((chat) => chat.id === current) ? current : "");
  });
  const connect = () => run(async () => { setConnection(await connectKakaotalk(selected)); });
  const disconnect = () => run(async () => { setConnection(await disconnectKakaotalk()); });
  return { connection, chats, selected, setSelected, busy, failed, refresh, loadChats, connect, disconnect };
}
