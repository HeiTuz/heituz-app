import { characterSheetNodeData } from "./nodeStudioCatalog";
import { stylingNodeData } from "./stylingModel";
import { promptCommandData } from "./authModelNodes";
import { falNodeData } from './falModelNodes';
import { subscriptionNodeData } from './subscriptionNodeData';
import { workflowRenderer, promptNodeKind } from "./workflowPrompt";
import { templateNodeInput } from '../../../lib/templateNodeInput';
import { SOURCE_TARGET_HANDLE, imgHandleOf } from "../../../shared/workflow/edgePorts";
import { ORIGINAL_SLOT, migrateImageInputEdges } from "../../../shared/workflow/imageInputSlots";
import type { AssetItem, GraphEdge, GraphNode, ImageNodeData } from "../store/storeTypes";
import { useAppStore } from "../store/useAppStore";
import { newClientNodeId } from "./graph";
import { deriveParentServerNodeIds, graphHasCycle } from "./nodeGraph";
import type { BranchGraphOutput } from "./nodeBranching";
import type { NodeTemplateGraphDto } from "./api-node-templates";
import type { PortDescriptor } from "./nodeCompatibility";

export type GraphCommitReason = "template" | "palette" | "branch" | "element-drop" | "paste";
export const NODE_ELEMENT_MIME = "application/imggen2-node-element";
/** The drag payload of a library entry: the command type as plain text. */
export const NODE_COMMAND_MIME = "application/x-imggen2-node-command";

export type ElementDropPayload = {
  version: 1;
  assetKind: "element";
  elementId: string;
};

function emptyImageData(id: string): ImageNodeData {
  return {
    clientId: id,
    serverNodeId: null,
    parentServerNodeId: null,
    prompt: "",
    imageUrl: null,
    status: "empty",
    pendingRequestId: null,
    pendingPhase: null,
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function normalizeTemplateNode(node: NodeTemplateGraphDto["nodes"][number]): GraphNode {
  const data = templateNodeInput(record(node.data));
  const element = data.nodeType === "element-reference";
  const renderer = element ? "elementReferenceNode" : workflowRenderer(node.type, data);
  return {
    ...node,
    id: node.id,
    type: renderer,
    position: node.position ?? { x: 0, y: 0 },
    data: {
      ...emptyImageData(node.id),
      ...data,
      ...(renderer === "textNode" || renderer === "mpwNode" ? { nodeType: renderer === "textNode" ? "text-input" : "mpw" } : renderer === "textSaveNode" ? { nodeType: "text-save" } : renderer === "videoNode" ? { nodeType: "video-generate" } : renderer === "falVideoNode" ? { nodeType: "fal-video" } : {}),
      clientId: node.id,
      status: "empty",
      referenceImages: Array.isArray(data.referenceImages) ? data.referenceImages.filter((ref):ref is string=>typeof ref==='string') : [],
      pendingRequestId: null,
      pendingPhase: null,
    },
  } as GraphNode;
}

function normalizeTemplateEdge(edge: NodeTemplateGraphDto["edges"][number], nodes: GraphNode[]): GraphEdge {
  const promptSource = promptNodeKind(nodes.find(node => node.id === edge.source) ?? {});
  return {
    ...edge,
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle === "output" ? promptSource ? "prompt-out" : "source-right" : edge.sourceHandle,
    targetHandle: edge.targetHandle === "input" ? promptSource ? "prompt-in" : "target-left" : edge.targetHandle,
  } as GraphEdge;
}

export function normalizeTemplateGraph(graph: NodeTemplateGraphDto): {
  nodes: GraphNode[];
  edges: GraphEdge[];
} {
  const nodes = graph.nodes.map(normalizeTemplateNode);
  // A template saved before the slots carries `source-in` / `refs-in` / positional handles: it opens with its images on
  // numbered slots, the same graph in its plan (migrateImageInputEdges keeps every edge's logical port).
  return { nodes, edges: migrateImageInputEdges(nodes, graph.edges.map(edge => normalizeTemplateEdge(edge, nodes))) };
}

function validSnapshot(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): boolean {
  const nodeIds = new Set(nodes.map((node) => node.id));
  if (nodeIds.size !== nodes.length) return false;
  if (new Set(edges.map((edge) => edge.id)).size !== edges.length) return false;
  if (edges.some((edge) => !nodeIds.has(edge.source) || !nodeIds.has(edge.target))) return false;
  if (graphHasCycle(nodes, edges)) return false;
  return nodes.every((node) =>
    node.type !== "elementReferenceNode" || record(node.data).nodeType === "element-reference",
  );
}

export function commitGraphSnapshot(input: {
  nodes: GraphNode[];
  edges: GraphEdge[];
  reason: GraphCommitReason;
}): boolean {
  if (!validSnapshot(input.nodes, input.edges)) return false;
  // Record history only for accepted candidates, immediately before the
  // state mutation (030, wp3 — rejected candidates leave history untouched).
  useAppStore.getState().recordGraphHistory(`commit-${input.reason}`);
  // Nothing reaches the canvas or the store on an old handle: the image inputs are on numbered slots, and converting is
  // a no-op for a graph that already is.
  const graphEdges = migrateImageInputEdges(input.nodes, input.edges);
  const graphNodes = deriveParentServerNodeIds(input.nodes, graphEdges);
  useAppStore.setState({ graphNodes, graphEdges });
  useAppStore.getState().scheduleGraphSave();
  return true;
}

export function appendBranchOutput(
  graph: { nodes: GraphNode[]; edges: GraphEdge[] },
  output: BranchGraphOutput,
): { ok: true; graph: { nodes: GraphNode[]; edges: GraphEdge[] } } | { ok: false } {
  if (output.createdNodeIds.length === 0 || output.createdEdgeIds.length === 0) return { ok: false };
  const candidate = {
    nodes: [...graph.nodes, ...output.nodes],
    edges: [...graph.edges, ...output.edges],
  };
  return validSnapshot(candidate.nodes, candidate.edges)
    ? { ok: true, graph: candidate }
    : { ok: false };
}

export function buildPaletteInsertion(input: {
  graph: { nodes: GraphNode[]; edges: GraphEdge[] };
  position: { x: number; y: number };
  sourcePort?: PortDescriptor;
  commandType?: string;
}): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const id = newClientNodeId();
  const promptData = input.commandType === "character-sheet" ? characterSheetNodeData() : input.commandType === "styling" ? stylingNodeData() : promptCommandData(input.commandType);
  const falData = falNodeData(input.commandType);
  const node: GraphNode = {
    id,
    type: input.commandType === "image-save" ? "imageSaveNode" : input.commandType === "text-save" ? "textSaveNode" : input.commandType === "image-segment" ? "segmentNode" : input.commandType === "image-pick" ? "pickNode" : input.commandType === "video-generate" ? "videoNode" : input.commandType === "image-load" ? "elementReferenceNode" : promptData?.nodeType === "text-input" ? "textNode" : promptData?.nodeType === "mpw" ? "mpwNode" : "imageNode",
    position: input.position,
    data: { ...emptyImageData(id), ...promptData, ...(input.commandType === "image-save" ? { nodeType: "image-save" as const } : input.commandType === "text-save" ? { nodeType: "text-save" as const } : input.commandType === "image-segment" ? { nodeType: "image-segment" as const } : input.commandType === "image-pick" ? { nodeType: "image-pick" as const, pickIndex: null } : input.commandType === "video-generate" ? { nodeType: "video-generate" as const } : input.commandType === "image-load" ? { nodeType: "element-reference" as const, elementId: null, missing: true, refCount: 0 } : {}) },
  };
  if (falData) node.data = { ...node.data, ...falData };
  else if (node.type === "imageNode") node.data = { ...node.data, ...subscriptionNodeData(useAppStore.getState()) };
  if (!input.sourcePort) return { nodes: [...input.graph.nodes, node], edges: input.graph.edges };
  // A new image node takes its first image on `img1`: the slots are the node's input places now, whatever port it was
  // dropped from. An MPW node keeps its own `refs-in` reference socket, and the sinks keep theirs.
  const targetHandle = input.commandType === "image-save" || input.commandType === "image-pick" ? "images-in" : input.commandType === "text-save" ? "prompt-in" : input.commandType === "image-segment" ? SOURCE_TARGET_HANDLE : input.sourcePort.type === "prompt" ? "prompt-in" : node.type === "imageNode" || node.type === "videoNode" || node.type === "falVideoNode" ? imgHandleOf(ORIGINAL_SLOT) : "refs-in";
  const edge: GraphEdge = {
    id: `${input.sourcePort.nodeId}:${input.sourcePort.handleId}->${id}:${targetHandle}`,
    source: input.sourcePort.nodeId,
    target: id,
    sourceHandle: input.sourcePort.handleId,
    targetHandle,
  };
  return { nodes: [...input.graph.nodes, node], edges: [...input.graph.edges, edge] };
}

/**
 * How a sidebar/palette click inserts this command: "image-generate" grows the
 * graph the way the toolbar does (a fresh root image node), every other command
 * appends its own node kind via `buildPaletteInsertion`.
 */
export function sidebarCommandInsertion(commandType: string): "root" | "palette" {
  return commandType === "image-generate" ? "root" : "palette";
}

/** Adds one unconnected node of this command at a flow position; false when the snapshot is rejected. */
export function insertCommandNode(
  graph: { nodes: GraphNode[]; edges: GraphEdge[] },
  position: { x: number; y: number },
  commandType: string,
): boolean {
  return commitGraphSnapshot({ ...buildPaletteInsertion({ graph, position, commandType }), reason: "palette" });
}

export function parseElementDropPayload(value: string): ElementDropPayload | null {
  try {
    const payload = JSON.parse(value) as Partial<ElementDropPayload>;
    return payload.version === 1
      && payload.assetKind === "element"
      && typeof payload.elementId === "string"
      && payload.elementId.length > 0
      ? payload as ElementDropPayload
      : null;
  } catch {
    return null;
  }
}

function previewUrl(asset: AssetItem): string | null {
  const refs = asset.metadata?.refs;
  const path = Array.isArray(refs)
    ? refs.find((value): value is string => typeof value === "string" && value.length > 0)
    : null;
  return path ? `/generated/${path.split("/").map(encodeURIComponent).join("/")}` : null;
}

export function buildElementReferenceNode(
  asset: AssetItem,
  position: { x: number; y: number },
): GraphNode | null {
  if (asset.kind !== "element") return null;
  const refs = Array.isArray(asset.metadata?.refs) ? asset.metadata.refs : [];
  const id = newClientNodeId();
  return {
    id,
    type: "elementReferenceNode",
    position,
    data: {
      ...emptyImageData(id),
      nodeType: "element-reference",
      elementId: asset.id,
      elementName: asset.name,
      thumbnailUrl: previewUrl(asset),
      refCount: refs.length,
      notesPreview: asset.notes ?? "",
      revision: asset.updatedAt,
      missing: false,
    },
  } as GraphNode;
}
