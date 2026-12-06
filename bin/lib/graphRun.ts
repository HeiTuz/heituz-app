import { errInfo } from "../../lib/errInfo.js";
import { isDeepStrictEqual } from "node:util";
import { canvasGraphToWorkflow } from "../../shared/workflow/fromCanvas.js";
import type { Workflow } from "../../shared/workflow/schema.js";
import { workflowToCanvasGraph } from "../../shared/workflow/toCanvas.js";
import { exitCodeForError } from "./output.js";
import { checkedWorkflow, GraphCliError, graphErrorExtra, planGraphSession, saveGraphWorkflow, savedGraphSession } from "./graphCli.js";
import { runGraphImages, runGraphSave, runGraphVideo, type GraphRunPlan, type GraphRunStep } from "./graphRunSteps.js";
import type { SessionGraph } from "./workflowGraph.js";
import { splitNotRunRefusal, unrunSplitReaders } from "./workflowSplitNode.js";
import { isDerivedImageNodeType } from "../../shared/workflow/pickNode.js";
import type { RunView } from "../../shared/run/view.js";

export function checkGraphRun(workflow: Workflow): void {
  const nodes = workflow.nodes.filter((node) => node.type === "video.fal" || node.params.provider === "fal").map((node) => node.id);
  if (nodes.length) throw new GraphCliError("FAL_BETA_LOCKED", "fal nodes are locked during beta; nothing was executed", { nodes });
}

/**
 * Split nodes (layers, segment) and pick nodes run only in the app. A node of this run that reads one showing no result would be refused by the
 * server's plan, or would fail after the paid steps (a save node): it is refused here, before the plan and before anything is
 * saved or sent. Saves count only when files are to be written (`outDir`).
 */
function checkSplitInputs(workflow: Workflow, graph: SessionGraph, outDir: string | undefined): void {
  const unrun = unrunSplitReaders(workflow, graph, { saves: outDir !== undefined });
  if (unrun.length === 0) return;
  const refusal = splitNotRunRefusal(unrun);
  throw new GraphCliError(refusal.code, refusal.message, refusal.extra, 5);
}

export async function prepareGraphRun(base: string, document: unknown | undefined, sessionId?: string, outDir?: string) {
  let workflow: Workflow, graph: SessionGraph, graphVersion: number, id: string;
  if (sessionId) {
    const saved = await savedGraphSession(base, sessionId);
    workflow = checkedWorkflow(canvasGraphToWorkflow(saved.graph));
    graph = saved.graph; id = sessionId; graphVersion = saved.graphVersion;
    // A supplied document must match the session that will actually run.
    if (document !== undefined && !isDeepStrictEqual(workflowToCanvasGraph(checkedWorkflow(document)),
      workflowToCanvasGraph(workflow))) {
      throw new GraphCliError("INVALID_ARGUMENT", "input graph differs from --session; save it before running");
    }
    checkGraphRun(workflow);
    checkSplitInputs(workflow, graph, outDir);
  } else {
    workflow = checkedWorkflow(document);
    checkGraphRun(workflow);
    graph = workflowToCanvasGraph(workflow);
    // An authored workflow carries no results, so a split node it reads shows nothing: refused before a session is made for it.
    checkSplitInputs(workflow, graph, outDir);
    const saved = await saveGraphWorkflow(base, workflow);
    id = saved.sessionId; graphVersion = saved.graphVersion;
  }
  const hasImages = workflow.nodes.some((node) => node.type === "image.generate");
  const plan = hasImages ? await planGraphSession(base, id) : null;
  return { workflow, graph, sessionId: id, graphVersion, plan };
}

/** A split node or a pick node is no step: the app makes it. It is listed so a reader of the answer sees it was left out on purpose. */
function appOnlySteps(workflow: Workflow): GraphRunStep[] {
  return workflow.nodes.filter((node) => isDerivedImageNodeType(node.type))
    .map((node): GraphRunStep => ({ kind: "app-only", node: node.id, type: node.type, reason: "APP_ONLY_NODE", state: "skipped", files: [] }));
}

function plannedSteps(workflow: Workflow, plan: GraphRunPlan | null): Record<string, unknown>[] {
  return [
    ...(plan?.steps ?? []).map((step) => ({ kind: "image", node: step.nodeId, ...step })),
    ...appOnlySteps(workflow).map((step) => ({ ...step })),
    ...workflow.nodes.filter((node) => node.type === "video.generate").map((node) => ({ kind: "video", node: node.id })),
    ...workflow.nodes.filter((node) => node.type === "image.save" || node.type === "text.save")
      .map((node) => ({ kind: "save", node: node.id, sources: workflow.edges.filter((edge) => edge.to.node === node.id).map((edge) => edge.from.node) })),
  ];
}

function resultFiles(steps: readonly GraphRunStep[]) {
  return [...new Map(steps.flatMap((step) => step.files).map((file) => [file.filename, file])).values()];
}

function failure(error: unknown, steps: GraphRunStep[], sessionId: string, graphVersion: number) {
  const info = errInfo(error);
  const active = [...steps].reverse().find((step) => step.state !== "succeeded" && step.state !== "skipped");
  const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
  const unknown = active && (active.state === "submitting" || (active.kind === "image" && active.state === "running"))
    && !(typeof status === "number" && status >= 400 && status < 500);
  const exitCode = error instanceof GraphCliError ? error.exitCode : unknown ? 9 : exitCodeForError(error);
  if (active && ["running", "submitting", "planned"].includes(active.state)) active.state = exitCode === 9 ? "unknown" : "failed";
  const failedStep = steps.find((step) => ["failed", "unknown", "blocked_unknown", "canceled"].includes(step.state)) ?? active ?? null;
  return { exitCode, result: { ok: false, code: info.code ?? "REQUEST_FAILED", message: info.message,
    ...graphErrorExtra(error), sessionId, graphVersion, failedStep, steps, files: resultFiles(steps) } };
}

export async function executeGraphRun(base: string, document: unknown | undefined,
  options: { readonly sessionId?: string; readonly outDir?: string; readonly confirm?: boolean }) {
  const prepared = await prepareGraphRun(base, document, options.sessionId, options.outDir);
  const { workflow, graph, sessionId, graphVersion, plan } = prepared;
  if (!options.confirm) return { exitCode: 0, result: { ok: true, dryRun: true, sessionId, graphVersion,
    plan, steps: plannedSteps(workflow, plan), files: [] } };
  const steps: GraphRunStep[] = appOnlySteps(workflow);
  try {
    let view: RunView | null = null;
    if (plan) view = await runGraphImages(base, plan, steps);
    for (const node of workflow.nodes.filter((node) => node.type === "video.generate")) {
      await runGraphVideo(base, graph, node.id, sessionId, view, steps);
    }
    for (const node of workflow.nodes.filter((node) => node.type === "image.save" || node.type === "text.save")) {
      await runGraphSave(base, workflow, graph, node, view, options.outDir, steps);
    }
    return { exitCode: 0, result: { ok: true, sessionId, graphVersion, steps, files: resultFiles(steps) } };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return failure(error, steps, sessionId, graphVersion);
  }
}
