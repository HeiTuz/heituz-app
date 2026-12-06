import { useAppStore, type ImageNodeData } from "../store/useAppStore";
import { splitInFlight, splitStateOf } from "./splitNode";

/**
 * Writes a split node's settings as one undo step and saves the graph. Settings are inputs of the node, never part of a result, so a
 * node that has a result keeps it (the result says which settings it was made with). A node may not be edited while its request is open.
 */
export function setSplitNodeOption(id: string, patch: Partial<ImageNodeData>): boolean {
  const state = useAppStore.getState();
  const node = state.graphNodes.find((entry) => entry.id === id);
  if (!node || splitInFlight(splitStateOf(node.data)) || node.data.status === "pending") return false;
  state.recordGraphHistory("split-node-option");
  useAppStore.setState({ graphNodes: state.graphNodes.map((entry) => entry.id === id ? { ...entry, data: { ...entry.data, ...patch } } : entry) });
  state.scheduleGraphSave();
  return true;
}
