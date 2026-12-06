import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { config as runtimeConfig } from "../../config.js";
import { parseArgs, type ParsedArgs } from "../lib/args.js";
import { resolveServer, request, type CliRequestError } from "../lib/client.js";
import { out, die, color, json, exitCodeForError, exitFlushed, fail } from "../lib/output.js";
import { EXIT_OUTCOME_UNKNOWN, outcomeOfRun, storedFilesOf, whereIs, type StoredFile } from "../lib/runOutcome.js";
import {
  alignTemplateNodeIds, describeTemplateGraph, editableNodes, emptyReferenceNodes, sessionGraphOfTemplate, withTargetPrompt, workflowNodeKind, workflowTargets, MAX_WORKFLOW_TARGETS, type TemplateGraph,
} from "../lib/workflowGraph.js";
import { attachEditPhotos, leftoversExtra, loadEditPhotos, parseEditsFlag, planGraphEdits, type EditRefusal } from "../lib/workflowEditPlan.js";
import { discardAttached, isNothing, thingsOf, type AttachedThings } from "../lib/workflowAttach.js";
import { commitAttached } from "../lib/workflowAttachReuse.js";
import { checkReferenceDelivery, type AttachedReferenceRecord, type PlanStepLike, type ReferenceDelivery } from "../lib/workflowReferenceDelivery.js";
import type { ResolvedEdit } from "../lib/workflowGraph.js";
import { checkRunSpendCap, creditStepCount } from "../lib/workflowSpend.js";
import { isVideoOnlyWorkflow, videoNodesOf } from "../lib/workflowVideo.js";
import { requestOptionsByNode } from "../lib/workflowQualityEdit.js";
import { pickListing } from "../lib/workflowPickNode.js";
import { splitListing, splitNotRunRefusal, unrunSplitReaders } from "../lib/workflowSplitNode.js";
import { canvasGraphToWorkflow } from "../../shared/workflow/fromCanvas.js";
import { WORKFLOW_VIDEO_HELP, workflowVideoSub } from "./workflowVideo.js";
import type { RunView } from "../../shared/run/view.js";
import type { RunAccountReadiness } from "../../shared/run/accounts.js";
import { errInfo } from "../../lib/errInfo.js";
import { hintForErrorCode } from "../lib/error-hints.js";

const HELP = `
  heituz workflow <subcommand> [options]

  Runs a saved node template (a workflow) in the running app, the way "open as a new session" and "run to here" do in
  the studio. Planning never sends anything to a provider; only "run" does, and only the plan it names.

  Subcommands:
    list [--template <templateId>] [--json]
        Saved workflows with their image lanes, image counts and MPW engines, and editNodes: the nodes "plan --edits" can change
        (node, kind reference|generator|text|styling|mpw|save|textSave, editable fields, current values; a generator also shows its input
        count and the node wired to each img slot). nodes is the node count.
    plan <templateId> [--prompt <text>] [--edits <json>] [--title <text>] [--json]
        Opens the workflow as a new session and returns the plan. The targets are the final image nodes (those whose result no
        other image node takes, e.g. the images a video node reads; at most ${MAX_WORKFLOW_TARGETS}); their shared steps run once.
        --prompt is the text of the one prompt node feeding the targets, or of the target node itself when there is one target and
        no prompt node feeds it (older templates); several prompt nodes, or several targets with none: WORKFLOW_PROMPT_UNCLEAR.
        --edits is a JSON array of at most 16 {"node": <template node id> | "kind:reference" | "kind:generator" | "kind:text" | "kind:video" | "kind:styling",
        "set": {...}}:
          reference  set.images  1-6 absolute paths of png/jpeg/webp photos, put on the image-load node the way the studio does
          styling    set.slots   slot name -> 1-6 absolute photo paths, null or [] empties the slot; the files go into the library,
                                 the node's prompt is composed again (never set by hand). Slots: person (needed), outer, top, bottom,
                                 dress, shoes, bag, backdrop; at least one of outer/top/bottom/dress; a dress takes no top or bottom;
                                 10 photos at most, none twice. Refused before any photo is imported when the plan would refuse it.
                     set.styling option key -> value, e.g. {"outer.fit":"over"}; editNodes current.options lists every key and value
                                 ("" = unspecified). Image count and size are edited on the generator (kind:generator).
                     example: --edits '[{"node":"kind:styling","set":{"slots":{"person":["/abs/model.png"],"top":["/abs/top.png"]},"styling":{"top.fit":"over"}}},{"node":"kind:generator","set":{"n":2}}]'
          generator  set.size    e.g. grok:3:4:1k or 1024x1536      set.n  the image count
                     set.quality  one of the qualities the node's model takes (editNodes current.qualities), saved in its options
          text       set.prompt  the text node's prompt
          video      set.duration, set.resolution, set.aspectRatio, set.imageRole, and set.prompt while no prompt node feeds it
        A wrong field, an unknown, ambiguous or twice-edited node, a missing, unsupported or too large photo, a photo node the run
        does not read, or an image-load node left without a photo is refused (WORKFLOW_EDIT_*, WORKFLOW_REFERENCE_*) before any
        session or library file is made. The answer then lists references[]: each photo's sourceSha256 (your file) and storedSha256
        (the app's copy) and deliveredSteps, the image steps that list the photo. A photo missing from a step that reads its node
        is WORKFLOW_REFERENCE_NOT_IN_PLAN and the session is removed.
        A refused plan (an empty prompt, a photo the plan lacks, ...) removes the session again, and the library files and element made
        for the photos with it; whatever the app would not delete is named in the answer (leftovers.files, leftovers.elementIds). A
        photo over the reference limit that the app shrinks to fit is listed in references[].resized. The plan:
        sessionId, graphVersion, targets, requestId, planHash, the steps and their lanes, and the state of the
        accounts the plan uses (accounts[].ready false: that account needs login and the run would be refused).
        A text-to-video workflow (video nodes, no image node) has nothing to run first: the answer is videoOnly true, empty
        targets and steps, requestId and planHash null, and videoNodes; make each clip with "video" and no --run. --prompt
        and --edits then match the video nodes; a video node fed by an MPW node is refused (WORKFLOW_TARGET_UNCLEAR).
        A layers or segment node runs in the app only: the plan leaves it out and the answer names it (splitNodes, splits[]); a node
        that reads one is refused (DERIVED_NODE_NOT_RUN) because a template holds no result for it to read. A pick node (image.pick)
        is the same: the answer names it (pickNodes, picks[]) and a node that reads one is refused.
    run --session <id> --graph-version <n> --target <nodeId>[,<nodeId>...] --request-id <id> --plan-hash <hash> [--spend-cap <n>] [--json]
        Starts exactly the plan "plan" returned; --target is its targets, comma-separated, in the same order. A changed plan
        is refused (PLAN_CHANGED), a signed-out account too (ACCOUNT_OFFLINE); the same arguments again answer with the run
        already started, never a second one.
        A plan with credit steps (plan: spendCapRequired) needs --spend-cap, the most the run may use (images and credits
        count 1 each, as plan's spend does): without it CREDIT_SPEND_CAP_REQUIRED, below spend SPEND_CAP_BELOW_PLAN, and
        nothing is sent. The app holds every step to the cap.
    status <requestId|runId> [--wait <seconds>] [--json]
        The run as the ledger records it, with the stored images: the path on the server's disk when the server reports it
        (files[].path, else null) and the URL it serves them at. When that path can be read from here, a file also carries
        prompt, revisedPrompt (what the provider says it drew from; differing from prompt = it rewrote it) and refsCount from its
        sidecar. mpwPrompt is the MPW step's final text (present only when the workflow has an MPW step).
        --wait polls until the run ends or the seconds pass.${WORKFLOW_VIDEO_HELP}

  Options:
        --server <url>    Override server URL
        --json            JSON output

  Exit codes: 0 ok (or still running), 1 the run failed or was canceled, 5 refused (plan changed, account offline,
  not found, a bad edit), ${EXIT_OUTCOME_UNKNOWN} the outcome is unknown (it may have been billed; asking again does not bill again).
`;

const FLAGS = {
  json: { type: "boolean" },
  server: { type: "string" },
  help: { short: "h", type: "boolean" },
  prompt: { type: "string" },
  edits: { type: "string" },
  template: { type: "string" },
  title: { type: "string" },
  session: { type: "string" },
  "graph-version": { type: "string" },
  target: { type: "string" },
  "request-id": { type: "string" },
  "plan-hash": { type: "string" },
  "spend-cap": { type: "string" },
  wait: { type: "string" },
};

const POLL_MS = 2_000;
const MAX_WAIT_S = 3_600;

interface PlanStep extends PlanStepLike { stepId: string; disposition: string; lane: { provider: string; model: string; billing: string }; estimate: unknown }
interface PlanAnswer { requestId: string; planHash: string; summary: { estimate?: { spend?: number } } | null; steps: PlanStep[]; accounts?: RunAccountReadiness[] }

const spendOf = (plan: PlanAnswer): number | null => typeof plan.summary?.estimate?.spend === "number" ? plan.summary.estimate.spend : null;

async function serverOf(args: ParsedArgs) {
  try { return await resolveServer({ serverFlag: args.server }); }
  catch (e) { return refused(args, e); }
}

/** The sentence that names what this command made in the app and could not remove again (empty when the app is clean). */
function leftoverNote(things: AttachedThings): string {
  if (isNothing(things)) return "";
  const names = [...things.files.map((name) => `library file ${name}`), ...things.elementIds.map((id) => `element ${id}`)];
  return ` Left in the app, remove them there: ${names.join(", ")}.`;
}

function refused(args: ParsedArgs, e: unknown, left?: AttachedThings): never {
  const err = e as CliRequestError;
  const body = err.body && typeof err.body === "object" ? (err.body as { error?: { details?: unknown } }).error : undefined;
  const extra = { hint: hintForErrorCode(errInfo(e).code),
    ...(body?.details === undefined ? {} : { details: body.details }), ...(left ? leftoversExtra(left) : {}) };
  return fail({ json: Boolean(args.json), code: String(err.code ?? "REQUEST_FAILED"), message: err.message + (left ? leftoverNote(left) : ""),
    extra: Object.keys(extra).length > 0 ? extra : undefined, exitCode: exitCodeForError(e) });
}

const text = (value: unknown): string | undefined => typeof value === "string" && value !== "" ? value : undefined;

/** The nodes a plan can edit, named by the template's own ids. A template that cannot be exported or paired says why instead of failing the listing. */
async function editNodesOf(base: string, templateId: string, instantiated: TemplateGraph) {
  try {
    const { graph: exported } = await request<{ graph: TemplateGraph }>(base, `/api/node-templates/${encodeURIComponent(templateId)}/export`);
    const aligned = alignTemplateNodeIds(exported, instantiated);
    return aligned.ok ? { editNodes: editableNodes(instantiated, aligned.byTemplateId) } : { editNodes: null, editNodesError: aligned.code };
  } catch (e) {
    return { editNodes: null, editNodesError: String((e as CliRequestError).code ?? "EXPORT_FAILED") };
  }
}

async function listSub(argv: string[]) {
  const args = parseArgs(argv, { flags: FLAGS });
  if (args.help) { out(HELP); return; }
  const server = await serverOf(args);
  const { templates } = await request<{ templates: Array<{ id: string; name: string; description: string; source: string }> }>(server.base, "/api/node-templates")
    .catch((e: unknown) => refused(args, e));
  const only = text(args.template);
  if (only !== undefined && !templates.some((template) => template.id === only)) {
    fail({ json: Boolean(args.json), code: "TEMPLATE_NOT_FOUND", message: `no such workflow: ${only}`, exitCode: 5 });
  }
  // Instantiating only builds a graph in memory: nothing is saved and nothing is sent.
  const workflows = await Promise.all(templates.filter((template) => only === undefined || template.id === only).map(async (template) => {
    const { graph } = await request<{ graph: TemplateGraph }>(server.base, `/api/node-templates/${encodeURIComponent(template.id)}/instantiate`, { method: "POST", body: {} })
      .catch((e: unknown) => refused(args, e));
    const { targets, ...shape } = describeTemplateGraph(graph);
    const videoOnly = targets.length === 0 && isVideoOnlyWorkflow(graph);
    return { id: template.id, name: template.name, description: template.description, source: template.source, runnable: targets.length > 0 || videoOnly, targets, videoOnly, ...shape,
      ...await editNodesOf(server.base, template.id, graph) };
  }));
  if (args.json) { json({ ok: true, workflows }); return; }
  for (const flow of workflows) {
    const lanes = flow.images.map((image) => `${image.provider ?? "?"}/${image.model ?? "?"}${image.count ? ` ×${image.count}` : ""}`).join(", ");
    const mpw = flow.mpw.map((entry) => `MPW ${entry.engine ?? "?"}`).join(", ");
    out(`${color.bold(flow.id)}  ${flow.name}  ${color.dim([lanes, mpw].filter(Boolean).join(" · "))}`);
    for (const node of flow.editNodes ?? []) {
      if (node.editable.length > 0) out(`  ${node.node}  ${node.kind}  ${color.dim(`edit: ${node.editable.join(", ")}`)}`);
    }
  }
}

async function planSub(argv: string[]) {
  const args = parseArgs(argv, { flags: FLAGS });
  if (args.help) { out(HELP); return; }
  const templateId = args.positional[0];
  if (!templateId) die(2, "usage: workflow plan <templateId> [--prompt <text>] [--edits <json>]");
  const asJson = Boolean(args.json);
  function refuse(refusal: EditRefusal): never {
    const left = refusal.extra?.leftovers as AttachedThings | undefined;
    return fail({ json: asJson, code: refusal.code, message: refusal.message + (left ? leftoverNote(left) : ""), extra: refusal.extra, exitCode: 5 });
  }
  // The edits and the photo files come first: a bad one costs the app nothing (no session, no library file, no element).
  const parsedEdits = parseEditsFlag(text(args.edits));
  if (parsedEdits.ok === false) refuse(parsedEdits);
  const edits = parsedEdits.edits;
  const photos = await loadEditPhotos(edits, runtimeConfig.limits.maxRefB64Bytes);
  if (photos.ok === false) refuse(photos);
  const server = await serverOf(args);
  const { templates } = await request<{ templates: Array<{ id: string; name: string }> }>(server.base, "/api/node-templates").catch((e: unknown) => refused(args, e));
  const template = templates.find((entry) => entry.id === templateId);
  if (!template) fail({ json: asJson, code: "TEMPLATE_NOT_FOUND", message: `no such workflow: ${templateId}`, exitCode: 5 });
  const { graph: source } = await request<{ graph: TemplateGraph }>(server.base, `/api/node-templates/${encodeURIComponent(templateId)}/instantiate`, { method: "POST", body: {} })
    .catch((e: unknown) => refused(args, e));
  let graph = sessionGraphOfTemplate(source);
  const targets = workflowTargets(graph);
  // A text-to-video workflow has no engine step: the plan only opens the session its video nodes are made from.
  const videoOnly = targets.length === 0 && isVideoOnlyWorkflow(graph);
  if (targets.length === 0 && !videoOnly) {
    fail({ json: asJson, code: "WORKFLOW_TARGET_UNCLEAR", message: `the workflow has no final image node or video node, or more than ${MAX_WORKFLOW_TARGETS} final image nodes`, exitCode: 5 });
  }
  if (videoOnly && videoNodesOf(graph).some((node) => node.promptFrom === "mpw")) {
    fail({ json: asJson, code: "WORKFLOW_TARGET_UNCLEAR", exitCode: 5,
      message: "a video node takes its prompt from an MPW node, which only a run with an image node makes: link a text node to the video node instead" });
  }
  // A template carries no results. A split node (layers, segment) or a pick node runs in the app only, so a node that reads one has nothing to read: refused before a session is made.
  // Only a template with a split or pick node is converted and checked, so every other template is planned exactly as before.
  const splits = splitListing(graph);
  const picks = pickListing(graph);
  const unrun = splits.splitNodes + picks.pickNodes > 0 ? unrunSplitReaders(canvasGraphToWorkflow(graph), graph, { saves: false }) : [];
  if (unrun.length > 0) {
    const refusal = splitNotRunRefusal(unrun);
    fail({ json: asJson, code: refusal.code, message: refusal.message, extra: refusal.extra, exitCode: 5 });
  }
  const splitFacts = { ...(splits.splitNodes > 0 ? splits : {}), ...(picks.pickNodes > 0 ? picks : {}) };
  // The nodes the prompt and the edits are matched against: the final image nodes, or the video nodes of a text-to-video workflow.
  const planned = videoOnly ? videoNodesOf(graph).map((node) => node.node) : targets;
  const prompt = text(args.prompt);
  let promptNodeId: string | null = null;
  if (prompt !== undefined) {
    const replaced = withTargetPrompt(graph, planned, prompt);
    if (!replaced.ok) fail({ json: asJson, code: replaced.code, message: replaced.message, extra: { candidates: replaced.candidates }, exitCode: 5 });
    else { graph = replaced.graph; promptNodeId = replaced.nodeId; }
  }
  let resolved: ResolvedEdit[] = [];
  let attached: AttachedReferenceRecord[] = [];
  let slotFiles: string[] = [];
  if (edits.length > 0) {
    const { graph: exported } = await request<{ graph: TemplateGraph }>(server.base, `/api/node-templates/${encodeURIComponent(templateId)}/export`)
      .catch((e: unknown) => refused(args, e));
    const edited = planGraphEdits({ source, exported, graph, targets: planned, edits, promptNodeId });
    if (edited.ok === false) refuse(edited);
    graph = edited.graph;
    resolved = edited.resolved;
    if (videoOnly && resolved.some((edit) => edit.set.images !== undefined || edit.set.slots !== undefined)) {
      refuse({ code: "WORKFLOW_REFERENCE_NOT_CONNECTED", message: "a text-to-video workflow takes no photos: a video node reads generated images only" });
    }
  } else {
    // An image-load node with no photo is refused by the server when it was marked missing and skipped silently when it was not: say so here.
    const empty = emptyReferenceNodes(graph, planned, new Set());
    if (empty.length > 0) refuse({ code: "WORKFLOW_REFERENCE_EMPTY", extra: { nodes: empty },
      message: `the image-load node ${empty.join(", ")} has no photo: pass --edits '[{"node":"kind:reference","set":{"images":["/abs/photo.png"]}}]'` });
  }
  if (resolved.some((edit) => edit.set.images !== undefined || edit.set.slots !== undefined)) {
    const done = await attachEditPhotos(server.base, graph, resolved, photos.photos);
    if (done.ok === false) refuse(done);
    graph = done.graph;
    attached = done.attached;
    slotFiles = done.slotFiles;
  }
  // The library files and elements made for the photos exist only for this plan: whenever it is not going to be kept they are removed too.
  const discardPhotos = (): Promise<AttachedThings> => discardAttached(server.base, { ...thingsOf(attached), files: [...thingsOf(attached).files, ...slotFiles] });
  const { session } = await request<{ session: { id: string } }>(server.base, "/api/sessions", { method: "POST", body: { title: text(args.title) ?? template!.name } })
    .catch(async (e: unknown): Promise<never> => refused(args, e, await discardPhotos()));
  // The session exists only to be planned: when the plan is refused (an empty prompt, ...) it is removed, so no empty session stays in the app.
  const discardSession = () => request(server.base, `/api/sessions/${encodeURIComponent(session.id)}`, { method: "DELETE" }).catch(() => undefined);
  const discardOnRefusal = async (e: unknown): Promise<never> => {
    await discardSession();
    return refused(args, e, await discardPhotos());
  };
  const saved = await request<{ graphVersion: number }>(server.base, `/api/sessions/${encodeURIComponent(session.id)}/graph`, {
    method: "PUT", body: graph, headers: { "If-Match": "\"0\"" },
  }).catch(discardOnRefusal);
  if (videoOnly) {
    // Nothing to run first and nothing to price: each video node is made with `workflow video` (no --run) on the Grok account.
    const answer = {
      ok: true, templateId, sessionId: session.id, graphVersion: saved.graphVersion, targets: [] as string[], videoOnly: true, requestId: null, planHash: null,
      accountsReady: true, accounts: [] as RunAccountReadiness[], summary: null, creditSteps: 0, spendCapRequired: false, spend: 0,
      videoNodes: videoNodesOf(graph), steps: [] as unknown[], requestOptions: {} as Record<string, Record<string, unknown>>, ...splitFacts,
      ...(edits.length > 0 ? { edits: resolved.map(({ selector, node, kind, set }) => ({ selector, node, kind, set })) } : {}),
    };
    if (asJson) { json(answer); return; }
    out(`${color.bold(answer.sessionId)}  text to video, no run needed`);
    for (const video of answer.videoNodes) out(`  heituz workflow video --session ${answer.sessionId} --node ${video.node}`);
    return;
  }
  const requestId = `wf_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
  const submission = { sessionId: session.id, graphVersion: saved.graphVersion, targets, mode: "upstream", requestId };
  const plan = await request<PlanAnswer>(server.base, "/api/runs", { method: "POST", body: { ...submission, dryRun: true } })
    .catch(discardOnRefusal);
  let references: ReferenceDelivery[] | undefined;
  if (attached.length > 0) {
    // The photos are asked for in the plan the server made, not assumed from the graph that was saved: nothing is submitted without them.
    const delivery = checkReferenceDelivery(graph, plan.steps, attached);
    if (delivery.ok === false) {
      await discardSession();
      const left = await discardPhotos();
      refuse({ code: delivery.code, message: delivery.message, extra: { references: delivery.references, planHash: plan.planHash, ...leftoversExtra(left) } });
    } else {
      references = delivery.references;
      attached = await commitAttached(server.base, attached);
    }
  }
  const accounts = plan.accounts ?? [];
  const answer = {
    ok: true, templateId, sessionId: session.id, graphVersion: saved.graphVersion, targets, requestId: plan.requestId, planHash: plan.planHash,
    accountsReady: accounts.every((account) => account.ready), accounts, summary: plan.summary,
    creditSteps: creditStepCount(plan.steps), spendCapRequired: creditStepCount(plan.steps) > 0, spend: spendOf(plan),
    videoNodes: videoNodesOf(graph), ...splitFacts,
    requestOptions: requestOptionsByNode(graph.nodes.filter((node) => workflowNodeKind(node) === "image")),
    steps: plan.steps.map((step) => ({ nodeId: step.nodeId, nodeType: step.nodeType, disposition: step.disposition, lane: step.lane, estimate: step.estimate })),
    ...(edits.length > 0 ? { edits: resolved.map(({ selector, node, kind, set }) => ({ selector, node, kind, set })) } : {}),
    ...(references ? { references } : {}),
  };
  if (asJson) { json(answer); return; }
  out(`${color.bold(answer.requestId)}  session ${answer.sessionId}  plan ${answer.planHash.slice(0, 12)}  ${answer.steps.length} steps`);
  for (const step of answer.steps) out(`  ${step.nodeType}  ${step.lane.provider}/${step.lane.model}  ${step.disposition}`);
  for (const reference of references ?? []) {
    out(`  ${color.green("✓")} ${reference.node}  ${reference.images.length} photo(s) in ${reference.deliveredSteps}/${reference.feedsSteps} image steps${reference.resized ? `, ${reference.resized.length} resized to fit the reference limit` : ""}`);
  }
  for (const account of accounts) out(`  ${account.ready ? color.green("✓") : color.red("✗")} ${account.account}${account.ready ? "" : " — login required"}`);
}

/**
 * The cap to submit with. A request already in the ledger is answered from its run whatever is passed now, so only a new one is
 * priced: the same plan again as a dry run (it sends nothing, and the real submission still checks the confirmed hash).
 */
async function runSpendCap(args: ParsedArgs, base: string, body: Record<string, unknown>): Promise<number | null> {
  const known = await request<{ runs?: unknown[] }>(base, `/api/runs?requestId=${encodeURIComponent(String(body.requestId))}&limit=1`).catch((e: unknown) => refused(args, e));
  if ((known.runs ?? []).length > 0) return null;
  const { expectedPlanHash: _confirmed, ...unconfirmed } = body;
  const plan = await request<PlanAnswer>(base, "/api/runs", { method: "POST", body: { ...unconfirmed, dryRun: true } }).catch((e: unknown) => refused(args, e));
  const spend = checkRunSpendCap(plan.steps, spendOf(plan), text(args["spend-cap"]));
  if (spend.ok === false) return fail({ json: Boolean(args.json), code: spend.code, message: spend.message, extra: spend.extra, exitCode: 5 });
  return spend.spendCap;
}

async function runSub(argv: string[]) {
  const args = parseArgs(argv, { flags: FLAGS });
  if (args.help) { out(HELP); return; }
  const sessionId = text(args.session), requestId = text(args["request-id"]), planHash = text(args["plan-hash"]);
  const targets = (text(args.target) ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  const graphVersion = Number(args["graph-version"]);
  if (!sessionId || targets.length === 0 || !requestId || !planHash || !Number.isInteger(graphVersion) || graphVersion < 0) {
    die(2, "usage: workflow run --session <id> --graph-version <n> --target <nodeId>[,<nodeId>...] --request-id <id> --plan-hash <hash>");
  }
  const server = await serverOf(args);
  const body = { sessionId, graphVersion, targets, mode: "upstream", requestId, expectedPlanHash: planHash };
  const spendCap = await runSpendCap(args, server.base, body);
  const started = await request<{ requestId: string; runId?: string; state?: string; deduplicated?: boolean; reused?: boolean }>(server.base, "/api/runs", {
    method: "POST", body: { ...body, ...(spendCap === null ? {} : { spendCap }) },
  }).catch((e: unknown) => refused(args, e));
  const answer = { ok: true, requestId: started.requestId, runId: started.runId ?? null, state: started.state ?? null,
    deduplicated: started.deduplicated === true, reused: started.reused === true };
  if (args.json) { json(answer); return; }
  out(color.green("✓ ") + `started ${answer.requestId}${answer.deduplicated ? " (already started)" : ""} — heituz workflow status ${answer.requestId}`);
}

/** What the run's sidecar says about a stored image; nothing (no keys) when the file's folder cannot be read from here. */
async function sidecarOf(file: StoredFile): Promise<{ prompt: string | null; revisedPrompt: string | null; refsCount: number | null } | null> {
  if (file.path === null) return null;
  try {
    const meta = JSON.parse(await readFile(`${file.path}.json`, "utf8")) as Record<string, unknown>;
    const word = (value: unknown) => typeof value === "string" && value !== "" ? value : null;
    return { prompt: word(meta.prompt), revisedPrompt: word(meta.revisedPrompt), refsCount: typeof meta.refsCount === "number" && Number.isFinite(meta.refsCount) ? meta.refsCount : null };
  } catch { return null; }
}

/** The final text of the MPW step (the last attempt that succeeded); undefined when the run has no MPW step. */
function mpwPromptOf(view: RunView): string | null | undefined {
  const steps = view.steps.filter((step) => step.nodeType === "mpw.enhance");
  if (steps.length === 0) return undefined;
  const texts = steps.flatMap((step) => [...step.attempts.filter((attempt) => attempt.state === "succeeded").map((attempt) => attempt.resultText), step.resultText]);
  return texts.filter((entry): entry is string => typeof entry === "string" && entry !== "").at(0) ?? null;
}

async function statusSub(argv: string[]) {
  const args = parseArgs(argv, { flags: FLAGS });
  if (args.help) { out(HELP); return; }
  const id = args.positional[0];
  if (!id) die(2, "usage: workflow status <requestId|runId> [--wait <seconds>]");
  const wait = Math.min(Math.max(Number(args.wait ?? 0) || 0, 0), MAX_WAIT_S);
  const server = await serverOf(args);
  const deadline = Date.now() + wait * 1000;
  let view: RunView;
  for (;;) {
    view = await request<RunView>(server.base, `/api/runs/${encodeURIComponent(id)}`).catch((e: unknown) => refused(args, e));
    // Waiting for a run is waiting on time itself: the ledger has no push channel for the CLI.
    if (outcomeOfRun(view).kind !== "in-progress" || Date.now() + POLL_MS > deadline) break;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  const outcome = outcomeOfRun(view);
  const exitCode = outcome.kind === "in-doubt" ? EXIT_OUTCOME_UNKNOWN : outcome.kind === "failed" || outcome.kind === "canceled" ? 1 : 0;
  const steps = view.steps.map((step) => ({ nodeId: step.nodeId, nodeType: step.nodeType, state: step.state, reasonCode: step.reasonCode, reason: step.reason }));
  const stored = storedFilesOf(view);
  const files = await Promise.all(stored.map(async (file) => ({ ...file, ...await sidecarOf(file) })));
  const mpwPrompt = mpwPromptOf(view);
  if (args.json) {
    json({ ok: outcome.kind === "succeeded" || outcome.kind === "in-progress", outcome: outcome.kind, requestId: view.requestId, runId: view.runId, state: view.state, steps,
      ...(mpwPrompt === undefined ? {} : { mpwPrompt }), files });
    return exitFlushed(exitCode);
  }
  out(`${color.bold(view.requestId)}  ${view.state}  (run ${view.runId})`);
  for (const step of steps) out(`  ${step.nodeType}  ${step.state}${step.reason ? `  ${color.dim(step.reason)}` : ""}`);
  if (typeof mpwPrompt === "string") out(`  ${color.dim("mpw prompt:")} ${mpwPrompt}`);
  for (const file of files) {
    out(color.green("✓ ") + whereIs(file, server.base));
    if ("revisedPrompt" in file && file.revisedPrompt !== null && file.revisedPrompt !== file.prompt) out(`    ${color.dim("revised:")} ${file.revisedPrompt}`);
  }
  return exitFlushed(exitCode);
}

export default async function workflowCmd(argv: string[]) {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h") { out(HELP); return; }
  const rest = argv.slice(1);
  const args = parseArgs(rest, { flags: sub === "video" ? {
    json: FLAGS.json, server: FLAGS.server, help: FLAGS.help, session: FLAGS.session,
    node: { type: "string" }, run: { type: "string" }, timeout: { type: "string" },
  } : FLAGS });
  if (args.help) { out(HELP); return; }
  if (sub.startsWith("-") || args._unknown.length) fail({ json: Boolean(args.json), code: "UNKNOWN_OPTION",
    message: `unknown option: ${sub.startsWith("-") ? sub : args._unknown[0]}. Run heituz workflow --help for supported options.`, exitCode: 2 });
  if (sub === "list") return listSub(rest);
  if (sub === "plan") return planSub(rest);
  if (sub === "run") return runSub(rest);
  if (sub === "status") return statusSub(rest);
  if (sub === "video") return workflowVideoSub(rest);
  return die(2, `unknown subcommand: ${sub}\n${HELP}`);
}
