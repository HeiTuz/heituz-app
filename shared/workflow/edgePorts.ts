import { workflowTypeOfCanvasNode, type CanvasNodeShape } from "./nodeTypes.js";
import { isSplitNodeType } from "./splitNodes.js";

/**
 * Input port assignment for canvas edges.
 *
 * The canvas stores an edge as source/target plus *visual* handles (`target-left`,
 * `prompt-in`, ...). Which role an image edge plays was implicit in edge order:
 * the first image edge into a node was the image to edit, every later one a
 * reference. This module turns that rule into explicit target ports:
 *
 *   prompt  text into `image.generate` / `mpw.enhance` / `text.save` / `video.generate` (handle `prompt-in`, or a text/MPW source)
 *   source  the single image an edit starts from (and the one image a split node reads)
 *   refs    reference images, ordered by `index` (every image edge into `video.generate`, in slot order)
 *   images  results collected by `image.save`, ordered by `index`
 *
 * An image node's image inputs are numbered slots `img1`, `img2`, ... (U7). One slot takes one edge. The slot only names
 * a place on the node; the logical port stays the one above: `img1` fed by a generated image is the edit `source`, every
 * other slot (and an element or batch edge in any slot) is a `refs` entry, ordered by slot. A graph saved before the
 * slots existed (`source-in`, `refs-in`, positional `target-*` handles) still derives the same ports, so its plan hashes
 * do not move; `migrateImageInputEdges` (./imageInputSlots.ts) only renames the handles.

 * Edges that already carry a port (`toPort` + `toIndex`, as persisted in the edge
 * data) keep it. Only edges without one are derived, in the order they are given,
 * so converting a legacy session is deterministic and converting twice is a no-op.
 */
export const INPUT_PORT_NAMES = ["prompt", "source", "refs", "images"] as const;
export type InputPortName = (typeof INPUT_PORT_NAMES)[number];

export interface AssignedPort {
  readonly port: InputPortName;
  readonly index: number;
}

export interface CanvasEdgeShape {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly targetHandle?: string | null | undefined;
  readonly sourceHandle?: string | null | undefined;
  /** Port already stored for this edge, if any. */
  readonly toPort?: unknown;
  readonly toIndex?: unknown;
}

export interface CanvasGraphNode extends CanvasNodeShape {
  readonly id: string;
}

export const PROMPT_TARGET_HANDLE = "prompt-in";
export const SOURCE_TARGET_HANDLE = "source-in";
export const REFS_TARGET_HANDLE = "refs-in";
export const IMAGES_TARGET_HANDLE = "images-in";
export const BATCH_SOURCE_HANDLE = "images-out";

const IMG_HANDLE = /^img([1-9][0-9]{0,2})$/;

/** The handle of image input slot `slot` (1-based): `img1`, `img2`, ... */
export function imgHandleOf(slot: number): string {
  return `img${slot}`;
}

/** The 1-based slot a handle names, or null when it is not an `imgN` handle. */
export function imgSlotOf(handle: string | null | undefined): number | null {
  const match = typeof handle === "string" ? IMG_HANDLE.exec(handle) : null;
  return match ? Number(match[1]) : null;
}

function pinnedPort(edge: CanvasEdgeShape): AssignedPort | null {
  const { toPort, toIndex } = edge;
  if (typeof toPort !== "string" || !(INPUT_PORT_NAMES as readonly string[]).includes(toPort)) return null;
  if (typeof toIndex !== "number" || !Number.isInteger(toIndex) || toIndex < 0) return null;
  return { port: toPort as InputPortName, index: toIndex };
}

type EdgeRole = "prompt" | "source" | "refs" | "images" | "image";

/**
 * The role of an edge from its named handles (`prompt-in`, `source-in`, `refs-in`, `images-in`, `images-out`), then from the
 * node types it joins. A legacy positional handle (`target-left`, ...) is `image`: the first one edits, the rest are references.
 */
function roleOf(edge: CanvasEdgeShape, nodesById: ReadonlyMap<string, CanvasGraphNode>): EdgeRole {
  const source = nodesById.get(edge.source);
  const sourceType = source ? workflowTypeOfCanvasNode(source) : "image.generate";
  const target = nodesById.get(edge.target);
  const targetType = target ? workflowTypeOfCanvasNode(target) : "image.generate";
  if (sourceType === "text.input" || sourceType === "mpw.enhance" || targetType === "text.save" || edge.targetHandle === PROMPT_TARGET_HANDLE) {
    return "prompt";
  }
  // A pick node reads one split node's result list. Whatever the handles say, the edge lands on its `images` port; anything but a split
  // node's `images` is refused by validation against that port, never rerouted into a port the node does not have.
  if (targetType === "image.pick") return "images";
  // A split node reads one image whatever the edge's handles say; what it cannot read (an element, a batch, text) is refused by validation
  // against the port the edge lands on, never rerouted into a port the node does not have.
  if (isSplitNodeType(targetType)) return "source";
  if (targetType === "image.save" || edge.targetHandle === IMAGES_TARGET_HANDLE) return "images";
  // A video node reads every image wired into it as one ordered list; what the first one means is the node's own option.
  if (targetType === "video.generate" || targetType === "video.fal") return "refs";
  if (edge.targetHandle === REFS_TARGET_HANDLE && targetType === "mpw.enhance") return "refs";
  if (sourceType === "element.reference" || edge.sourceHandle === BATCH_SOURCE_HANDLE) return "refs";
  // Slot 1 is where an edit starts from; the element and batch edges above are references in whatever slot they sit.
  if (targetType === "image.generate" && imgSlotOf(edge.targetHandle) !== null) return imgSlotOf(edge.targetHandle) === 1 ? "source" : "refs";
  return edge.targetHandle === SOURCE_TARGET_HANDLE ? "source" : "image";
}

/** First free index in `used`, starting at 0. */
function nextFreeIndex(used: ReadonlySet<number>): number {
  let index = 0;
  while (used.has(index)) index += 1;
  return index;
}

/**
 * Assigns every edge an input port on its target. Edges are considered per target
 * in array order; pass them in the order that used to define semantics (the order
 * the client sent them, or `ORDER BY rowid` for stored rows).
 */
function assignTarget(
  incoming: readonly CanvasEdgeShape[],
  nodesById: ReadonlyMap<string, CanvasGraphNode>,
  assigned: Map<string, AssignedPort>,
): void {
  const used: Record<InputPortName, Set<number>> = { prompt: new Set(), source: new Set(), refs: new Set(), images: new Set() };
  const pending: Array<{ edge: CanvasEdgeShape; role: EdgeRole }> = [];
  const demoted: CanvasEdgeShape[] = [];
  for (const edge of incoming) {
    const pinned = pinnedPort(edge);
    if (pinned && pinned.port === "source" && used.source.size > 0) {
      // A node edits one image. A second stored `source` (two saves racing, an old client)
      // becomes a reference instead of vanishing: no edge may disappear because of a port clash.
      demoted.push(edge);
    } else if (pinned) {
      assigned.set(edge.id, pinned);
      used[pinned.port].add(pinned.index);
    } else {
      pending.push({ edge, role: roleOf(edge, nodesById) });
    }
  }
  // Numbered slots are placed in slot order, before the edges that name no slot: where an edge was drawn is its place, not
  // the order the array happens to list it in. (Array.prototype.sort is stable, so edges without a slot keep their order.)
  const slotKey = (entry: { edge: CanvasEdgeShape }): number => imgSlotOf(entry.edge.targetHandle) ?? Number.POSITIVE_INFINITY;
  pending.sort((a, b) => (slotKey(a) === slotKey(b) ? 0 : slotKey(a) < slotKey(b) ? -1 : 1));
  // After every stored port is known, so the new `refs` index cannot collide with a stored one.
  for (const edge of demoted) {
    const index = nextFreeIndex(used.refs);
    used.refs.add(index);
    assigned.set(edge.id, { port: "refs", index });
  }
  // An edge into the `source-in` handle claims the edit image before positional edges do.
  const sourceEdge: CanvasEdgeShape | null = used.source.size > 0 ? null : (pending.find((entry) => entry.role === "source")?.edge ?? null);
  let sourceTaken = used.source.size > 0 || sourceEdge !== null;
  for (const { edge, role } of pending) {
    let port: InputPortName;
    if (role === "prompt" || role === "images") port = role;
    else if (edge === sourceEdge) port = "source";
    else if (role === "image" && !sourceTaken) {
      port = "source";
      sourceTaken = true;
    } else port = "refs";
    const index = nextFreeIndex(used[port]);
    used[port].add(index);
    assigned.set(edge.id, { port, index });
  }
}

export function assignInputPorts(
  nodes: readonly CanvasGraphNode[],
  edges: readonly CanvasEdgeShape[],
): Map<string, AssignedPort> {
  const nodesById = new Map(nodes.map((node) => [node.id, node] as const));
  const byTarget = new Map<string, CanvasEdgeShape[]>();
  for (const edge of edges) {
    const list = byTarget.get(edge.target);
    if (list) list.push(edge);
    else byTarget.set(edge.target, [edge]);
  }
  const assigned = new Map<string, AssignedPort>();
  for (const incoming of byTarget.values()) assignTarget(incoming, nodesById, assigned);
  return assigned;
}

/** Sorts a `source` that had to become a reference behind every real reference index. */
const DEMOTED_SOURCE_INDEX = 1_000_000;

export interface ResolvedImageInputs<E extends CanvasEdgeShape = CanvasEdgeShape> {
  /** The edge whose image is edited, if the node has one. */
  readonly sourceEdge: E | null;
  /** Image-node reference edges in `index` order (element-reference edges excluded). */
  readonly refEdges: readonly E[];
}

/**
 * Per target node: the edit-source edge and the reference edges that come from
 * other image nodes. Element-reference edges are excluded because the canvas
 * resolves those separately at run time (ui/src/lib/nodeElementInputs.ts).
 */
export function resolveImageInputs<E extends CanvasEdgeShape>(
  nodes: readonly CanvasGraphNode[],
  edges: readonly E[],
  ports: ReadonlyMap<string, AssignedPort> = assignInputPorts(nodes, edges),
): Map<string, ResolvedImageInputs<E>> {
  const nodesById = new Map(nodes.map((node) => [node.id, node] as const));
  const grouped = new Map<string, { source: E | null; refs: Array<{ edge: E; index: number }> }>();
  for (const edge of edges) {
    const port = ports.get(edge.id);
    if (!port || port.port === "prompt" || port.port === "images") continue;
    const sourceNode = nodesById.get(edge.source);
    if (sourceNode && workflowTypeOfCanvasNode(sourceNode) === "element.reference") continue;
    let entry = grouped.get(edge.target);
    if (!entry) {
      entry = { source: null, refs: [] };
      grouped.set(edge.target, entry);
    }
    if (port.port === "source" && !entry.source) entry.source = edge;
    // A second `source` for one target (ports handed in from elsewhere) is a reference, after the real ones.
    else entry.refs.push({ edge, index: port.port === "source" ? DEMOTED_SOURCE_INDEX + entry.refs.length : port.index });
  }
  const result = new Map<string, ResolvedImageInputs<E>>();
  for (const [target, entry] of grouped) {
    entry.refs.sort((a, b) => a.index - b.index);
    result.set(target, { sourceEdge: entry.source, refEdges: entry.refs.map((ref) => ref.edge) });
  }
  return result;
}
