/**
 * Verbatim copy of the parent derivation in lib/sessionStore.ts `normalizeGraphPayload`
 * as it was before P3 (git 124bdbeb), minus the row insertion. It is the oracle that the
 * explicit-port conversion must agree with for every graph the canvas can send.
 */
interface NodeInput { id?: unknown; data?: unknown; [k: string]: unknown }
interface EdgeInput { id?: unknown; source?: unknown; target?: unknown; data?: unknown; [k: string]: unknown }

export function legacyNormalize(nodes: NodeInput[], edges: EdgeInput[]) {
  const nodeIds = new Set(nodes.map((n) => n?.id).filter(Boolean).map(String));
  const cleanEdges = edges.filter(
    (e) => e?.id && e?.source && e?.target && nodeIds.has(String(e.source)) && nodeIds.has(String(e.target)),
  );
  const nodeDataById = new Map<string, Record<string, unknown>>();
  for (const node of nodes) {
    if (!node?.id) continue;
    const data = node.data && typeof node.data === "object" && !Array.isArray(node.data)
      ? { ...(node.data as Record<string, unknown>) }
      : {};
    nodeDataById.set(String(node.id), data);
  }
  const incomingByTarget = new Map<string, EdgeInput[]>();
  for (const edge of cleanEdges) {
    const sourceType = nodeDataById.get(String(edge.source))?.nodeType;
    if (["element-reference", "text-input", "mpw"].includes(String(sourceType)) || (edge.data as Record<string, unknown> | undefined)?.targetHandle === "prompt-in") continue;
    const target = String(edge.target);
    const list = incomingByTarget.get(target);
    if (list) list.push(edge);
    else incomingByTarget.set(target, [edge]);
  }
  const links = new Map<string, { parentServerNodeId: string | null; extraParentServerNodeIds: string[] }>();
  for (const node of nodes) {
    if (!node?.id) continue;
    const id = String(node.id);
    const incoming = incomingByTarget.get(id);
    if (!incoming || incoming.length === 0) {
      links.set(id, { parentServerNodeId: null, extraParentServerNodeIds: [] });
      continue;
    }
    const serverIdOf = (edge: EdgeInput | undefined) => {
      if (!edge) return null;
      const parentData = nodeDataById.get(String(edge.source)) ?? {};
      return typeof parentData.serverNodeId === "string" ? parentData.serverNodeId : null;
    };
    const parentServerNodeId = serverIdOf(incoming[0]);
    const seen = new Set<string>([String(parentServerNodeId ?? "")]);
    const extras: string[] = [];
    for (const edge of incoming.slice(1)) {
      const sid = serverIdOf(edge);
      if (!sid || seen.has(sid)) continue;
      seen.add(sid);
      extras.push(sid);
    }
    links.set(id, { parentServerNodeId, extraParentServerNodeIds: extras });
  }
  return links;
}

/** Small deterministic PRNG so a failing graph can be reproduced from its seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS = ["image", "image", "image", "text", "mpw", "element"] as const;
const IMAGE_HANDLES = ["target-top", "target-right", "target-bottom", "target-left"];

export interface RandomGraph {
  nodes: Array<{ id: string; x: number; y: number; data: Record<string, unknown> }>;
  edges: Array<{ id: string; source: string; target: string; data: Record<string, unknown> }>;
}

/** Arbitrary graphs: any edge may connect any pair, which is wider than the canvas allows. */
export function randomGraph(seed: number): RandomGraph {
  const rand = mulberry32(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
  const count = 2 + Math.floor(rand() * 7);
  const nodes: RandomGraph["nodes"] = [];
  for (let i = 0; i < count; i += 1) {
    const kind = pick(KINDS);
    const data: Record<string, unknown> = {};
    if (kind === "text") data.nodeType = "text-input";
    if (kind === "mpw") data.nodeType = "mpw";
    if (kind === "element") data.nodeType = "element-reference";
    // A few generated nodes share a server id on purpose: the dedupe rule must agree too.
    if (kind === "image" && rand() < 0.75) data.serverNodeId = `srv_${Math.floor(rand() * 5)}`;
    nodes.push({ id: `n${i}`, x: i * 10, y: 0, data });
  }
  const edges: RandomGraph["edges"] = [];
  const edgeCount = Math.floor(rand() * 12);
  for (let i = 0; i < edgeCount; i += 1) {
    const source = pick(nodes).id;
    const target = pick(nodes).id;
    const toPrompt = rand() < 0.25;
    edges.push({
      id: `e${i}`, source, target,
      data: { sourceHandle: toPrompt ? "prompt-out" : "source-right", targetHandle: toPrompt ? "prompt-in" : pick(IMAGE_HANDLES) },
    });
  }
  return { nodes, edges };
}
