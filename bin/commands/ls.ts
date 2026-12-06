import { parseArgs } from "../lib/args.js";
import { resolveServer, request, historyCursorPath, parseHistoryCursor, type HistoryListResponse } from "../lib/client.js";
import { out, fail, color, json, table, exitCodeForError } from "../lib/output.js";
import { hintForErrorCode } from "../lib/error-hints.js";
import { getCliBrowserId } from "../lib/browser-id.js";

import { errInfo } from "../../lib/errInfo.js";
const SPEC = {
  flags: {
    count:  { short: "n", type: "string", default: "20" },
    all:    { type: "boolean" },
    cursor: { type: "string" },
    json:   { type: "boolean" },
    session: { type: "string" },
    favorites: { type: "boolean" },
    server: { type: "string" },
    help:   { short: "h", type: "boolean" },
  },
};

export default async function lsCmd(argv: string[]) {
  const args = parseArgs(argv, SPEC);
  if (args._unknown.length) fail({ json: Boolean(args.json), code: "UNKNOWN_FLAG",
    message: `Unknown option: ${args._unknown.join(", ")}. Run 'heituz ls --help' for supported options.`, exitCode: 2 });
  if (args.help) {
    out("heituz ls [-n count] [--all] [--cursor '<nextCursor JSON>'] [--session <id>] [--favorites] [--json] [--server <url>]");
    out("--all follows every page; --cursor resumes from the nextCursor object printed by --json.");
    return;
  }

  try { await listHistory(args); }
  catch (e) {
    const err = errInfo(e);
    const hint = hintForErrorCode(err.code);
    fail({ json: Boolean(args.json), code: err.code || "REQUEST_FAILED", message: err.message,
      extra: hint ? { hint } : undefined, exitCode: err.code === "INVALID_ARGUMENT" ? 2 : exitCodeForError(e) });
  }
}

async function listHistory(args: ReturnType<typeof parseArgs>) {
  const cursor = args._present.includes("cursor") ? parseHistoryCursor(String(args.cursor ?? "")) : null;
  const server = await resolveServer({ serverFlag: args.server });
  const limit = parseInt(String(args.count)) || 20;
  const qs = new URLSearchParams();
  if (args.session) qs.set("sessionId", String(args.session));
  if (args.favorites) qs.set("favoritesOnly", "1");
  qs.set("limit", String(limit));
  const path = `/api/history?${qs.toString()}`;
  const headers = { "X-Imggen2-Browser-Id": getCliBrowserId() };
  let resp = await request<HistoryListResponse>(server.base, cursor ? historyCursorPath(path, cursor) : path, { headers });

  let items: Record<string, unknown>[] = (resp.items || resp.history || []);
  while (args.all && resp.nextCursor) {
    resp = await request<HistoryListResponse>(server.base, historyCursorPath(path, resp.nextCursor), { headers });
    items = items.concat(resp.items || resp.history || []);
  }
  if (args.favorites) items = items.filter((it: Record<string, unknown>) => it.isFavorite === true);
  if (!args.all) items = items.slice(0, limit);

  if (args.json) { json({ items, nextCursor: resp.nextCursor ?? null }); return; }
  printHistory(items);
}

function printHistory(items: Record<string, unknown>[]) {
  if (items.length === 0) {
    out(color.dim("(no history)"));
    return;
  }
  table(items, [
    { key: "filename", label: "FILENAME" },
    { key: "quality",  label: "Q" },
    { key: "size",     label: "SIZE" },
    { key: "createdAt", label: "WHEN", format: (v: unknown) => {
      if (!v) return "";
      const d = new Date(v as string);
      return d.toISOString().replace("T", " ").slice(0, 19);
    } },
    { key: "prompt", label: "PROMPT", format: (v: unknown) => {
      const s = String(v || "").replace(/\s+/g, " ");
      return s.length > 48 ? s.slice(0, 45) + "…" : s;
    } },
  ]);
}
