import { assignInputPorts, BATCH_SOURCE_HANDLE, IMAGES_TARGET_HANDLE, imgHandleOf, imgSlotOf, type CanvasEdgeShape, type CanvasGraphNode } from "./edgePorts.js";
import { workflowTypeOfCanvasNode } from "./nodeTypes.js";

/**
 * Image input slots of a generate node (U7): `img1`, `img2`, ... `imgK`, K being the node's "input count" option (1 up to
 * what its model takes). This module is the pure part both the canvas and the tests read: which slots a node shows, which
 * edges sit beyond a smaller count, and how a graph saved with the old sockets moves onto slots.
 *
 * The count is a view option of the node (`data.inputCount`, see VIEW_DATA_FIELDS): it decides how many sockets are drawn,
 * never what a run sends. Only the images really connected reach a plan, so the count is in no hash.
 */

/** A node shows one slot when it has no stored count. */
export const DEFAULT_INPUT_COUNT = 1;

/** Slot of the original image of an edit. The slot is the original only while a generated image sits in it (edgePorts.ts). */
export const ORIGINAL_SLOT = 1;

/** The shape of a canvas edge this module reads and rewrites. */
export interface SlotEdge extends CanvasEdgeShape {
  readonly targetHandle?: string | null | undefined;
}

const isGenerate = (node: CanvasGraphNode | undefined): boolean => node !== undefined && workflowTypeOfCanvasNode(node) === "image.generate";
const isSave = (node: CanvasGraphNode | undefined): boolean => node !== undefined && workflowTypeOfCanvasNode(node) === "image.save";

/** The positional dots (`source-right`, ...) an image node drew before it had named outputs. */
const isPositionalSource = (handle: string | null | undefined): boolean => typeof handle === "string" && handle.startsWith("source-");

/**
 * An edge from a generator to a save node saved before the save node had its own input: it names the positional handles
 * (`source-right` -> `target-left`, or none). The save node shows and saves the whole batch, so it moves onto the batch
 * output and the save input; the stored port (`images`) and the plan do not change. An edge that names `image-out` itself
 * (the representative image saved before the rule) keeps its output, and one already on the batch handles is returned as it is.
 */
function migrateSaveEdge<E extends SlotEdge>(edge: E): E {
  const source = edge.sourceHandle === null || edge.sourceHandle === undefined || isPositionalSource(edge.sourceHandle) ? BATCH_SOURCE_HANDLE : edge.sourceHandle;
  if (edge.targetHandle === IMAGES_TARGET_HANDLE && source === edge.sourceHandle) return edge;
  return { ...edge, sourceHandle: source, targetHandle: IMAGES_TARGET_HANDLE };
}

/** The 1-based slots of `nodeId` that have an edge, ascending. */
export function connectedSlots(edges: readonly SlotEdge[], nodeId: string): number[] {
  const slots = new Set<number>();
  for (const edge of edges) {
    const slot = edge.target === nodeId ? imgSlotOf(edge.targetHandle) : null;
    if (slot !== null) slots.add(slot);
  }
  return [...slots].sort((a, b) => a - b);
}

/**
 * How many slots a node draws: its stored count, held to what its model takes (`max`), and never fewer than the highest
 * slot that has an edge. A connected slot is always drawn, so a model change or an old graph can never hide an edge.
 */
export function shownInputCount(stored: unknown, edges: readonly SlotEdge[], nodeId: string, max: number): number {
  const wanted = typeof stored === "number" && Number.isInteger(stored) && stored >= 1 ? stored : DEFAULT_INPUT_COUNT;
  const highest = connectedSlots(edges, nodeId).at(-1) ?? 0;
  return Math.max(Math.min(wanted, Math.max(max, DEFAULT_INPUT_COUNT)), highest, DEFAULT_INPUT_COUNT);
}

/** Edges into `nodeId` that sit in a slot beyond `count`: the ones a smaller count would cut. */
export function edgesBeyondSlots<E extends SlotEdge>(edges: readonly E[], nodeId: string, count: number): E[] {
  return edges.filter((edge) => {
    const slot = edge.target === nodeId ? imgSlotOf(edge.targetHandle) : null;
    return slot !== null && slot > count;
  });
}

/**
 * The slot a new connection to `nodeId` lands on: the first free one of the `shown` slots, or the next one when every shown
 * slot is taken and the model still takes more. Null when the node has no room.
 */
export function freeInputSlot(edges: readonly SlotEdge[], nodeId: string, shown: number, max: number): number | null {
  const taken = new Set(connectedSlots(edges, nodeId));
  for (let slot = 1; slot <= shown; slot += 1) if (!taken.has(slot)) return slot;
  return shown < max ? shown + 1 : null;
}

/**
 * The graph with every image edge of a generate node on a numbered slot. An edge keeps its logical port: the one that was
 * the edit source goes to `img1`, references go to `img2`, `img3`, ... in the order of their reference index. The ports are
 * the ones `assignInputPorts` derives for the old handles, so the converted graph derives them again, edge for edge, and
 * a plan made from it hashes the same. Edges that are not image inputs (prompt, save, MPW references) and edges already on a
 * slot are returned as they are, so converting twice is a no-op.
 */
export function migrateImageInputEdges<E extends SlotEdge>(nodes: readonly CanvasGraphNode[], edges: readonly E[]): E[] {
  const byId = new Map(nodes.map((node) => [node.id, node] as const));
  const ports = assignInputPorts(nodes, edges);
  return edges.map((edge) => {
    if (isSave(byId.get(edge.target)) && isGenerate(byId.get(edge.source))) return migrateSaveEdge(edge);
    const port = ports.get(edge.id);
    if (!port || (port.port !== "source" && port.port !== "refs") || !isGenerate(byId.get(edge.target))) return edge;
    if (imgSlotOf(edge.targetHandle) !== null) return edge;
    const slot = port.port === "source" ? ORIGINAL_SLOT : port.index + 2;
    return { ...edge, targetHandle: imgHandleOf(slot) };
  });
}

/**
 * True while the node's `img1` holds a generated image, which is then the original of an edit (the badge on the socket).
 * An element or batch edge in `img1` is a reference like any other, so it does not count.
 */
export function usesOriginalSlot(nodes: readonly CanvasGraphNode[], edges: readonly SlotEdge[], nodeId: string): boolean {
  const ports = assignInputPorts(nodes, edges);
  return edges.some((edge) => edge.target === nodeId && imgSlotOf(edge.targetHandle) === ORIGINAL_SLOT && ports.get(edge.id)?.port === "source");
}
