/** A notice body, cut into prose and fenced (licence text) blocks for display. The text itself is never edited. */
export type NoticeBlock = { kind: "prose" | "fence"; text: string };
export type NoticeToken = { kind: "text" | "link"; text: string };

/** Fence marker lines only mark where licence text starts and ends; they are left out of the display. */
export function splitNoticeBlocks(body: string): NoticeBlock[] {
  const blocks: NoticeBlock[] = [];
  let fence: string | null = null;
  let lines: string[] = [];
  const flush = (kind: NoticeBlock["kind"]) => {
    const text = (kind === "prose" ? lines.join("\n").replace(/^\n+|\n+$/g, "") : lines.join("\n"));
    if (text.trim() !== "") blocks.push({ kind, text });
    lines = [];
  };
  for (const line of body.split("\n")) {
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && fence === null) { flush("prose"); fence = mark; continue; }
    if (mark && fence !== null && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) {
      flush("fence");
      fence = null;
      continue;
    }
    lines.push(line);
  }
  flush(fence === null ? "prose" : "fence");
  return blocks;
}

/** Plain http(s) URLs in prose become links; trailing sentence punctuation stays outside the link. */
export function tokenizeNoticeLinks(text: string): NoticeToken[] {
  const tokens: NoticeToken[] = [];
  let last = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>()`]+/g)) {
    const url = match[0].replace(/[.,;:!?]+$/, "");
    if (match.index > last) tokens.push({ kind: "text", text: text.slice(last, match.index) });
    tokens.push({ kind: "link", text: url });
    last = match.index + url.length;
  }
  if (last < text.length) tokens.push({ kind: "text", text: text.slice(last) });
  return tokens;
}
