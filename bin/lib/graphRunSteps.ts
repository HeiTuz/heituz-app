import type { RunView } from "../../shared/run/view.js";
import type { Workflow, WorkflowNode } from "../../shared/workflow/schema.js";
import { basename } from "node:path";
import { referencePathsOf } from "../../shared/workflow/referencePaths.js";
import { VIDEO_CLIENT_TIMEOUT_MS } from "../../lib/videoClientTimeouts.js";
import { request, fetchServer } from "./client.js";
import { GraphCliError, planGraphSession } from "./graphCli.js";
import { createCliRequestId } from "./recover-output.js";
import { placeResultFile, resultTargetIn } from "./resultFiles.js";
import { outcomeOfRun, storedFilesOf, type StoredFile } from "./runOutcome.js";
import { streamSse, sseFields } from "./sse.js";
import type { SessionGraph } from "./workflowGraph.js";
import { checkRunSpendCap } from "./workflowSpend.js";
import { buildWorkflowVideoRequest } from "./workflowVideo.js";
import { pickOutputFile } from "./workflowPickNode.js";
import { splitItemFiles, splitOutputFile, splitTypeOf } from "./workflowSplitNode.js";

// Accumulated in place so a failed submission or download retains every earlier receipt.
export interface GraphRunStep {
  readonly kind: "image" | "video" | "save" | "app-only";
  readonly node: string;
  /** An app-only node: its type, and why it is not run here. */
  readonly type?: string;
  readonly reason?: string;
  requestId?: string;
  runId?: string;
  jobId?: string;
  state: string;
  files: StoredFile[];
}
export type GraphRunPlan = Awaited<ReturnType<typeof planGraphSession>>;

function filesForNode(view: RunView, node: string): StoredFile[] {
  return storedFilesOf({ ...view, steps: view.steps.filter((step) => step.nodeId === node) });
}

export async function runGraphImages(base: string, plan: GraphRunPlan, steps: GraphRunStep[]): Promise<RunView> {
  const entries = plan.steps.map((step): GraphRunStep => ({
    kind: "image", node: step.nodeId, requestId: plan.requestId, state: "planned", files: [],
  }));
  steps.push(...entries);
  const spend = checkRunSpendCap(plan.steps, plan.summary?.estimate?.spend ?? null, undefined);
  if (spend.ok === false) throw new GraphCliError(spend.code, spend.message, spend.extra, 5);
  for (const entry of entries) entry.state = "submitting";
  const { sessionId, graphVersion, targets, requestId, planHash } = plan;
  const started = await request<{ requestId: string; runId?: string }>(base, "/api/runs", {
    method: "POST", body: { sessionId, graphVersion, targets, mode: "upstream", requestId, expectedPlanHash: planHash,
      ...(spend.spendCap === null ? {} : { spendCap: spend.spendCap }) },
  });
  for (const entry of entries) {
    entry.requestId = started.requestId;
    if (started.runId !== undefined) entry.runId = started.runId;
  }
  const deadline = Date.now() + 3_600_000;
  for (;;) {
    const view = await request<RunView>(base, `/api/runs/${encodeURIComponent(started.requestId)}`);
    for (const entry of entries) {
      const step = view.steps.find((item) => item.nodeId === entry.node);
      entry.runId = view.runId;
      entry.state = step?.state ?? view.state;
      entry.files = filesForNode(view, entry.node);
    }
    const outcome = outcomeOfRun(view);
    if (outcome.kind === "succeeded") return view;
    if (outcome.kind !== "in-progress") {
      const code = outcome.kind === "failed" ? outcome.code ?? "REQUEST_FAILED" : "REQUEST_FAILED";
      throw new GraphCliError(code, `image run ended: ${outcome.kind}`, {}, outcome.kind === "in-doubt" ? 9 : 1);
    }
    if (Date.now() + 2_000 > deadline) throw new GraphCliError("REQUEST_FAILED", "image run wait expired; inspect its requestId", {}, 9);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

export async function runGraphVideo(base: string, graph: SessionGraph, node: string, sessionId: string,
  view: RunView | null, steps: GraphRunStep[]): Promise<void> {
  const requestId = createCliRequestId("wf_video");
  const entry: GraphRunStep = { kind: "video", node, requestId, state: "planned", files: [] };
  steps.push(entry);
  const built = buildWorkflowVideoRequest(graph, node, view, { requestId, sessionId });
  if (built.ok === false) { entry.state = "failed"; throw new GraphCliError(built.code, built.message, {}, 5); }
  entry.state = "submitting";
  const signal = AbortSignal.timeout(VIDEO_CLIENT_TIMEOUT_MS);
  for await (const event of streamSse(`${base}/api/video/generate`, {
    body: built.body, signal, headers: { "X-Request-Id": requestId },
  })) {
    const data = sseFields(event.data);
    if (typeof data.jobId === "string") entry.jobId = data.jobId;
    if (event.event === "error") {
      entry.state = "failed";
      throw new GraphCliError(typeof data.code === "string" ? data.code : "VIDEO_FAILED", String(data.error ?? "video failed"), {}, 1);
    }
    if (event.event === "done" && typeof data.filename === "string") {
      entry.files = [{ filename: data.filename, path: null, url: `/generated/${encodeURIComponent(data.filename)}` }];
      entry.state = "succeeded";
    }
  }
  if (entry.state !== "succeeded") throw new GraphCliError("VIDEO_TIMEOUT", "video outcome unknown; inspect its requestId", {}, 9);
}

function textForNode(workflow: Workflow, view: RunView | null, id: string): string {
  const source = workflow.nodes.find((node) => node.id === id);
  if (source?.type === "text.input") return String(source.params.prompt ?? "");
  const step = view?.steps.find((item) => item.nodeId === id);
  const text = step?.resultText ?? step?.attempts.filter((attempt) => attempt.state === "succeeded")
    .map((attempt) => attempt.resultText).find((value) => typeof value === "string");
  if (typeof text !== "string") throw new GraphCliError("WORKFLOW_VIDEO_PROMPT_MISSING", `text node ${id} has no finished text`, {}, 5);
  return text;
}

async function copyFile(base: string, file: StoredFile, outDir: string): Promise<StoredFile> {
  const target = resultTargetIn(outDir, file.filename);
  const response = await fetchServer(base, file.url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new GraphCliError("NETWORK_FAILED", `result download failed: HTTP ${response.status}`, {}, 6);
  const bytes = Buffer.from(await response.arrayBuffer());
  await placeResultFile(target, bytes, file.filename);
  return { ...file, path: target };
}

function imageSaveFiles(workflow: Workflow, graph: SessionGraph, view: RunView | null, node: string): StoredFile[] {
  return workflow.edges.filter((edge) => edge.to.node === node).sort((a, b) => a.index - b.index).flatMap((edge) => {
    const source = workflow.nodes.find((item) => item.id === edge.from.node);
    if (source?.type === "element.reference" && edge.from.port === "refs" && source.params.missing !== true) {
      const paths = referencePathsOf(source.params.referencePaths);
      if (paths) return paths.map((path) => ({ filename: basename(path), path: null,
        url: `/generated/${path.split("/").map(encodeURIComponent).join("/")}` }));
    }
    if (source && splitTypeOf(source.type) !== null && ["image", "images"].includes(edge.from.port)) {
      // A split node is no step of the run: what it shows is in the saved session (its picked file, or every file of its result).
      const data = graph.nodes.find((item) => item.id === source.id)?.data ?? {};
      const files = edge.from.port === "images" ? splitItemFiles(data) : [splitOutputFile(data)].filter((file) => file !== null);
      if (files.length) return files;
    }
    if (source?.type === "image.pick" && edge.from.port === "image") {
      // A pick node is no step of the run either: its file is in the saved session, and only the one the shared judgement gives counts.
      const picked = pickOutputFile(workflow, graph, source.id);
      if (picked.ok) return [picked.file];
    }
    if (source?.type === "image.generate" && view && ["image", "images"].includes(edge.from.port)) {
      const files = filesForNode(view, source.id);
      if (edge.from.port === "images" && files.length) return files;
      const primary = view.steps.find((step) => step.nodeId === source.id)?.attempts
        .find((attempt) => attempt.state === "succeeded" && attempt.result)?.result;
      const file = files.find((item) => item.filename === primary?.filename);
      if (edge.from.port === "image" && file) return [file];
    }
    throw new GraphCliError("INVALID_ARGUMENT", `save node ${node} has unsupported or unavailable image input ${edge.from.node}.${edge.from.port}`);
  });
}

export async function runGraphSave(base: string, workflow: Workflow, graph: SessionGraph, node: WorkflowNode, view: RunView | null,
  outDir: string | undefined, steps: GraphRunStep[]): Promise<void> {
  const entry: GraphRunStep = { kind: "save", node: node.id, state: outDir ? "running" : "skipped", files: [] };
  steps.push(entry);
  if (!outDir) return;
  const inbound = workflow.edges.filter((edge) => edge.to.node === node.id).sort((a, b) => a.index - b.index);
  if (node.type === "text.save") {
    const source = inbound[0]?.from.node;
    if (!source) throw new GraphCliError("INVALID_ARGUMENT", `save node ${node.id} has no text input`);
    const filename = `${node.id}.txt`, target = resultTargetIn(outDir, filename);
    await placeResultFile(target, Buffer.from(textForNode(workflow, view, source)), filename);
    entry.files.push({ filename, path: target, url: "" });
  } else {
    const files = imageSaveFiles(workflow, graph, view, node.id);
    if (!files.length) throw new GraphCliError("INVALID_ARGUMENT", `save node ${node.id} has no image input`);
    const unique = [...new Map(files.map((file) => [file.url, file])).values()];
    for (const file of unique) entry.files.push(await copyFile(base, file, outDir));
  }
  entry.state = "succeeded";
}
