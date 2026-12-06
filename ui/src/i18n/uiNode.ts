import type { Locale } from "./locale";

/**
 * The words of the workflow node's own surface (plan v2 B7b): the footer's menus, the fix a blocked node offers on the node, the credit
 * figure of a finished node and the sentences of the dialogs and the toast that belong to the node screen. The names a node already
 * had stay in the dictionary's `node.*`. One table per language, checked against the Korean one by the type. Not called `t`: the dictionary
 * contract reads `t(...)` calls as JSON keys.
 */
const ko = {
  connectAccount: "계정 연결하기",
  moreActions: "노드 메뉴",
  branch: "분기",
  resultCredits: "{n} 크레딧",
};
type Table = Record<keyof typeof ko, string>;

const en: Table = {
  connectAccount: "Connect account",
  moreActions: "Node menu",
  branch: "Branch",
  resultCredits: "{n} credits",
};

const zhHans: Table = {
  connectAccount: "连接账户",
  moreActions: "节点菜单",
  branch: "分支",
  resultCredits: "{n} 点数",
};

const zhHant: Table = {
  connectAccount: "連線帳戶",
  moreActions: "節點選單",
  branch: "分支",
  resultCredits: "{n} 點數",
};

const tables: Record<Locale, Table> = { ko, en, "zh-Hans": zhHans, "zh-Hant": zhHant };

export type NodeKey = keyof typeof ko;

/** The text for `key` in `locale`, with `{name}`-style placeholders filled from `vars`. */
export function nodeText(locale: Locale, key: NodeKey, vars?: Record<string, string | number>): string {
  const text = tables[locale][key];
  return vars ? text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match)) : text;
}
