import { parseArgs } from "../lib/args.js";
import { resolveServer, request } from "../lib/client.js";
import { out, die, dieWithError, color, json, fail, exitCodeForError } from "../lib/output.js";
import { hintForErrorCode } from "../lib/error-hints.js";

import { errInfo } from "../../lib/errInfo.js";
const SPEC = {
  flags: {
    json: { type: "boolean" },
    run: { type: "boolean" },
    details: { type: "boolean" },
    server: { type: "string" },
    help: { short: "h", type: "boolean" },
  },
};

const HELP = `
  heituz cancel <requestId> [--json] [--server <url>]

  Mark an in-flight job as canceled in the local HeiTuz server registry.
  --run treats the id as a whole run id or its requestId.
  --details prints the server cancellation answer; --run implies it.
`;

export default async function cancelCmd(argv: string[]) {
  const args = parseArgs(argv, SPEC);
  if (args.help) { out(HELP); return; }
  if (args._unknown.length) fail({ json: Boolean(args.json), code: "UNKNOWN_OPTION",
    message: `unknown option: ${args._unknown[0]}. Run heituz cancel --help for supported options.`, exitCode: 2 });

  const requestId = args.positional[0];
  if (!requestId) die(2, "requestId required");

  let server;
  try { server = await resolveServer({ serverFlag: args.server }); }
  catch (e) {
    const err = errInfo(e);
    if (args.json) fail({ json: true, code: err.code ?? "REQUEST_FAILED", message: err.message,
      extra: { requestId, status: err.status, hint: hintForErrorCode(err.code) }, exitCode: exitCodeForError(e) });
    dieWithError(e);
  }

  let answer;
  try {
    answer = await request(server.base, args.run ? `/api/runs/${encodeURIComponent(requestId)}/cancel` : `/api/inflight/${encodeURIComponent(requestId)}`, {
      method: args.run ? "POST" : "DELETE",
      timeoutMs: 30_000,
    });
  } catch (e) {
    const err = errInfo(e);
    if (args.json) fail({ json: true, code: err.code ?? "REQUEST_FAILED", message: err.message,
      extra: { requestId, status: err.status, hint: hintForErrorCode(err.code) }, exitCode: exitCodeForError(e) });
    dieWithError(e);
  }

  if (args.json) json(args.run || args.details ? answer : { ok: true, requestId });
  else out(color.green("✓ ") + `canceled ${requestId}`);
}
