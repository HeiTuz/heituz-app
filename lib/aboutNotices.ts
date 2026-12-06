import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface NoticeSection {
  title: string;
  body: string;
}

export interface AboutNotices {
  available: boolean;
  sections: NoticeSection[];
}

/** The file the packaged app ships at its server root (desktop/electron-builder.yml, `files` and `extraResources`). */
export const NOTICES_FILE = "THIRD_PARTY_NOTICES.md";

/**
 * Split the notices file at its `## ` headings. Text before the first heading is the introduction and belongs to no
 * section. A `## ` line inside a fenced block (licence text is fenced) is body text, not a heading.
 */
export function splitNoticeSections(markdown: string): NoticeSection[] {
  const sections: Array<{ title: string; lines: string[] }> = [];
  let fence: string | null = null;
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark) {
      if (fence === null) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null;
    }
    const heading = fence === null && !mark ? /^## +(.+?)\s*#*\s*$/.exec(line)?.[1] : undefined;
    if (heading) sections.push({ title: heading, lines: [] });
    else sections.at(-1)?.lines.push(line);
  }
  return sections.map(({ title, lines }) => ({ title, body: lines.join("\n").trim() }));
}

/** Read the notices that ship with this server; a missing or unreadable file answers an empty list (the UI says so). */
export async function readAboutNotices(rootDir: string): Promise<AboutNotices> {
  try {
    const sections = splitNoticeSections(await readFile(join(rootDir, NOTICES_FILE), "utf-8"));
    return { available: sections.length > 0, sections };
  } catch {
    return { available: false, sections: [] };
  }
}

