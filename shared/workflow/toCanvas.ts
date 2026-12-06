import { BATCH_SOURCE_HANDLE, IMAGES_TARGET_HANDLE, PROMPT_TARGET_HANDLE, REFS_TARGET_HANDLE, SOURCE_TARGET_HANDLE, imgHandleOf } from "./edgePorts.js";
import { NODE_TYPE_REGISTRY, isWorkflowNodeType } from "./nodeTypes.js";
import { isSplitNodeType } from "./splitNodes.js";
import type { Workflow, WorkflowEdge, WorkflowNode } from "./schema.js";

export class WorkflowCanvasError extends Error {
  readonly code = "NODE_TYPE_UNKNOWN";
  constructor(readonly node: string, type: string) {
    super(`unknown node type ${type}`);
  }
}

function canvasNode(node: WorkflowNode) {
  if (!isWorkflowNodeType(node.type)) throw new WorkflowCanvasError(node.id, node.type);
  const spec = NODE_TYPE_REGISTRY[node.type];
  return {
    id: node.id, type: spec.renderer, x: node.ui.x, y: node.ui.y,
    data: {
      ...node.params,
      ...(spec.dataNodeType === null ? {} : { nodeType: spec.dataNodeType }),
    },
  };
}

function sourceHandle(port: string): string {
  switch (port) {
    case "text": return "prompt-out";
    case "image": return "image-out";
    case "images": return BATCH_SOURCE_HANDLE;
    case "video": return "video-out";
    default: return port; // Element references expose `refs` and `notes` verbatim.
  }
}

function targetHandle(edge: WorkflowEdge, type: string | undefined): string {
  switch (edge.to.port) {
    case "prompt": return PROMPT_TARGET_HANDLE;
    // The numbered slots (`img1`, ...) exist on generation and video nodes; a split node has the one named `source-in` handle.
    case "source": return isSplitNodeType(type) ? SOURCE_TARGET_HANDLE : imgHandleOf(1);
    case "refs":
      if (type === "image.generate") return imgHandleOf(edge.index + 2);
      if (type === "video.generate" || type === "video.fal") return imgHandleOf(edge.index + 1);
      return REFS_TARGET_HANDLE;
    case "images": return IMAGES_TARGET_HANDLE;
    default: return edge.to.port;
  }
}

/**
 * Logical workflow -> the session graph accepted by `session graph save`.
 * The renderer is useful before saving; data.nodeType survives storage, which drops renderer strings.
 * Handles are persisted inside edge data, alongside pinned logical ports and indexes.
 * Like fromCanvas, this is a conversion, not validation; callers validate agent input first.
 * Exposed bindings and extra UI metadata have no canvas storage counterpart.
 */
export function workflowToCanvasGraph(workflow: Workflow) {
  const types = new Map(workflow.nodes.map((node) => [node.id, node.type]));
  return {
    nodes: workflow.nodes.map(canvasNode),
    edges: workflow.edges.map((edge, index) => ({
      id: `workflow-edge-${index}`, source: edge.from.node, target: edge.to.node,
      data: {
        sourceHandle: sourceHandle(edge.from.port),
        targetHandle: targetHandle(edge, types.get(edge.to.node)),
        toPort: edge.to.port, toIndex: edge.index,
      },
    })),
  };
}
