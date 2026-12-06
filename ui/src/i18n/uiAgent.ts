import type { Locale } from "./locale";

/**
 * The words of the agent screen that the redesign adds (plan v2 P4 B6): the empty screen's one-line subtitle, the hint on the control that
 * makes a result the picture the next request changes, and the name of the row of things to do with a result. The screen's title is the
 * rail's own `nav.agent`; the result actions' names are the dictionary's `result.action.*` (hooks/useResultActions). One table per
 * language, checked against the Korean one by the type. Not called `t`: the dictionary contract reads `t(...)` calls as JSON keys.
 */
const ko = {
  emptySubtitle: "만들고 싶은 걸 말하면 그려 주고, 이어서 말하면 고쳐 줘요.",
  editTargetHint: "다음에 보내는 말이 이 그림을 고쳐요",
  resultActionsLabel: "이 결과로 할 수 있는 일",
};
type Table = Record<keyof typeof ko, string>;

const en: Table = {
  emptySubtitle: "Say what you want and it draws it. Keep talking and it changes it.",
  editTargetHint: "Your next message changes this picture",
  resultActionsLabel: "What you can do with this result",
};

const zhHans: Table = {
  emptySubtitle: "说出想要的画面就会画出来，接着说就能修改。",
  editTargetHint: "接下来发送的话会修改这张图",
  resultActionsLabel: "可以对这个结果做的事",
};

const zhHant: Table = {
  emptySubtitle: "說出想要的畫面就會畫出來，接著說就能修改。",
  editTargetHint: "接下來傳送的話會修改這張圖",
  resultActionsLabel: "可以對這個結果做的事",
};

const tables: Record<Locale, Table> = { ko, en, "zh-Hans": zhHans, "zh-Hant": zhHant };

export type AgentTextKey = keyof typeof ko;

/** The text for `key` in `locale`. */
export function agentText(locale: Locale, key: AgentTextKey): string {
  return tables[locale][key];
}
