import { connectedSlots, edgesBeyondSlots } from "../../../shared/workflow/imageInputSlots";
import { imgSlotOf } from "../../../shared/workflow/edgePorts";
import { useAppStore } from "../store/useAppStore";
import { askConfirm } from "./confirmQueue";
import { nodeMaxImageInputs } from "./imageInputSlots";
import { dropImageInputsDialog } from "./manageDialogModel";
import { deriveParentServerNodeIds } from "./nodeGraph";

/**
 * The "input count" option of a generate node (U7): how many image slots it draws. Cutting it below a slot that has an edge
 * disconnects that edge, so the app's own dialog asks first (never the browser's). The same ask guards a model change that
 * lowers the number of slots the node can have.
 */

/** `img3, img4`: the slots a cut would empty, in the words the dialog shows. */
export function droppedSlotsLabel(edges: ReadonlyArray<{ targetHandle?: string | null | undefined }>): string {
  const slots = [...new Set(edges.map((edge) => imgSlotOf(edge.targetHandle)).filter((slot): slot is number => slot !== null))].sort((a, b) => a - b);
  return slots.map((slot) => `img${slot}`).join(", ");
}

/** True while the node may not be edited (a request is in flight, or a whole plan runs). */
function locked(nodeStatus: string | undefined): boolean {
  const state = useAppStore.getState();
  return state.nodeRunPlan !== null || state.nodeBatchRunning || nodeStatus === "pending" || nodeStatus === "reconciling";
}

/**
 * Sets the node's input count to `count` (1 up to what its model takes). Lowering it below a connected slot asks first and
 * then disconnects the edges beyond it, in one history entry, so one undo brings the slots and their edges back together.
 * Returns whether the count changed.
 */
export async function setNodeInputCount(id: string, count: number): Promise<boolean> {
  const before = useAppStore.getState();
  const node = before.graphNodes.find((entry) => entry.id === id);
  if (!node || locked(node.data.status) || !Number.isInteger(count) || count < 1) return false;
  const max = nodeMaxImageInputs(before, node.data);
  if (count > max) return false;
  const cutting = edgesBeyondSlots(before.graphEdges, id, count);
  if (cutting.length > 0 && !await askConfirm(dropImageInputsDialog(droppedSlotsLabel(cutting)))) return false;
  // The dialog waited: the graph may have changed under it.
  const state = useAppStore.getState();
  const current = state.graphNodes.find((entry) => entry.id === id);
  if (!current || locked(current.data.status)) return false;
  const doomed = new Set(edgesBeyondSlots(state.graphEdges, id, count).map((edge) => edge.id));
  state.recordGraphHistory("node-input-count");
  const graphEdges = state.graphEdges.filter((edge) => !doomed.has(edge.id));
  const graphNodes = state.graphNodes.map((entry) => entry.id === id ? { ...entry, data: { ...entry.data, inputCount: count } } : entry);
  useAppStore.setState({ graphNodes: deriveParentServerNodeIds(graphNodes, graphEdges), graphEdges });
  state.scheduleGraphSave();
  return true;
}

/**
 * Asks before a model (or lane) change that would leave a connected slot beyond what the new model takes; the edges beyond it
 * are then disconnected together with the change (`cutOverflowInputs`). True when nothing is in the way or the user agreed.
 */
export async function confirmModelInputOverflow(id: string, next: { provider?: string | null; model?: string | null }): Promise<boolean> {
  const state = useAppStore.getState();
  const node = state.graphNodes.find((entry) => entry.id === id);
  if (!node) return true;
  const max = nodeMaxImageInputs(state, node.data, next);
  const cutting = edgesBeyondSlots(state.graphEdges, id, max);
  return cutting.length === 0 || askConfirm(dropImageInputsDialog(droppedSlotsLabel(cutting)));
}

/**
 * After the user agreed (`confirmModelInputOverflow`) and the node's model is set: disconnects the edges beyond the slots the
 * node's model now takes and holds the stored count to that number. Nothing happens when nothing is beyond it.
 */
export function cutOverflowInputs(id: string): void {
  const state = useAppStore.getState();
  const node = state.graphNodes.find((entry) => entry.id === id);
  if (!node) return;
  const max = nodeMaxImageInputs(state, node.data);
  const doomed = new Set(edgesBeyondSlots(state.graphEdges, id, max).map((edge) => edge.id));
  const stored = node.data.inputCount;
  const lowerStored = typeof stored === "number" && stored > max;
  if (doomed.size === 0 && !lowerStored) return;
  const graphEdges = state.graphEdges.filter((edge) => !doomed.has(edge.id));
  // The stored count follows the model down; a cut that only removed edges leaves it where it was.
  const inputCount = Math.max(Math.min(typeof stored === "number" ? stored : 1, max), connectedSlots(graphEdges, id).at(-1) ?? 0, 1);
  const graphNodes = state.graphNodes.map((entry) => entry.id === id ? { ...entry, data: { ...entry.data, inputCount } } : entry);
  useAppStore.setState({ graphNodes: deriveParentServerNodeIds(graphNodes, graphEdges), graphEdges });
  state.scheduleGraphSave();
}
