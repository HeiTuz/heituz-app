export type KieTracking = { taskId: string | null; state: string };
export function kieTrackingFields(value: unknown): { kieTaskId?: string | null; kieTaskState?: string } {
  if (!value || typeof value !== 'object') return {};
  const meta = value as { taskId?: unknown; state?: unknown };
  if (typeof meta.state !== 'string' || !['submitting', 'unknown', 'accepted', 'success', 'failed'].includes(meta.state)) return {};
  return { kieTaskId: typeof meta.taskId === 'string' ? meta.taskId : null, kieTaskState: meta.state };
}
export function mergeKieNodeTracking(nodes: import('../store/storeTypes').GraphNode[],
  flights: import('../store/storeTypes').PersistedInFlight[], sessionId: string | null) {
  let changed = false;
  const next = nodes.map(node => {
    const id = node.data.pendingRequestId ?? node.data.recoveryRequestId;
    const flight = flights.find(job => job.id === id && job.clientNodeId === node.id
      && (job.sessionId ?? null) === sessionId && job.kieTaskState);
    if (!flight || (node.data.kieTaskId === flight.kieTaskId && node.data.kieTaskState === flight.kieTaskState)) return node;
    changed = true;
    return { ...node, data: { ...node.data, kieTaskId: flight.kieTaskId, kieTaskState: flight.kieTaskState } };
  });
  return changed ? next : nodes;
}
