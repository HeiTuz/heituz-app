import { imgSlotOf } from "../../../shared/workflow/edgePorts";
import { videoMaxImages, type VideoImageRole } from "../../../shared/workflow/videoNode";
import { useAppStore, type ImageNodeData } from "../store/useAppStore";
import { t } from "../i18n";
import { slottedEdges, videoSlotCount } from "./grokVideoNode";

/** A video node may not be edited while its request is in flight. */
const locked = (status: string | undefined): boolean => status === "pending" || status === "reconciling";

/** Writes node settings as one undo step and saves the graph; settings are inputs of the node, never part of a result. */
export function setVideoNodeOption(id: string, patch: Partial<ImageNodeData>): boolean {
  const state = useAppStore.getState();
  const node = state.graphNodes.find((entry) => entry.id === id);
  if (!node || locked(node.data.status)) return false;
  state.recordGraphHistory("video-node-option");
  useAppStore.setState({ graphNodes: state.graphNodes.map((entry) => entry.id === id ? { ...entry, data: { ...entry.data, ...patch } } : entry) });
  state.scheduleGraphSave();
  return true;
}

/** Switching to a first-frame video needs room for exactly one image; the user disconnects the others first. */
export function setVideoNodeRole(id: string, role: VideoImageRole): boolean {
  const state = useAppStore.getState();
  const node = state.graphNodes.find((entry) => entry.id === id);
  if (!node) return false;
  if (role === "start" && slottedEdges(state.graphEdges, id).some(({ edge, slot }) => slot > 1 && imgSlotOf(edge.targetHandle) !== null)) {
    state.showToast(t("videoNode.toast.roleNeedsOne"), true);
    return false;
  }
  return setVideoNodeOption(id, { videoImageRole: role, ...(role === "start" ? { inputCount: 1 } : {}) });
}

/** How many reference sockets are drawn (1 up to the model's limit); never fewer than the highest connected socket. */
export function setVideoNodeImageCount(id: string, count: number): boolean {
  const state = useAppStore.getState();
  const node = state.graphNodes.find((entry) => entry.id === id);
  if (!node || !Number.isInteger(count) || count < 1 || count > videoMaxImages(node.data.videoImageRole === "reference" ? "reference" : "start")) return false;
  if (count < videoSlotCount({ ...node, data: { ...node.data, inputCount: 1 } }, state.graphEdges)) return false;
  return setVideoNodeOption(id, { inputCount: count });
}
