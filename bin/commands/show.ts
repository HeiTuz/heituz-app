import { parseArgs } from "../lib/args.js";
import { resolveServer, request, resolveLastHistoryItem, historyCursorPath, type HistoryCursor, type CliHistoryItem } from "../lib/client.js";
import { openUrl } from "../lib/platform.js";
import { out, err, fail, color, json, exitCodeForError } from "../lib/output.js";
import { hintForErrorCode } from "../lib/error-hints.js";
import { fileToDataUri } from "../lib/files.js";
import { config } from "../../config.js";

import { errInfo } from "../../lib/errInfo.js";
const SPEC = {
  flags: {
    json:   { type: "boolean" },
    reveal: { type: "boolean" },
    metadata: { type: "boolean" },
    server: { type: "string" },
    help:   { short: "h", type: "boolean" },
  },
};

export default async function showCmd(argv: string[]) {
  const args = parseArgs(argv, SPEC);
  if (args._unknown.length) fail({ json: Boolean(args.json), code: "UNKNOWN_FLAG",
    message: `Unknown option: ${args._unknown.join(", ")}. Run 'heituz show --help' for supported options.`, exitCode: 2 });
  if (args.help) { out("heituz show <filename|@last> [--json] [--reveal] [--metadata] [--server <url>]"); return; }
  const name = args.positional[0];
  if (!name) fail({ json: Boolean(args.json), code: "INVALID_ARGUMENT", message: "filename required", exitCode: 2 });

  let server;
  let item: CliHistoryItem | undefined;
  try {
    server = await resolveServer({ serverFlag: args.server });
    if (name === "@last") item = await resolveLastHistoryItem(server.base);
    else item = await findHistoryItem(server.base, name);
  }
  catch (e) {
    const err = errInfo(e);
    const hint = hintForErrorCode(err.code);
    fail({ json: Boolean(args.json), code: err.code || "REQUEST_FAILED", message: err.message,
      extra: hint ? { hint } : undefined, exitCode: err.code === "HISTORY_EMPTY" ? 5 : exitCodeForError(e) });
  }
  if (!item) fail({ json: Boolean(args.json), code: "NOT_FOUND", message: `not found: ${name}`, exitCode: 1 });
  const metadata = args.metadata ? await readMetadata(server.base, item, Boolean(args.json)) : null;
  if (args.json) json(args.metadata ? { ...item, metadata } : item);
  else printItem(item, metadata, server.base);
  if (args.reveal) {
    const url = item.url ? `${server.base}${item.url}` : null;
    const diagnostic = args.json ? err : out;
    if (!url) { diagnostic(color.yellow("(no url)")); return; }
    const res = openUrl(url);
    if (!res.ok) diagnostic(color.yellow("(could not reveal)"));
  }
}

async function findHistoryItem(base: string, name: string): Promise<CliHistoryItem | undefined> {
  let path = "/api/history";
  let suffixMatch: CliHistoryItem | undefined;
  while (true) {
    const resp = await request<{ items?: CliHistoryItem[]; nextCursor?: HistoryCursor | null }>(base, path);
    const items: CliHistoryItem[] = resp.items || [];
    const item = items.find((it) => it.filename === name);
    if (item) return item;
    suffixMatch ??= items.find((it) => it.filename && it.filename.endsWith(name));
    if (!resp.nextCursor) return suffixMatch;
    path = historyCursorPath("/api/history", resp.nextCursor);
  }
}

async function readMetadata(base: string, item: CliHistoryItem, jsonMode: boolean): Promise<unknown> {
  try {
    const dataUrl = await fileToDataUri(`${config.storage.generatedDir}/${item.filename}`);
    return await request(base, "/api/metadata/read", { method: "POST", body: { dataUrl } });
  } catch (e) {
    (jsonMode ? err : out)(color.dim(`(metadata unavailable: ${errInfo(e).message})`));
    return null;
  }
}

function printItem(item: CliHistoryItem, metadata: unknown, base: string) {
    out(color.bold(item.filename));
    out(color.dim(`  prompt:`)   + ` ${item.prompt || ""}`);
    out(color.dim(`  size:`)     + ` ${item.size || ""}  quality: ${item.quality || ""}`);
    if (item.createdAt) out(color.dim(`  when:`) + ` ${new Date(item.createdAt).toISOString()}`);
    if (item.url) out(color.dim(`  url:`) + ` ${base}${item.url}`);
    if (metadata) {
      out(color.dim(`  metadata:`));
      const dump = JSON.stringify(metadata, null, 2).split("\n").map(l => "    " + l).join("\n");
      out(dump);
    }
}
