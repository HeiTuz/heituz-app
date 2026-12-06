import { parseArgs } from "../lib/args.js";
import { resolveServer, request } from "../lib/client.js";
import { fail, json, out, exitCodeForError } from "../lib/output.js";
import { errInfo } from "../../lib/errInfo.js";

export const PRESETS_HELP = `
  heituz presets list [--family <family>] [--q <text>] [--limit <n>]
                       [--cursor <cursor>] [--json] [--server <url>]

  서버의 프리셋 피드 페이지를 조회합니다. nextCursor로 다음 페이지를 요청합니다.
  피드 원격 동기화 여부는 서버 설정을 따릅니다.
`;

export async function runPresets(argv: string[]): Promise<void> {
  const args = parseArgs(argv, { flags: {
    json: { type: "boolean" }, server: { type: "string" },
    help: { short: "h", type: "boolean" }, family: { type: "string" },
    q: { type: "string" }, limit: { type: "string" }, cursor: { type: "string" },
  } });
  if (args.help || !args.positional.length) { out(PRESETS_HELP); return; }
  if (args._unknown.length || args.positional.length !== 1 || args.positional[0] !== "list") {
    fail({ json: Boolean(args.json), code: "INVALID_ARGS", message: PRESETS_HELP, exitCode: 2 });
  }
  const query = new URLSearchParams();
  for (const key of ["family", "q", "limit", "cursor"]) {
    if (typeof args[key] === "string") query.set(key, String(args[key]));
  }
  try {
    const server = await resolveServer({ serverFlag: args.server });
    json(await request(server.base, `/api/presets/feed?${query}`));
  } catch (error) {
    const info = errInfo(error);
    fail({ json: Boolean(args.json), code: info.code ?? "PRESETS_FAILED",
      message: info.message, exitCode: exitCodeForError(error) });
  }
}
