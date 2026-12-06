import { readFile } from "fs/promises";
import { extname, basename } from "path";
import { parseArgs, type ParsedArgs } from "../lib/args.js";
import { resolveServer, request } from "../lib/client.js";
import { out, die, color, json, exitCodeForError, fail } from "../lib/output.js";
import { hintForErrorCode } from "../lib/error-hints.js";
import { errInfo } from "../../lib/errInfo.js";
import { getCliBrowserId } from "../lib/browser-id.js";

const HELP = `
  heituz history <subcommand> [options]

  Subcommands:
    rm <filename> [--permanent] [--yes]    Soft-delete (default) or hard-delete
    restore <filename> --trash-id <id>     Restore from trash
    favorite <filename>                    Toggle favorite status
    import <localfile>                     Import a local image into history

  Common options:
        --server <url>                     Override server URL
        --json                             JSON output
        --yes                              Skip destructive confirmation
`;

const COMMON_FLAGS = {
  json: { type: "boolean" },
  server: { type: "string" },
  yes: { type: "boolean" },
  permanent: { type: "boolean" },
  "trash-id": { type: "string" },
  help: { short: "h", type: "boolean" },
};

async function getServer(args: ParsedArgs) {
  try { return await resolveServer({ serverFlag: args.server }); }
  catch (e) { handle(e, args); }
}

function handle(e: unknown, args: ParsedArgs): never {
  const info = errInfo(e);
  if (args.json) fail({ json: true, code: info.code ?? "REQUEST_FAILED", message: info.message,
    extra: { hint: hintForErrorCode(info.code) }, exitCode: exitCodeForError(e) });
  const err = e as { message?: string; code?: string };
  die(exitCodeForError(e), `${err.message}${err.code ? ` (${err.code})` : ""}`);
}

async function readLine(): Promise<string> {
  return new Promise((resolve) => {
    let buf = "";
    process.stdin.setEncoding("utf-8");
    const onData = (chunk: Buffer | string) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl !== -1) {
        process.stdin.removeListener("data", onData);
        process.stdin.pause();
        resolve(buf.slice(0, nl));
      }
    };
    process.stdin.resume();
    process.stdin.on("data", onData);
  });
}

async function rmSub(argv: string[]) {
  const args = parseArgs(argv, { flags: COMMON_FLAGS });
  const filename = args.positional[0];
  if (!filename) die(2, "filename required");
  if (!args.yes && !process.stdin.isTTY) die(2, "destructive: pass --yes for non-TTY");
  if (!args.yes) {
    process.stdout.write(`${args.permanent ? "PERMANENTLY delete" : "Soft-delete"} ${filename}? [y/N] `);
    const ans = await readLine();
    if (!/^y(es)?$/i.test(ans.trim())) { out("(canceled)"); return; }
  }
  const server = await getServer(args);
  const path = args.permanent
    ? `/api/history/${encodeURIComponent(filename)}/permanent`
    : `/api/history/${encodeURIComponent(filename)}`;
  const resp = await request<{ trashId?: string } | null>(server.base, path, { method: "DELETE" }).catch((e: unknown) => handle(e, args));
  if (args.json) { json(resp); return; }
  out(color.green(args.permanent ? "✓ permanently deleted" : "✓ moved to trash"));
  if (resp?.trashId) out(color.dim(`  trashId: ${resp.trashId}`));
}

async function restoreSub(argv: string[]) {
  const args = parseArgs(argv, { flags: COMMON_FLAGS });
  const filename = args.positional[0];
  if (!filename) die(2, "filename required");
  const trashId = args["trash-id"];
  if (!trashId) die(2, "--trash-id required (returned by `history rm <filename>`)");
  const server = await getServer(args);
  const resp = await request(server.base, `/api/history/${encodeURIComponent(filename)}/restore`, {
    method: "POST",
    body: { trashId },
  }).catch((e: unknown) => handle(e, args));
  if (args.json) { json(resp); return; }
  out(color.green("✓ restored"));
}

async function favoriteSub(argv: string[]) {
  const args = parseArgs(argv, { flags: COMMON_FLAGS });
  const filename = args.positional[0];
  if (!filename) die(2, "filename required");
  const server = await getServer(args);
  const browserId = getCliBrowserId();
  const resp = await request<{ isFavorite?: boolean }>(server.base, "/api/history/favorite", {
    method: "POST",
    body: { filename },
    headers: { "X-Imggen2-Browser-Id": browserId },
  }).catch((e: unknown) => handle(e, args));
  if (args.json) { json(resp); return; }
  out(color.green(resp.isFavorite ? "✓ favorited" : "✓ unfavorited"));
}

async function importSub(argv: string[]) {
  const args = parseArgs(argv, { flags: COMMON_FLAGS });
  const filepath = args.positional[0];
  if (!filepath) die(2, "filename required");
  const buf = await readFile(filepath).catch((e: unknown) => handle(e, args));
  const ext = extname(filepath).toLowerCase();
  const mime =
    ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" :
    ext === ".webp" ? "image/webp" : "image/png";
  const server = await getServer(args);
  const resp = await request<{ item?: { filename?: string } } | null>(server.base, "/api/history/import-local", {
    method: "POST",
    body: buf,
    raw: true,
    headers: {
      "Content-Type": mime,
      "X-Imggen2-Original-Filename": encodeURIComponent(basename(filepath)),
    },
  }).catch((e: unknown) => handle(e, args));
  if (args.json) { json(resp); return; }
  out(color.green("✓ imported as ") + (resp?.item?.filename || "(unknown)"));
}

const SUB: Record<string, (argv: string[]) => Promise<void>> = {
  rm: rmSub,
  restore: restoreSub,
  favorite: favoriteSub,
  import: importSub,
};

export default async function historyCmd(argv: string[]) {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h") { out(HELP); return; }
  const args = parseArgs(argv.slice(1), { flags: COMMON_FLAGS });
  if (args.help) { out(HELP); return; }
  if (sub.startsWith("-") || args._unknown.length) fail({ json: Boolean(args.json), code: "UNKNOWN_OPTION",
    message: `unknown option: ${sub.startsWith("-") ? sub : args._unknown[0]}. Run heituz history --help for supported options.`, exitCode: 2 });
  const handler = SUB[sub];
  if (!handler) die(2, `unknown subcommand: ${sub}\n${HELP}`);
  return handler(argv.slice(1));
}
