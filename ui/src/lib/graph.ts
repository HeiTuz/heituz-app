export type ClientNodeId = string;

export const newClientNodeId = (): ClientNodeId =>
  "nc_" + Math.random().toString(36).slice(2, 10);

/** Handle-aware edge id in the store's format (`newGraphEdgeId` in storeGraphNodeImpl.ts), for graphs built outside the store. */
export function newGraphEdgeId(
  sourceClientId: ClientNodeId,
  targetClientId: ClientNodeId,
  sourceHandle?: string | null,
  targetHandle?: string | null,
): string {
  const sourceAnchor = sourceHandle ?? "auto";
  const targetAnchor = targetHandle ?? "auto";
  return `${sourceClientId}:${sourceAnchor}->${targetClientId}:${targetAnchor}`;
}

export function initialPos(depth: number, idx: number) {
  return { x: depth * 360, y: idx * 320 };
}
