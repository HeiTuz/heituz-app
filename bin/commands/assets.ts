import { parseArgs } from "../lib/args.js";
import { resolveServer, request } from "../lib/client.js";
import { fail, json, out, exitCodeForError } from "../lib/output.js";
import { errInfo } from "../../lib/errInfo.js";

export const ASSETS_HELP = `
  heituz assets <list|folders|tags> [--json] [--server <url>]

  list [--kind <kind>] [--folder-id <id>] [--tag <tag>] [--q <text>]
       [--file-path <path>] [--cursor <cursor>] [--limit <n>] [--json]
  folders [--json]
  tags [--json]

  로컬 라이브러리를 조회합니다. 생성이나 로그인은 수행하지 않습니다.
`;

export async function runAssets(argv: string[]): Promise<void> {
  const args = parseArgs(argv, { flags: {
    json: { type: "boolean" }, server: { type: "string" },
    help: { short: "h", type: "boolean" }, kind: { type: "string" },
    "folder-id": { type: "string" }, tag: { type: "string" }, q: { type: "string" },
    "file-path": { type: "string" }, cursor: { type: "string" }, limit: { type: "string" },
  } });
  if (args.help || !args.positional.length) { out(ASSETS_HELP); return; }
  const [sub] = args.positional;
  if (args._unknown.length || args.positional.length !== 1 || !["list", "folders", "tags"].includes(sub ?? "")) {
    fail({ json: Boolean(args.json), code: "INVALID_ARGS", message: ASSETS_HELP, exitCode: 2 });
  }
  const query = new URLSearchParams();
  for (const [flag, key] of [["kind", "kind"], ["folder-id", "folderId"], ["tag", "tag"],
    ["q", "q"], ["file-path", "filePath"], ["cursor", "cursor"], ["limit", "limit"]]) {
    if (flag && key && typeof args[flag] === "string") query.set(key, String(args[flag]));
  }
  const path = sub === "list" ? `/api/assets?${query}` : `/api/assets/${sub}`;
  try {
    const server = await resolveServer({ serverFlag: args.server });
    json(await request(server.base, path));
  } catch (error) {
    const info = errInfo(error);
    fail({ json: Boolean(args.json), code: info.code ?? "ASSETS_FAILED",
      message: info.message, exitCode: exitCodeForError(error) });
  }
}
