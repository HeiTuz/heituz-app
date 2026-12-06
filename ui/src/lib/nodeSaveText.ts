import type { GraphEdge, GraphNode } from "../store/storeTypes";
import { composePrompt } from "./promptInput";
import { promptNodeKind } from "./workflowPrompt";

/**
 * The sentence a text-save node shows: what the one node feeding it holds right now. An MPW node holds its last result
 * (`workflowOutput`, empty until a run made one); a text node holds its own text with the prompts inserted into it, the same
 * text it passes on to a generation node. Anything else, or no link, has no sentence yet.
 */
export function savedNodeText(id: string, nodes: readonly GraphNode[], edges: readonly GraphEdge[]): string {
  const edge = edges.find(item => item.target === id);
  const source = edge ? nodes.find(node => node.id === edge.source) : undefined;
  const kind = source ? promptNodeKind(source) : null;
  if (!source || !kind) return "";
  const text = kind === "mpw" ? source.data.workflowOutput ?? "" : composePrompt(source.data.prompt, source.data.workflowDraft?.insertedPrompts ?? []);
  return text.trim() === "" ? "" : text;
}

const FORBIDDEN_FILE_CHARS = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
const MAX_TITLE_CHARS = 60;
const MAX_ID_CHARS = 40;

/** A file name that every system accepts: no path or reserved characters, no leading dot, bounded length. The node id keeps two nodes of one session apart. */
export function textSaveFileName(sessionTitle: string | undefined, nodeId: string): string {
  const title = (sessionTitle ?? "").replace(FORBIDDEN_FILE_CHARS, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, MAX_TITLE_CHARS).trim();
  const safeId = nodeId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, MAX_ID_CHARS) || "node";
  return `${title || "HeiTuz-text"}-${safeId}.txt`;
}

/** Saves the text as a UTF-8 .txt file through the browser's download; nothing leaves the page. */
export function downloadText(text: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url; anchor.download = fileName; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
