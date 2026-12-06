import { imgSlotOf } from "../../../shared/workflow/edgePorts";
import type { GraphNode } from "../store/storeTypes";
import type { NodePortType, PortDescriptor } from "./nodeCompatibility";

const IMAGE_TARGET_HANDLES = [
  "target-top",
  "target-right",
  "target-bottom",
  "target-left",
] as const;
const IMAGE_SOURCE_HANDLES = [
  "source-top",
  "source-right",
  "source-bottom",
  "source-left",
] as const;

export type PortBinding = {
  nodeType: "imageNode" | "elementReferenceNode" | "textNode" | "mpwNode" | "imageSaveNode" | "textSaveNode" | "videoNode" | "falVideoNode" | "layersNode" | "segmentNode" | "pickNode";
  flowHandleId: string;
  logicalPortId: string;
  direction: "input" | "output";
  type: NodePortType;
  acceptsMany: boolean;
  equivalentHandleIds: readonly string[];
};

export const NODE_PORT_BINDINGS: readonly PortBinding[] = [
  { nodeType: "imageNode", flowHandleId: "source-in", logicalPortId: "source", direction: "input", type: "image", acceptsMany: false, equivalentHandleIds: ["source-in"] },
  { nodeType: "imageNode", flowHandleId: "refs-in", logicalPortId: "refs", direction: "input", type: "images", acceptsMany: true, equivalentHandleIds: ["refs-in"] },
  { nodeType: "mpwNode", flowHandleId: "refs-in", logicalPortId: "refs", direction: "input", type: "images", acceptsMany: true, equivalentHandleIds: ["refs-in"] },
  { nodeType: "imageSaveNode", flowHandleId: "images-in", logicalPortId: "images", direction: "input", type: "images", acceptsMany: true, equivalentHandleIds: ["images-in"] },
  { nodeType: "imageNode", flowHandleId: "image-out", logicalPortId: "image", direction: "output", type: "image", acceptsMany: true, equivalentHandleIds: ["image-out", ...IMAGE_SOURCE_HANDLES] },
  { nodeType: "imageNode", flowHandleId: "images-out", logicalPortId: "images", direction: "output", type: "images", acceptsMany: true, equivalentHandleIds: ["images-out"] },
  { nodeType: "imageNode", flowHandleId: "prompt-in", logicalPortId: "prompt-input", direction: "input", type: "prompt", acceptsMany: false, equivalentHandleIds: ["prompt-in"] },
  { nodeType: "mpwNode", flowHandleId: "prompt-in", logicalPortId: "prompt-input", direction: "input", type: "prompt", acceptsMany: false, equivalentHandleIds: ["prompt-in"] },
  { nodeType: "textSaveNode", flowHandleId: "prompt-in", logicalPortId: "prompt-input", direction: "input", type: "prompt", acceptsMany: false, equivalentHandleIds: ["prompt-in"] },
  ...(["textNode", "mpwNode"] as const).map(nodeType => ({ nodeType, flowHandleId: "prompt-out", logicalPortId: "prompt-output", direction: "output" as const, type: "prompt" as const, acceptsMany: true, equivalentHandleIds: ["prompt-out"] })),
  ...IMAGE_TARGET_HANDLES.map((flowHandleId) => ({
    nodeType: "imageNode" as const,
    flowHandleId,
    logicalPortId: "image-input",
    direction: "input" as const,
    type: "image" as const,
    acceptsMany: true,
    equivalentHandleIds: IMAGE_TARGET_HANDLES,
  })),
  ...IMAGE_SOURCE_HANDLES.map((flowHandleId) => ({
    nodeType: "imageNode" as const,
    flowHandleId,
    logicalPortId: "image-output",
    direction: "output" as const,
    type: "image" as const,
    acceptsMany: true,
    equivalentHandleIds: IMAGE_SOURCE_HANDLES,
  })),
  {
    nodeType: "elementReferenceNode",
    flowHandleId: "refs",
    logicalPortId: "element-refs-output",
    direction: "output",
    type: "element-refs",
    acceptsMany: true,
    equivalentHandleIds: ["refs"],
  },
  {
    nodeType: "elementReferenceNode",
    flowHandleId: "notes",
    logicalPortId: "element-notes-output",
    direction: "output",
    type: "element-notes",
    acceptsMany: true,
    equivalentHandleIds: ["notes"],
  },
  { nodeType: "videoNode", flowHandleId: "prompt-in", logicalPortId: "prompt-input", direction: "input", type: "prompt", acceptsMany: false, equivalentHandleIds: ["prompt-in"] },
  // The finished clip. Its type is `video`, which no image or save input takes (nodeCompatibility.ts), so it can never reach `images-in`.
  { nodeType: "videoNode", flowHandleId: "video-out", logicalPortId: "video", direction: "output", type: "video", acceptsMany: true, equivalentHandleIds: ["video-out"] },
  { nodeType: "falVideoNode", flowHandleId: "prompt-in", logicalPortId: "prompt-input", direction: "input", type: "prompt", acceptsMany: false, equivalentHandleIds: ["prompt-in"] },
  { nodeType: "falVideoNode", flowHandleId: "video-out", logicalPortId: "video", direction: "output", type: "video", acceptsMany: true, equivalentHandleIds: ["video-out"] },
  // A layers node reads one image (`source-in`; its logical port is `split-source`, which an element reference or a batch cannot feed: nodeCompatibility.ts)
  // and offers the file it has picked as `image-out` and the whole result as `images-out` (its logical port is `split-images`, which a save node and a pick node
  // take and no other node does: nodeCompatibility.ts and the node list's `acceptsPort`).
  { nodeType: "layersNode", flowHandleId: "source-in", logicalPortId: "split-source", direction: "input", type: "image", acceptsMany: false, equivalentHandleIds: ["source-in"] },
  { nodeType: "layersNode", flowHandleId: "image-out", logicalPortId: "image", direction: "output", type: "image", acceptsMany: true, equivalentHandleIds: ["image-out"] },
  { nodeType: "layersNode", flowHandleId: "images-out", logicalPortId: "split-images", direction: "output", type: "images", acceptsMany: true, equivalentHandleIds: ["images-out"] },
  // A segment node has the same three: one image in, the cut-out it has picked as `image-out`, and the whole list as `images-out` for a save node.
  { nodeType: "segmentNode", flowHandleId: "source-in", logicalPortId: "split-source", direction: "input", type: "image", acceptsMany: false, equivalentHandleIds: ["source-in"] },
  { nodeType: "segmentNode", flowHandleId: "image-out", logicalPortId: "image", direction: "output", type: "image", acceptsMany: true, equivalentHandleIds: ["image-out"] },
  { nodeType: "segmentNode", flowHandleId: "images-out", logicalPortId: "split-images", direction: "output", type: "images", acceptsMany: true, equivalentHandleIds: ["images-out"] },
  // A pick node reads the result list (`images-in`, a split node's `images-out` and nothing else: its own logical port, `pick-source`, is judged against the
  // split nodes' `split-images` in nodeCompatibility.ts) and hands one file on as `image-out`, which a save node also takes (`pick-image`).
  { nodeType: "pickNode", flowHandleId: "images-in", logicalPortId: "pick-source", direction: "input", type: "images", acceptsMany: false, equivalentHandleIds: ["images-in"] },
  { nodeType: "pickNode", flowHandleId: "image-out", logicalPortId: "pick-image", direction: "output", type: "image", acceptsMany: true, equivalentHandleIds: ["image-out"] },
];

export function resolveNodePort(
  node: GraphNode,
  flowHandleId: string | null | undefined,
  expectedDirection: "input" | "output",
): PortDescriptor | null {
  if (!flowHandleId) return null;
  const nodeType = node.type === "elementReferenceNode"
    ? "elementReferenceNode"
    : node.type === "imageNode" || node.type === "textNode" || node.type === "mpwNode" || node.type === "imageSaveNode" || node.type === "textSaveNode" || node.type === "videoNode" || node.type === "falVideoNode" || node.type === "layersNode" || node.type === "segmentNode" || node.type === "pickNode"
      ? node.type
      : null;
  if (!nodeType) return null;
  // Image input slots (`img1`, `img2`, ...) are open-ended (U7), so they resolve from the handle itself instead of a
  // fixed table: one slot takes one edge, and the slot number is its logical port. How many slots a node may show is the
  // model's business (ui/src/lib/imageInputSlots.ts), so no cap is judged here.
  if ((nodeType === "imageNode" || nodeType === "videoNode" || nodeType === "falVideoNode") && expectedDirection === "input" && imgSlotOf(flowHandleId) !== null) {
    return {
      nodeId: node.id,
      handleId: flowHandleId,
      logicalPortId: flowHandleId,
      equivalentHandleIds: [flowHandleId],
      direction: "input",
      type: "image",
      acceptsMany: false,
    };
  }
  const binding = NODE_PORT_BINDINGS.find((entry) =>
    entry.nodeType === nodeType
    && entry.flowHandleId === flowHandleId
    && entry.direction === expectedDirection,
  );
  if (!binding) return null;
  return {
    nodeId: node.id,
    handleId: binding.flowHandleId,
    logicalPortId: binding.logicalPortId,
    equivalentHandleIds: binding.equivalentHandleIds,
    direction: binding.direction,
    type: binding.type,
    acceptsMany: binding.acceptsMany,
  };
}
