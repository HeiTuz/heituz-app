import { z } from "zod";
import { runDetails, runPreviews, withStructuredContent } from "./mcpStructured.js";
import { VIDEO_ASPECT_RATIOS, VIDEO_DURATION_MAX, VIDEO_DURATION_MIN, VIDEO_IMAGE_ROLES, VIDEO_RESOLUTIONS } from "../../shared/workflow/videoNode.js";
import { STYLING_SLOTS } from "../../shared/workflow/styling.js";
import { QUALITY_VOCABULARY } from "./workflowQualityEdit.js";
import { deliverOriginals, resultFilesShape } from "./mcpDelivery.js";
import { MCP_MORE_TOOLS } from "./mcpServerToolsMore.js";

/**
 * Tools exposed by `heituz mcp` to agent clients (Claude Code, Codex). Each tool maps to one `heituz <command> --json`
 * invocation, so generation keeps the CLI's model resolution, request ids, result placement and failure reporting.
 * Positional text goes after `--`, so a prompt that starts with "-" is never read as a flag.
 */
export type CliRunner = (args: string[], options?: { readonly signal?: AbortSignal; readonly stdin?: string }) => Promise<{ code: number; stdout: string; stderr: string }>;

const optional = (flag: string, value: unknown) => (value === undefined || value === "" ? [] : [flag, String(value)]);
const regenerationShape = {
  new: z.boolean().optional().describe("Request a new generation instead of reusing the identical request; may bill again"),
  supersede: z.array(z.string().min(1).regex(/^[^,]+$/)).min(1).max(24).optional().describe("With new:true only: uncertain attempt IDs; explicitly accepts one more billed call for each. Ask the user before setting"),
};
const regenerationArgs = (a: Args<typeof regenerationShape>) => [
  ...(a.new ? ["--new"] : []), ...optional("--supersede", a.supersede?.join(",")),
];

const generateShape = {
  ...regenerationShape,
  prompt: z.string().min(1).describe("Image prompt"),
  model: z.string().optional().describe("Model id/alias or lane/model from heituz_models; omitted with provider = that lane's default; both omitted = configured CLI default, or NO_DEFAULT_MODEL"),
  provider: z.string().optional().describe("Lane from heituz_models, e.g. oauth or grok. auto is rejected. Account lanes use subscription limits; API/credit lanes require their own credentials/balance"),
  quality: z.enum(["low", "medium", "high", "xhigh", "max"]).optional().describe("Default low; supported values depend on the model"),
  size: z.string().optional().describe("WxH or model-specific size/auto, e.g. 1024x1024; default 1024x1024, subject to model constraints"),
  count: z.number().int().min(1).max(8).optional().describe("Image count, default 1"),
  refs: z.array(z.string()).max(10).optional().describe("Absolute paths of reference images"),
  outDir: z.string().optional().describe("Absolute directory to also save the result files into; refused together with async"),
  async: z.boolean().optional().describe("true: return the requestId as soon as the server accepts the request, then wait with heituz_run_status (id=requestId). Results stay in the server library (heituz_result_files returns the originals), so outDir is refused with it"),
  session: z.string().optional().describe("Existing HeiTuz session ID to associate with the results"),
  spendCap: z.number().int().min(0).optional().describe("Required when the target lane bills credits (billing:\"credits\" in heituz_models, e.g. fal): the user's approved ceiling, checked against the number of images before anything is sent (images counted 1 each); it is a consent gate, the server does not meter actual credit use against it. Ask the user for the number; never pick it yourself. Without it a credit lane is refused (CREDIT_SPEND_CAP_REQUIRED) and nothing is sent. Not needed on subscription lanes"),
};

const editShape = {
  ...regenerationShape,
  file: z.string().min(1).describe("Absolute path of the image to edit"),
  prompt: z.string().min(1),
  model: z.string().optional().describe("Registered bare image model id or luna/sol/astra alias; lane/model syntax is not accepted here. Omitted is sent unset to the server, not resolved through CLI defaults"),
  provider: z.string().optional().describe("Registered provider id, or auto; omitted is sent unset to the server. Check model/provider readiness with heituz_models"),
  quality: z.enum(["low", "medium", "high", "xhigh", "max"]).optional().describe("Default low; supported values depend on the model"),
  size: z.string().optional().describe("Default 1024x1024; model constraints apply"),
  out: z.string().optional().describe("Absolute output file path"),
  spendCap: z.number().int().min(0).optional().describe("Required when the target lane bills credits (billing:\"credits\" in heituz_models, e.g. fal): the user's approved ceiling, checked against the number of images before anything is sent (images counted 1 each); it is a consent gate, the server does not meter actual credit use against it. Ask the user for the number; never pick it yourself. Without it a credit lane is refused (CREDIT_SPEND_CAP_REQUIRED) and nothing is sent. Not needed on subscription lanes"),
};

const videoShape = {
  prompt: z.string().min(1).describe("What happens in the clip: visual flow, motion, sound or no music, dialogue or none, and the ending frame"),
  images: z.array(z.string().min(1)).max(7).optional().describe("Absolute paths of png/jpeg/webp images. None: text to video. One: the first frame (or a reference with imageRole reference). Two or more: references"),
  imageRole: z.enum(["start", "reference"]).optional().describe("Only for exactly one image: start (default) animates it, reference carries its subject into a new scene"),
  resolution: z.enum(["480p", "720p", "1080p"]).optional().describe("Default 480p. 1080p takes no references"),
  aspectRatio: z.enum(["auto", "16:9", "4:3", "3:2", "1:1", "2:3", "3:4", "9:16"]).optional().describe("Default auto"),
  duration: z.number().int().min(1).max(15).optional().describe("Seconds, default 5"),
  voices: z.array(z.string().min(1)).max(3).optional().describe("Preset voice ids for the subject (e.g. eve, leo); an unknown id answers with the valid list"),
  outDir: z.string().optional().describe("Absolute directory to also save the video into"),
  session: z.string().optional().describe("Existing HeiTuz session ID to associate with the clip"),
};

type Args<S extends z.ZodRawShape> = z.infer<z.ZodObject<S>>;

const planShape = {
  templateId: z.string().min(1),
  prompt: z.string().min(1).optional().describe("New prompt: the text of the one prompt node feeding the final image node, or that node's own prompt when no prompt node feeds it. Refused (WORKFLOW_PROMPT_UNCLEAR) when several prompt nodes feed it."),
  title: z.string().optional().describe("Session title"),
  edits: z.array(z.object({
    node: z.string().min(1).max(200).describe("A node id from heituz_workflows editNodes, or kind:reference | kind:generator | kind:text | kind:video | kind:styling (must match exactly one node)"),
    set: z.object({
      images: z.array(z.string().min(1)).min(1).max(6).optional().describe("Absolute paths of png/jpeg/webp photos to attach to an image-load (reference) node; the node must be wired to a generator img slot"),
      size: z.string().min(1).max(40).regex(/^[A-Za-z0-9:._x-]+$/).optional().describe("Generator size, e.g. grok:3:4:1k or 1024x1536"),
      n: z.number().int().min(1).max(100).optional().describe("Generator image count"),
      quality: z.enum(QUALITY_VOCABULARY).optional().describe("Generator quality, written to the node's saved options; only the values its model takes (editNodes current.qualities) are accepted"),
      prompt: z.string().min(1).optional().describe("Text node prompt, or a video node's own prompt (only while no text or MPW node feeds it)"),
      duration: z.number().int().min(VIDEO_DURATION_MIN).max(VIDEO_DURATION_MAX).optional().describe("Video node length in seconds, 1-15"),
      resolution: z.enum(VIDEO_RESOLUTIONS).optional().describe("Video node resolution; 1080p cannot be used with reference images"),
      aspectRatio: z.enum(VIDEO_ASPECT_RATIOS).optional().describe("Video node aspect ratio"),
      imageRole: z.enum(VIDEO_IMAGE_ROLES).optional().describe("Video node: start = the one connected image is the first frame, reference = images guide the video (up to 14)"),
      slots: z.record(z.string(), z.array(z.string().min(1)).max(6).nullable()).optional().describe(`Styling node (kind:styling): slot name -> 1-6 distinct absolute paths of png/jpeg/webp photos (the files are put into the library), null or [] empties the slot. Slots: ${STYLING_SLOTS.join(", ")}. person is needed, at least one of outer/top/bottom/dress, a dress takes no top or bottom, 10 photos at most, none twice. The node's prompt is composed again from slots and styling; image count and size are edited on the generator`),
      styling: z.record(z.string(), z.string()).optional().describe("Styling node (kind:styling): option key -> value, e.g. {\"outer.fit\":\"over\"}; \"\" = unspecified. editNodes current.options of the styling node lists every key and its values; an unknown key or value is refused with the valid ones"),
    }).strict().refine((set) => Object.values(set).some((value) => value !== undefined), "set must contain at least one field"),
  }).strict()).max(16).optional().describe("Node edits applied before planning. A wrong edit, a missing or unsupported file is refused before anything is created."),
};

export const MCP_TOOLS = {
  ...MCP_MORE_TOOLS,
  heituz_status: {
    description: "HeiTuz version, running server and ChatGPT/Grok account login state, plus mcp.contract (the version of this tool set) and mcp.tools.",
    shape: {},
    toArgs: () => ["status", "--json"],
  },
  heituz_models: {
    description: "Image/video model catalog: kinds.image and kinds.video contain lane, id, status, billing (subscription = the user's own account, credits = needs a spendCap, dev = development lane), executable and capabilities. Check executable and account status before choosing a lane.",
    shape: { kind: z.enum(["image", "video"]).optional(), lane: z.string().optional() },
    toArgs: (a: { kind?: string; lane?: string }) => ["models", "--json", ...optional("--kind", a.kind), ...optional("--lane", a.lane)],
  },
  heituz_generate: {
    description: "Generate image(s) through the chosen model/lane after checking status/models and account or credit readiness. On a credit lane pass the user-approved spendCap or the call is refused. Waits synchronously (HTTP timeout 600s, not a total tool deadline) and returns images[].path, filename, requestedSize and actualSize; with async:true it returns the requestId as soon as the server accepts it (poll heituz_run_status; outDir is refused). Files normally stay in the server library; outDir saves local copies, with a local output fallback if the server path is unavailable. Repeating identical input reuses the request; a recovered result may report a server URL instead of a path.",
    shape: generateShape,
    toArgs: (a: Args<typeof generateShape>) => [
      "gen", "--json", ...(a.async ? ["--detach"] : []), "--timeout", "600",
      ...optional("--model", a.model), ...optional("--provider", a.provider), ...optional("--quality", a.quality),
      ...optional("--size", a.size), ...optional("--count", a.count), ...optional("--out-dir", a.outDir),
      ...optional("--session", a.session), ...optional("--spend-cap", a.spendCap), ...(a.refs ?? []).flatMap((ref) => ["--ref", ref]),
      ...regenerationArgs(a), "--", a.prompt,
    ],
  },
  heituz_edit: {
    description: "Edit an existing image after checking status/models and account or credit readiness; a credit lane needs the user-approved spendCap. Waits synchronously (HTTP timeout 600s, not a total tool deadline). Returns path for the output file; out saves locally. Repeating identical input reuses the request; recovered results may use a server URL. Model/provider omission is passed to the server rather than the generate tool's CLI model resolver.",
    shape: editShape,
    toArgs: (a: Args<typeof editShape>) => [
      "edit", "--json", "--timeout", "600", "--prompt", a.prompt,
      ...optional("--model", a.model), ...optional("--provider", a.provider), ...optional("--quality", a.quality),
      ...optional("--size", a.size), ...optional("--out", a.out), ...optional("--spend-cap", a.spendCap), ...regenerationArgs(a), "--", a.file,
    ],
  },
  heituz_result_files: {
    description: "Return ORIGINAL stored run files as base64 MCP resources, with filename, MIME and byte size in a manifest. id is a requestId/runId; files optionally selects stored filenames, never arbitrary paths or URLs. Up to 8 files, 8 MiB per file, 16 MiB total raw bytes (base64 adds ~1/3); maxBytes can lower the total. Omitted files have explicit reasons. Reads MCP-local paths or downloads only from the configured HeiTuz server. Does not change thumbnails.",
    shape: resultFilesShape,
    toArgs: (a: { id: string }) => ["workflow", "status", "--json", "--", a.id],
  },
  heituz_video_generate: {
    description: "Generate one video using the Grok lane's default video model and account usage limits (no HeiTuz credits). SSE waits up to 540 seconds; download has a separate timeout, so this is not a total deadline. Returns path (local absolute file), filename and requestId. After interruption inspect heituz_jobs with terminal:true using the requestId when available; do not blindly regenerate.",
    shape: videoShape,
    toArgs: (a: Args<typeof videoShape>) => [
      "video", "--json", "--provider", "grok", "--timeout", "540",
      ...optional("--resolution", a.resolution), ...optional("--aspect-ratio", a.aspectRatio), ...optional("--duration", a.duration),
      ...optional("--out-dir", a.outDir), ...optional("--session", a.session),
      ...(a.images ?? []).flatMap((image) => ["--ref", image]), ...(a.images?.length === 1 && a.imageRole === "reference" ? ["--as-reference"] : []),
      ...(a.voices ?? []).flatMap((voice) => ["--voice", voice]),
      "--", a.prompt,
    ],
  },
  heituz_recent: {
    description: "Most recent images in the HeiTuz library.",
    shape: { count: z.number().int().min(1).max(100).optional(), session: z.string().optional() },
    toArgs: (a: { count?: number; session?: string }) => ["ls", "--json", ...optional("--count", a.count ?? 20), ...optional("--session", a.session)],
  },
  heituz_jobs: {
    description: "In-flight HeiTuz jobs (request ids, kinds, states).",
    shape: { terminal: z.boolean().optional().describe("Include finished jobs") },
    toArgs: (a: { terminal?: boolean }) => ["ps", "--json", ...(a.terminal ? ["--terminal"] : [])],
  },
  heituz_cancel: {
    description: "Cancel a job or whole run. requestId accepts a runId or run requestId when scope:run. Set scope:job or scope:run to return the server's cancellation answer; omitted scope keeps the legacy acknowledgement. Already sent provider work may still finish or be billed: inspect the returned outcome and poll run_status/jobs.",
    shape: { requestId: z.string().min(1), scope: z.enum(["job", "run"]).optional() },
    toArgs: (a: { requestId: string; scope?: string }) => ["cancel", "--json",
      ...(a.scope === "run" ? ["--run"] : []), ...(a.scope ? ["--details"] : []), "--", a.requestId],
  },
  heituz_workflows: {
    description: "Saved HeiTuz workflows (node templates): id, name, image lanes and counts, MPW engines, runnable and targets (the final image nodes a run would target; videoOnly true = a text-to-video workflow with no image node), and editNodes - the nodes a plan can edit (node id, kind reference|generator|text|styling|video, editable fields, current values; a generator also shows its input count, which node feeds each img slot, its quality and the qualities its model takes; a styling node shows its slotNames, the photos in its slots, the options set and options, every option key with its allowed values). Pass templateId to list one workflow. Read editNodes before passing edits to heituz_workflow_plan.",
    shape: { templateId: z.string().min(1).optional().describe("Only this workflow") },
    toArgs: (a: { templateId?: string }) => ["workflow", "list", "--json", ...optional("--template", a.templateId)],
  },
  heituz_workflow_plan: {
    description: "Open a saved workflow as a new session and return a plan without provider calls: sessionId, graphVersion, targets, requestId, planHash, steps and accounts. Repeating creates another session. ready:false can mean missing login or another lane prerequisite; inspect its reason. Read heituz_workflows editNodes first. Attach photos with edits such as {node:\"kind:reference\",set:{images:[\"/abs/photo.png\"]}} and {node:\"kind:generator\",set:{size:\"grok:3:4:1k\",n:8}}; a styling worn-look workflow takes {node:\"kind:styling\",set:{slots:{person:[\"/abs/model.png\"],top:[\"/abs/top.png\"]},styling:{\"top.fit\":\"over\"}}} (its sentence is composed from these, never set by hand; a slot rule the plan would refuse is refused before any photo is imported). For each reference check deliveredSteps === feedsSteps && feedsSteps > 0, rather than comparing against every image step. requestOptions maps each image node id to its saved request options (quality, size, format, ...). Pass the plan to heituz_workflow_run. If spendCapRequired, tell the user the spend and ask for a cap. For videoOnly, targets/steps are empty and requestId is null: call heituz_workflow_video for each videoNodes[].node without runId.",
    shape: planShape,
    toArgs: (a: Args<typeof planShape>) => ["workflow", "plan", "--json", ...optional("--prompt", a.prompt), ...optional("--title", a.title), ...(a.edits?.length ? ["--edits", JSON.stringify(a.edits)] : []), "--", a.templateId],
  },
  heituz_workflow_run: {
    description: "Start exactly the plan heituz_workflow_plan or heituz_graph_plan returned (this sends requests and uses the accounts or credits the plan shows). Returns at once with the requestId; follow it with heituz_run_status. Calling again with the same values returns the run already started, never a second one.",
    shape: { sessionId: z.string().min(1), graphVersion: z.number().int().min(0), targets: z.array(z.string().min(1).regex(/^[^,]+$/)).min(1).max(8).describe("The plan's targets, as it returned them"),
      requestId: z.string().min(1), planHash: z.string().min(1),
      spendCap: z.number().int().min(0).optional().describe("Required when the plan says spendCapRequired (it sends steps to a credit lane): the most the run may use, images and credits counted 1 each as the plan's spend. Ask the user for this number; never pick it yourself. Below spend, or missing, the run is refused and nothing is sent") },
    toArgs: (a: { sessionId: string; graphVersion: number; targets: string[]; requestId: string; planHash: string; spendCap?: number }) => [
      "workflow", "run", "--json", "--session", a.sessionId, "--graph-version", String(a.graphVersion), "--target", a.targets.join(","),
      "--request-id", a.requestId, "--plan-hash", a.planHash, ...optional("--spend-cap", a.spendCap),
    ],
  },
  heituz_workflow_video: {
    description: "Make the clip of one Grok video node in a workflow session (template plans list videoNodes). Video is separate from the image plan: run with heituz_workflow_run, wait with heituz_run_status, then pass its requestId as runId to use stored images; a videoOnly template plan calls this without runId. Uses Grok account limits (no HeiTuz credits). SSE waits up to 540 seconds, not a total tool deadline. Returns filename and url (possibly relative to the HeiTuz server), not a local downloaded path.",
    shape: { sessionId: z.string().min(1), node: z.string().min(1).describe("A videoNodes[].node from the plan"), runId: z.string().min(1).optional().describe("requestId or runId of the finished workflow run whose images (and MPW text) the video uses") },
    toArgs: (a: { sessionId: string; node: string; runId?: string }) => ["workflow", "video", "--json", "--timeout", "540", "--session", a.sessionId, "--node", a.node, ...optional("--run", a.runId)],
  },
  heituz_run_status: {
    description: "State of a HeiTuz run by requestId or runId. files[].path is the server's absolute file path, or null when not reported; files[].url is relative to the server. wait (seconds) waits for completion first. prompt, revisedPrompt and refsCount come from sidecars only when readable by this MCP process; mpwPrompt is the MPW step's final text. thumbnails:true embeds base64 JPEG previews only for readable paths; missing previews do not mean missing results.",
    shape: { id: z.string().min(1).describe("requestId or runId"), wait: z.number().int().min(0).max(540).optional(),
      thumbnails: z.boolean().optional().describe("Also return up to 8 stored images as small JPEG previews (512 px long side) you can look at; the files stay where files[].path says") },
    toArgs: (a: { id: string; wait?: number }) => ["workflow", "status", "--json", ...optional("--wait", a.wait), "--", a.id],
  },
  heituz_node_catalog: {
    description: "List graph node types (each with a one-line summary, ports, parameters, execution support), rules (what heituz_graph_validate rejects, with the issue code), three validated examples and lanes (subscription vs credits billing). Build imggen2.workflow/1 JSON from an example, then call heituz_graph_validate.",
    shape: {},
    toArgs: () => ["graph", "catalog", "--json"],
  },
  heituz_graph_validate: {
    description: "Validate imggen2.workflow/1 graph JSON locally, without saving or generating. Returns ok and issues; invalid graphs are tool errors.",
    shape: { graph: z.record(z.string(), z.unknown()).describe("Logical imggen2.workflow/1 JSON object") },
    toArgs: () => ["graph", "validate", "-", "--json"],
  },
  heituz_graph_save: {
    description: "Validate and save logical graph JSON as a new session, or replace sessionId's graph with version checking. Returns sessionId and graphVersion. Plan with heituz_graph_plan; execute only with heituz_workflow_run.",
    shape: { graph: z.record(z.string(), z.unknown()), sessionId: z.string().min(1).optional(), title: z.string().optional() },
    toArgs: (a: { sessionId?: string; title?: string }) => ["graph", "save", "-", "--json", ...optional("--session", a.sessionId), ...optional("--title", a.title)],
  },
  heituz_graph_plan: {
    description: "Dry-run a saved session graph without provider calls. Omitted targets select final image nodes. Review returned plan/accounts, then pass the plan to heituz_workflow_run. Grok video runs separately with heituz_workflow_video; fal video supports configuration and saving only.",
    shape: { sessionId: z.string().min(1), targets: z.array(z.string().min(1).regex(/^[^,]+$/)).min(1).max(8).optional() },
    toArgs: (a: { sessionId: string; targets?: string[] }) => ["graph", "plan", "--json", "--session", a.sessionId, ...optional("--targets", a.targets?.join(","))],
  },
  heituz_graph_export: {
    description: "Export a saved session graph as logical imggen2.workflow/1 JSON. Exposed parameters and UI metadata beyond coordinates are not preserved.",
    shape: { sessionId: z.string().min(1) },
    toArgs: (a: { sessionId: string }) => ["graph", "export", "--json", "--session", a.sessionId],
  },
} as const;

export type ToolName = keyof typeof MCP_TOOLS;

/**
 * The version of this tool set as an agent sees it: names, arguments and answers. Raise it whenever a tool is added, removed or
 * changes what it takes or returns (tests/cli-mcp-server.test.ts holds the snapshot), so an agent can tell what it may call.
 * 2: imggen2_video_generate, spendCap on imggen2_workflow_run, thumbnails on imggen2_run_status.
 * 3: imggen2_workflow_video, videoNodes in the imggen2_workflow_plan answer.
 * 4: targets (a list) in place of target in the imggen2_workflow_plan answer and imggen2_workflow_run; targets in imggen2_workflows.
 * 5: text-to-video workflows: videoOnly in imggen2_workflows and the imggen2_workflow_plan answer (empty targets, null requestId).
 * 6: logical graph catalog, validate, save, plan and export tools.
 * 7: original result resources, generation submission, optional regeneration and run cancellation.
 * 8: structured results, output schemas and additive node/preview metadata.
 * 9: removed the imggen2_cardnews_* tools.
 * 10: imggen2_layers (Seedream 5.5 layer decomposition of a library image).
 * 11: spendCap became required on imggen2_layers (a fal credit lane; refused before the CLI runs without it).
 * 12: additive only. spendCap on imggen2_generate, imggen2_generate_submit and imggen2_edit (a credit lane without it is refused with
 *     CREDIT_SPEND_CAP_REQUIRED); failed calls carry exitCode and retry (safe | in-doubt | fix-input | fix-setup) in structuredContent, and
 *     code is the step's reasonCode instead of REQUEST_FAILED; requestOptions in the imggen2_workflow_plan answer; summary, rules,
 *     examples and lanes in imggen2_node_catalog; billing per model in imggen2_models. imggen2_workflow_plan, imggen2_workflow_run and
 *     imggen2_run_status keep their names, arguments, content[].text fields and isError meaning.
 * 13: removals. imggen2_generate_submit (use imggen2_generate with async:true; outDir is refused with it), imggen2_graph_run (graph_save ->
 *     graph_plan -> workflow_run -> run_status), imggen2_prompt_import_json/_preview/_folder (the CLI `prompts import` stays) and every
 *     outputSchema (structuredContent is still sent). imggen2_workflow_plan, imggen2_workflow_run and imggen2_run_status are unchanged.
 * 14: imggen2_layers 제거(레이어 분할 폐기)
 * 15: additive only. kind:styling edits on imggen2_workflow_plan (set.slots, set.styling) and the styling node in imggen2_workflows editNodes
 *     (slotNames, slots, styling, options). Other tools and fields are unchanged.
 * 16: rename only (product name HeiTuz). Server name heituz and every tool imggen2_* → heituz_*; arguments and answers are unchanged.
 *     Lines 2 to 15 keep the names their tools had at the time.
 */
export const MCP_CONTRACT_VERSION = 16;

/** heituz_status answers with the CLI's status plus which tool set this server speaks. */
function withContract(stdout: string): string {
  try {
    const status = JSON.parse(stdout.trim()) as Record<string, unknown>;
    return JSON.stringify({ ...status, mcp: { contract: MCP_CONTRACT_VERSION, tools: Object.keys(MCP_TOOLS) } });
  } catch {
    return stdout.trim();
  }
}

async function failedRunOriginals(code: number, stdout: string, input: Record<string, unknown>, signal?: AbortSignal) {
  if (code !== 1 && code !== 9) return null;
  let value: unknown;
  try { value = JSON.parse(stdout); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; return null; }
  const parsed = z.object({ ok: z.literal(false), requestId: z.string().min(1), runId: z.string().min(1),
    outcome: z.enum(["failed", "canceled", "in-doubt"]), state: z.enum(["failed", "canceled", "unknown", "blocked_unknown"]),
    steps: z.array(z.object({ nodeId: z.string(), nodeType: z.string(), state: z.string() }).passthrough()),
    files: z.array(z.object({ filename: z.string(), path: z.string().nullable().optional() }).passthrough()),
  }).passthrough().safeParse(value);
  if (!parsed.success) return null;
  const status = parsed.data;
  if (code === 9 ? status.outcome !== "in-doubt" || !["unknown", "blocked_unknown"].includes(status.state)
    : status.outcome !== status.state || !["failed", "canceled"].includes(status.state)) return null;
  const delivery = await deliverOriginals(stdout, input, signal);
  const result = { ...delivery.structuredContent, ...status, ok: false };
  return { ...delivery, isError: true, structuredContent: result,
    content: [{ type: "text" as const, text: JSON.stringify(result) }, ...delivery.content.slice(1)] };
}

/** One CLI run → one MCP tool result; a non-zero exit is a tool error carrying the CLI's own JSON or stderr. */
export async function callTool(run: CliRunner, name: ToolName, input: Record<string, unknown>, signal?: AbortSignal) {
  if (name === "heituz_generate" && input.async === true && input.outDir !== undefined) {
    const message = "async:true leaves the results in the server library; outDir only applies to a synchronous generate. Drop one of them";
    return withStructuredContent({ content: [{ type: "text" as const, text: JSON.stringify({ ok: false, code: "INVALID_ARGUMENT", message }) }], isError: true },
      { exitCode: 2, tool: name });
  }
  const toArgs = MCP_TOOLS[name].toArgs as (a: Record<string, unknown>) => string[];
  const stdin = name === "heituz_graph_validate" || name === "heituz_graph_save" ? JSON.stringify(input.graph) : undefined;
  const { code, stdout, stderr } = await run(toArgs(input), { ...(signal ? { signal } : {}), ...(stdin === undefined ? {} : { stdin }) });
  if (name === "heituz_result_files" && code === 0) return deliverOriginals(stdout, input, signal);
  if (name === "heituz_result_files") {
    const delivery = await failedRunOriginals(code, stdout, input, signal);
    if (delivery) return delivery;
  }
  const answer = name === "heituz_status" && code === 0 ? withContract(stdout) : stdout.trim();
  const text = answer || stderr.trim() || `heituz exited with code ${code}`;
  const result = withStructuredContent({ content: [{ type: "text" as const, text }], ...(code === 0 ? {} : { isError: true }) }, { exitCode: code, tool: name });
  if (name !== "heituz_run_status") return result;
  const details = typeof result.structuredContent?.runId === "string" ? await runDetails(run, input, signal) : {};
  const previews = input.thumbnails === true && Array.isArray(result.structuredContent?.files) ? await runPreviews(stdout) : undefined;
  return { ...result, content: [...result.content, ...(previews?.images ?? [])],
    structuredContent: { ...result.structuredContent, ...details, ...(previews ? { previews: previews.previews } : {}) } };
}
