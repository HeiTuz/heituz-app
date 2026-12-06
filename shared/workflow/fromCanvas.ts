import { assignInputPorts, BATCH_SOURCE_HANDLE, type CanvasEdgeShape } from "./edgePorts.js";
import { NODE_TYPE_REGISTRY, workflowTypeOfCanvasNode, type WorkflowNodeType } from "./nodeTypes.js";
import { RUNTIME_DATA_FIELDS, VIEW_DATA_FIELDS } from "./runtimeFields.js";
import { PICK_PARAM_KEYS, isPickNodeType } from "./pickNode.js";
import { SPLIT_PARAM_KEYS, isSplitNodeType } from "./splitNodes.js";
import { WORKFLOW_SCHEMA_ID, type Workflow, type WorkflowEdge, type WorkflowNode } from "./schema.js";
import { migrateLegacyKieSeedreamData } from "./legacyKieSeedream.js";

/** A stored canvas session graph, as `getSession` returns it. */
export interface CanvasSessionGraph {
  readonly nodes: ReadonlyArray<{
    readonly id: string;
    readonly x: number;
    readonly y: number;
    readonly type?: string | undefined;
    readonly data?: Readonly<Record<string, unknown>> | undefined;
  }>;
  /** In `ORDER BY rowid` order: that order decides the ports of edges that have none yet. */
  readonly edges: ReadonlyArray<{
    readonly id: string;
    readonly source: string;
    readonly target: string;
    readonly data?: Readonly<Record<string, unknown>> | undefined;
  }>;
}

// Not parameters of the node: what the node *is* is in `type`, and the status is a run result.
const NON_PARAM_FIELDS = new Set(["nodeType", "status"]);

// The finished clip's facts (`video`) are a result of a video node, not an input of it; an image node keeps its own `video` field as before.
const VIDEO_NODE_RESULT_FIELDS: ReadonlySet<string> = new Set(["video"]);

function paramsOf(data: Readonly<Record<string, unknown>> | undefined, type: WorkflowNodeType): Record<string, unknown> {
  const isVideoNode = type === "video.generate" || type === "video.fal";
  // A split node keeps only the keys it declares: the canvas gives every node the generic image keys (`prompt`, `model`, `size`).
  // A pick node does the same: it declares `pickIndex` only.
  const splitKeys = isSplitNodeType(type) ? new Set(SPLIT_PARAM_KEYS[type]) : isPickNodeType(type) ? new Set(PICK_PARAM_KEYS) : null;
  const params: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data ?? {})) {
    if (splitKeys && !splitKeys.has(key)) continue;
    if (RUNTIME_DATA_FIELDS.has(key) || NON_PARAM_FIELDS.has(key) || VIEW_DATA_FIELDS.has(key)) continue;
    if (isVideoNode && VIDEO_NODE_RESULT_FIELDS.has(key)) continue;
    params[key] = value;
  }
  return params;
}

function asEdgeShape(edge: CanvasSessionGraph["edges"][number]): CanvasEdgeShape {
  const data = edge.data ?? {};
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    targetHandle: typeof data.targetHandle === "string" ? data.targetHandle : null,
    sourceHandle: typeof data.sourceHandle === "string" ? data.sourceHandle : null,
    toPort: data.toPort,
    toIndex: data.toIndex,
  };
}

/**
 * Output port an edge leaves from. Every node type has exactly one text/image output
 * except element references, whose `notes` handle is the text one, and the nodes that also list a whole batch
 * (a generation node, the split nodes), whose `images` handle is that list.
 */
function outputPortOf(sourceType: WorkflowNodeType, sourceHandle: unknown): string {
  if (sourceType === "element.reference") return sourceHandle === "notes" ? "notes" : "refs";
  if ("images" in NODE_TYPE_REGISTRY[sourceType].outputs && (sourceHandle === BATCH_SOURCE_HANDLE || sourceHandle === "images")) return "images";
  return Object.keys(NODE_TYPE_REGISTRY[sourceType].outputs)[0] ?? "image";
}

/**
 * Canvas session graph -> `imggen2.workflow/1`. Visual handle positions
 * (`target-left`, ...) are layout and are not carried; the logical ports are.
 * The result is not validated here: a legacy graph that violates a rule should
 * still convert so `validateWorkflow` can say what is wrong with it.
 */
export function canvasGraphToWorkflow(graph: CanvasSessionGraph): Workflow {
  // A node saved with the KIE Seedream 5.5 model is read as the fal one (legacyKieSeedream.ts): the plan is built from what the lane runs now.
  const canvasNodes = graph.nodes.map((node) => ({ id: node.id, type: node.type, data: migrateLegacyKieSeedreamData(node.data) }));
  const ports = assignInputPorts(canvasNodes, graph.edges.map(asEdgeShape));
  const typeById = new Map(canvasNodes.map((node) => [node.id, workflowTypeOfCanvasNode(node)] as const));

  const nodes: WorkflowNode[] = graph.nodes.map((node, index) => {
    const type = typeById.get(node.id)!;
    return {
      id: node.id,
      type,
      typeVersion: NODE_TYPE_REGISTRY[type].typeVersion,
      params: paramsOf(canvasNodes[index]!.data, type),
      ui: { x: Number.isFinite(node.x) ? node.x : 0, y: Number.isFinite(node.y) ? node.y : 0 },
    };
  });
  const edges: WorkflowEdge[] = graph.edges.map((edge) => {
    const assigned = ports.get(edge.id)!;
    const sourceType = typeById.get(edge.source) ?? "image.generate";
    return {
      from: { node: edge.source, port: outputPortOf(sourceType, edge.data?.sourceHandle) },
      to: { node: edge.target, port: assigned.port },
      index: assigned.index,
    };
  });
  return { schema: WORKFLOW_SCHEMA_ID, nodes, edges, exposed: [] };
}
