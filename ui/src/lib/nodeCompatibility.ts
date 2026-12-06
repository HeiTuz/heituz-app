import type { GraphEdge, GraphNode } from "../store/storeTypes";
import { wouldCreateCycle } from "./nodeGraph";
import { isStylingNodeData } from "../../../shared/workflow/styling";

export type NodePortType =
  | "prompt"
  | "image"
  | "images"
  | "video"
  | "mask"
  | "element-refs"
  | "element-notes"
  | "settings"
  | "any-media";

export interface PortDescriptor {
  nodeId: string;
  handleId: string;
  logicalPortId?: string;
  equivalentHandleIds?: readonly string[];
  direction: "input" | "output";
  type: NodePortType;
  acceptsMany?: boolean;
}

export interface CompatibilityResult {
  allowed: boolean;
  reason?: "SAME_DIRECTION" | "TYPE_MISMATCH" | "CARDINALITY" | "SELF_EDGE" | "DUPLICATE_EDGE" | "CYCLE" | "STYLING_VIDEO";
}

export interface GraphSnapshot {
  nodes: readonly GraphNode[];
  edges: readonly GraphEdge[];
}

/** The save node's one input, and the only output it accepts: a generator's finished batch. */
export const SAVE_INPUT_HANDLE = "images-in";
export const BATCH_OUTPUT_HANDLE = "images-out";
/** The logical input of a split node: one image. It takes no element reference (a list of images) as an image node's `source` does. */
export const SPLIT_SOURCE_PORT = "split-source";
/** The logical output of a split node's whole result list (`images-out`): the one list a pick node reads, besides the save node. */
export const SPLIT_IMAGES_PORT = "split-images";
/** The logical input of a pick node: the result list of one split node, and nothing else. */
export const PICK_SOURCE_PORT = "pick-source";
/** The logical output of a pick node: the one file it hands on, which a save node takes as well as any image input. */
export const PICK_IMAGE_PORT = "pick-image";

const COMPATIBLE_INPUTS: Readonly<Record<NodePortType, readonly NodePortType[]>> = {
  prompt: ["prompt", "element-notes"],
  image: ["image", "images", "mask", "element-refs", "any-media"],
  images: ["images", "element-refs", "any-media"],
  video: ["video", "any-media"],
  mask: ["mask", "any-media"],
  "element-refs": ["image", "images", "element-refs", "any-media"],
  "element-notes": ["prompt", "element-notes"],
  settings: ["settings"],
  "any-media": ["image", "images", "video", "mask", "any-media"],
};

function edgeUsesPort(
  edgeHandle: string | null | undefined,
  port: PortDescriptor,
): boolean {
  const handles = port.equivalentHandleIds ?? [port.handleId];
  return typeof edgeHandle === "string" && handles.includes(edgeHandle);
}

function hasDuplicateEdge(source: PortDescriptor, target: PortDescriptor, edges: readonly GraphEdge[]): boolean {
  return edges.some((edge) =>
    edge.source === source.nodeId
    && edge.target === target.nodeId
    && edgeUsesPort(edge.sourceHandle, source)
    && edgeUsesPort(edge.targetHandle, target),
  );
}

function hasExistingInput(edgeTarget: PortDescriptor, edges: readonly GraphEdge[]): boolean {
  return edges.some((edge) =>
    edge.target === edgeTarget.nodeId && edgeUsesPort(edge.targetHandle, edgeTarget),
  );
}

export function canConnectPortTypes(
  outputType: NodePortType,
  inputType: NodePortType,
): boolean {
  return COMPATIBLE_INPUTS[outputType].includes(inputType);
}

const isMpwNode = (node: GraphNode): boolean => node.type === "mpwNode" || node.data.nodeType === "mpw";
const isVideoNode = (node: GraphNode): boolean => node.type === "videoNode" || node.type === "falVideoNode";

/**
 * Whether a prompt link source -> target would carry a styling node's sentences to a video node, straight or through MPW nodes
 * (the server refuses the same before billing, see lib/stylingVideoGuard). A styling node's sentences name its photo slots,
 * which a video node does not receive. The one rule for a drawn connection and for a node the palette makes on a dropped port.
 */
export function stylingVideoLink(graph: GraphSnapshot, sourceId: string, targetId: string): boolean {
  const node = (id: string) => graph.nodes.find((entry) => entry.id === id);
  const walk = (start: string, next: (id: string) => string[], hit: (entry: GraphNode) => boolean): boolean => {
    const seen = new Set<string>();
    for (let queue = [start]; queue.length > 0;) {
      const id = queue.pop()!;
      const entry = node(id);
      if (!entry || seen.has(id)) continue;
      seen.add(id);
      if (hit(entry)) return true;
      if (isMpwNode(entry)) queue.push(...next(id));
    }
    return false;
  };
  const promptEdges = graph.edges.filter((edge) => edge.targetHandle === "prompt-in");
  const fromStyling = walk(sourceId, (id) => promptEdges.filter((edge) => edge.target === id).map((edge) => edge.source), (entry) => isStylingNodeData(entry.data));
  return fromStyling && walk(targetId, (id) => promptEdges.filter((edge) => edge.source === id).map((edge) => edge.target), isVideoNode);
}

export function canConnectPorts(
  source: PortDescriptor,
  target: PortDescriptor,
  graph: GraphSnapshot,
): CompatibilityResult {
  if (source.direction !== "output" || target.direction !== "input") {
    return { allowed: false, reason: "SAME_DIRECTION" };
  }
  if (source.nodeId === target.nodeId) return { allowed: false, reason: "SELF_EDGE" };
  if (source.handleId === BATCH_OUTPUT_HANDLE && target.handleId !== SAVE_INPUT_HANDLE) return { allowed: false, reason: "TYPE_MISMATCH" };
  // The save node shows and saves the whole batch, so only the batch output feeds it. The representative image
  // (`image-out`) and element references do not: they would read as "save only this one" while all of them are saved.
  // Only new connections are checked; a saved graph that already has such an edge keeps it and behaves as before.
  // The pick node's one file is the exception: a save node shows it as the whole result of that node, so it reads as what is saved.
  if (target.handleId === SAVE_INPUT_HANDLE && source.handleId !== BATCH_OUTPUT_HANDLE && source.logicalPortId !== PICK_IMAGE_PORT) return { allowed: false, reason: "TYPE_MISMATCH" };
  // A pick node reads a split node's result list only (its handle shares the save node's name, so the handle rule above lets any batch through): a generation
  // batch is no list of results to choose from, and the engine has no step that makes one pickable.
  if (target.logicalPortId === PICK_SOURCE_PORT && source.logicalPortId !== SPLIT_IMAGES_PORT) return { allowed: false, reason: "TYPE_MISMATCH" };
  if (target.logicalPortId === SPLIT_SOURCE_PORT && source.type !== "image") return { allowed: false, reason: "TYPE_MISMATCH" };
  if (hasDuplicateEdge(source, target, graph.edges)) return { allowed: false, reason: "DUPLICATE_EDGE" };
  if ((target.handleId === "prompt-in" && source.type !== "prompt") || !canConnectPortTypes(source.type, target.type)) {
    return { allowed: false, reason: "TYPE_MISMATCH" };
  }
  if (target.handleId === "prompt-in" && stylingVideoLink(graph, source.nodeId, target.nodeId)) return { allowed: false, reason: "STYLING_VIDEO" };
  if (wouldCreateCycle(graph.edges, source.nodeId, target.nodeId)) {
    return { allowed: false, reason: "CYCLE" };
  }
  if (!target.acceptsMany && hasExistingInput(target, graph.edges)) {
    return { allowed: false, reason: "CARDINALITY" };
  }
  return { allowed: true };
}
