import { parseArgs } from "../lib/args.js";
import { resolveServer, request, type CliRequestError } from "../lib/client.js";
import { color, die, exitCodeForError, fail, json, out } from "../lib/output.js";
import { createCliRequestId } from "../lib/recover-output.js";
import { outcomeOfRun } from "../lib/runOutcome.js";
import { consumeCoreSse, failVideoRequest } from "../lib/videoGenerate.js";
import { buildWorkflowVideoRequest } from "../lib/workflowVideo.js";
import type { SessionGraph } from "../lib/workflowGraph.js";
import type { RunView } from "../../shared/run/view.js";
import { errInfo } from "../../lib/errInfo.js";

export const WORKFLOW_VIDEO_HELP = `
    video --session <id> --node <videoNodeId> [--run <requestId|runId>] [--timeout <sec>] [--json]
        Makes the clip of one video node of a planned workflow session ("plan" lists them as videoNodes). A video node is not a
        step of the plan: run the workflow first, then name its run with --run so the video takes the images that run stored
        (and the text of an MPW node that writes its prompt). A text-to-video plan (videoOnly) has no run: leave --run out.
        It uses the Grok account (no credits) and waits for the clip.
        Refused before anything is sent: WORKFLOW_VIDEO_NODE_NOT_FOUND, WORKFLOW_VIDEO_IMAGE_MISSING (an input has no result yet),
        WORKFLOW_VIDEO_PROMPT_MISSING, WORKFLOW_VIDEO_INPUT_UNSUPPORTED, WORKFLOW_VIDEO_LIMIT, WORKFLOW_RUN_NOT_FINISHED,
        DERIVED_NODE_NOT_RUN (an input is a split node, layers or segment, that shows no result, or a pick node whose saved choice no
        longer matches its split node's result; those are made and chosen only in the app).`;

const FLAGS = {
  json: { type: "boolean" }, server: { type: "string" }, help: { short: "h", type: "boolean" },
  session: { type: "string" }, node: { type: "string" }, run: { type: "string" }, timeout: { type: "string" },
} as const;

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

export async function workflowVideoSub(argv: string[]): Promise<void> {
  const args = parseArgs(argv, { flags: FLAGS });
  if (args.help) { out(WORKFLOW_VIDEO_HELP); return; }
  const sessionId = text(args.session), nodeId = text(args.node), runId = text(args.run);
  if (!sessionId || !nodeId) die(2, "usage: workflow video --session <id> --node <videoNodeId> [--run <requestId|runId>]");
  const asJson = Boolean(args.json);
  const refused = (e: unknown): never => {
    const err = e as CliRequestError;
    return fail({ json: asJson, code: String(err.code ?? "REQUEST_FAILED"), message: errInfo(e).message, exitCode: exitCodeForError(e) });
  };
  const server = await resolveServer({ serverFlag: args.server }).catch(refused);
  const { session } = await request<{ session: SessionGraph }>(server.base, `/api/sessions/${encodeURIComponent(sessionId!)}`).catch(refused);
  const view = runId ? await request<RunView>(server.base, `/api/runs/${encodeURIComponent(runId)}`).catch(refused) : null;
  if (view && outcomeOfRun(view).kind === "in-progress") {
    fail({ json: asJson, code: "WORKFLOW_RUN_NOT_FINISHED", message: `run ${runId} is still running; wait with workflow status --wait`, exitCode: 5 });
  }
  const requestId = createCliRequestId("wf_video");
  const built = buildWorkflowVideoRequest(session, nodeId!, view, { requestId, sessionId: sessionId! });
  if (built.ok === false) fail({ json: asJson, code: built.code, message: built.message, exitCode: 5 });
  if (!built.ok) return;
  const done = await consumeCoreSse(`${server.base}/api/video/generate`, built.body, args, requestId);
  if (!done?.filename) failVideoRequest(args, requestId, new Error("server did not return a video filename"));
  const answer = { ok: true, requestId, node: nodeId, mode: built.mode, images: built.images, filename: done.filename,
    url: done.url ?? `/generated/${encodeURIComponent(String(done.filename))}`, elapsed: done.elapsed ?? null, revisedPrompt: done.revisedPrompt ?? null };
  if (asJson) { json(answer); return; }
  out(color.green("✓ ") + `${answer.filename}  (${answer.mode}, ${built.images.length} image(s))`);
}
