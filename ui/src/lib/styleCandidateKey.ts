import type { GenerateItem } from "../types";

/** The history's request ID carries a stable input fingerprint, not a separate Styles archive. */
export async function styleInputPrefix(photoIds: readonly string[], styleId: string, prompt: string): Promise<string> {
  const input = new TextEncoder().encode(JSON.stringify([photoIds, styleId, prompt]));
  const digest = await crypto.subtle.digest("SHA-256", input);
  return `sty_${Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 32)}_`;
}

export function styleCandidates(items: readonly GenerateItem[], prefix: string): GenerateItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (!item.filename || !item.requestId?.startsWith(prefix) || seen.has(item.filename)) return false;
    seen.add(item.filename);
    return true;
  }).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}
