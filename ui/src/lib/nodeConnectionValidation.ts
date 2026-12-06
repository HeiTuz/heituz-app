import { DEFAULT_INPUT_COUNT, freeInputSlot, shownInputCount } from "../../../shared/workflow/imageInputSlots";
import { imgHandleOf, imgSlotOf } from "../../../shared/workflow/edgePorts";
import type { GraphEdge, GraphNode } from "../store/storeTypes";
import { canConnectPorts } from "./nodeCompatibility";
import { resolveNodePort } from "./nodePortCatalog";

/** Shared shape of React Flow `Connection` and `Edge` for validation. */
export type FlowConnectionLike = {
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
};

const IMAGE_SOURCE_HANDLE_PREFIX = "source-";
const IMAGE_TARGET_HANDLE_PREFIX = "target-";

/** The logical ports the old image-input handles resolve to: the positional `target-*`, plus the named `source-in` / `refs-in`. */
const LEGACY_IMAGE_INPUT_PORTS: ReadonlySet<string> = new Set(["image-input", "source", "refs"]);

/** The four visual sides an image node draws a dot on (`source-right`, `target-left`, ...). */
const IMAGE_SIDES: readonly string[] = ["top", "right", "bottom", "left"];

/**
 * ImageNode draws a source and a target handle at the same spot, and only the source
 * handle receives the pointer (node-polish.css). In loose mode React Flow prefers the
 * handle under the pointer, so dropping on a node's visible dot yields one of these
 * `source-*` handles. It names the input handle at the same position. This does not decide
 * validity, and it never touches a named handle such as `source-in`.
 */
function targetHandleOf(handle: string | null | undefined): string | null | undefined {
  const side = typeof handle === "string" && handle.startsWith(IMAGE_SOURCE_HANDLE_PREFIX)
    ? handle.slice(IMAGE_SOURCE_HANDLE_PREFIX.length)
    : null;
  return side !== null && IMAGE_SIDES.includes(side) ? IMAGE_TARGET_HANDLE_PREFIX + side : handle;
}

/**
 * The connection with its target handle on an image input slot (`img1`, `img2`, ...).
 *
 * An image node takes its images in numbered slots, one edge each (U7). A connection that still names an old handle
 * (the positional `target-*` or the `source-*` a loose drop reports, or the named `source-in` / `refs-in`) lands on the
 * first free slot the node shows, or the next one while its model still takes more. A connection that already names a
 * slot is returned as it is.
 *
 * A node with no free slot gets the last slot instead: the handle stays an image input, and `canConnectPorts` refuses
 * the drop with CARDINALITY because that slot is taken. Leaving the old handle there would instead pass validation.
 */
export function normalizeFlowConnection<T extends FlowConnectionLike>(
  connection: T,
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[] = [],
  maxInputsOf: (targetId: string) => number = () => DEFAULT_INPUT_COUNT,
): T {
  const targetNode = nodes.find((node) => node.id === connection.target);
  if (!targetNode || targetNode.type !== "imageNode") return connection;
  if (imgSlotOf(connection.targetHandle) !== null) return connection;
  const port = resolveNodePort(targetNode, targetHandleOf(connection.targetHandle), "input");
  if (!port?.logicalPortId || !LEGACY_IMAGE_INPUT_PORTS.has(port.logicalPortId)) return connection;
  const max = Math.max(DEFAULT_INPUT_COUNT, maxInputsOf(targetNode.id));
  const shown = shownInputCount(targetNode.data.inputCount, edges, targetNode.id, max);
  const slot = freeInputSlot(edges, targetNode.id, shown, max);
  return { ...connection, targetHandle: imgHandleOf(slot ?? max) };
}

/**
 * Pure drag-time connection validator for React Flow's `isValidConnection`
 * (010_phase1 round2 fold-back #2). Resolves both ends through the port
 * catalog and delegates to canConnectPorts (which includes the CYCLE guard).
 * Unresolvable handles are invalid.
 */
export function isValidFlowConnection(
  rawConnection: FlowConnectionLike,
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  maxInputsOf: (targetId: string) => number = () => DEFAULT_INPUT_COUNT,
): boolean {
  const connection = normalizeFlowConnection(rawConnection, nodes, edges, maxInputsOf);
  const sourceNode = nodes.find((node) => node.id === connection.source);
  const targetNode = nodes.find((node) => node.id === connection.target);
  if (!sourceNode || !targetNode) return false;
  const source = resolveNodePort(sourceNode, connection.sourceHandle, "output");
  const target = resolveNodePort(targetNode, connection.targetHandle, "input");
  if (!source || !target) return false;
  return canConnectPorts(source, target, { nodes, edges }).allowed;
}
