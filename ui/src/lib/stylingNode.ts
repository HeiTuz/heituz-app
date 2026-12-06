import {
  STYLING_SLOTS, composeStylingPrompt, isStylingNodeData, stylingOf, stylingSlotLocked, stylingSlotsOf,
  type Styling, type StylingGroup, type StylingSlot, type StylingSlots,
} from "../../../shared/workflow/styling";
import { referencePathsOf } from "../../../shared/workflow/referencePaths";
import { useAppStore } from "../store/useAppStore";
import { stylingSlotsData } from "./stylingModel";

interface StylingState { readonly styling: Styling; readonly slots: StylingSlots }
interface StylingChange { readonly styling?: Styling; readonly slots?: StylingSlots }

/**
 * The one write of a styling node: options and photos change together with `prompt`, which is composed from them in the same update
 * (never later by an effect), so the saved prompt is always the one the engine composes again. `edit` returns null to refuse.
 * One call is one history step.
 */
export function writeStyling(id: string, edit: (current: StylingState) => StylingChange | null, history = true): boolean {
  const state = useAppStore.getState();
  const node = state.graphNodes.find((entry) => entry.id === id);
  if (!node || !isStylingNodeData(node.data)) return false;
  const current = { styling: stylingOf(node.data.styling), slots: stylingSlotsOf(node.data.slots) };
  const change = edit(current);
  if (!change) return false;
  const styling = change.styling ?? current.styling;
  // The prompt is composed from the node's data as it is stored (`{ referencePaths }` per slot), the same form the engine reads.
  const slots = stylingSlotsData(change.slots ?? current.slots);
  if (history) state.recordGraphHistory("styling");
  useAppStore.setState({ graphNodes: useAppStore.getState().graphNodes.map((entry) => entry.id === id
    ? { ...entry, data: { ...entry.data, styling, slots, prompt: composeStylingPrompt(styling, slots) } } : entry) });
  useAppStore.getState().scheduleGraphSave();
  return true;
}

export type StylingFieldPath = readonly [group: StylingGroup, field: string] | "freePrompt" | "freePromptRefined";

/** Sets one option (or a free-text field); an unknown value is cleaned to "unspecified" by `stylingOf`. `history` is false for the keystrokes after the first of one edit. */
export function setStylingField(id: string, path: StylingFieldPath, value: string, history = true): boolean {
  return writeStyling(id, ({ styling }) => {
    // The refined sentence belongs to the free text it came from: editing the text drops it.
    const next = typeof path === "string" ? { ...styling, [path]: value, ...(path === "freePrompt" ? { freePromptRefined: "" } : {}) } : { ...styling, [path[0]]: { ...styling[path[0]], [path[1]]: value } };
    return { styling: stylingOf(next) };
  }, history);
}

export type SlotPhotoResult = "ok" | "locked" | "duplicate" | "invalid" | "missing";

/** Puts 1..6 library photos in a slot (replacing what it held), or empties it with null. A locked slot takes none, and a photo another slot holds is refused. */
export function setSlotPhotos(id: string, slot: StylingSlot, paths: readonly string[] | null): SlotPhotoResult {
  let result: SlotPhotoResult = "missing";
  writeStyling(id, ({ slots }) => {
    const next: Partial<Record<StylingSlot, readonly string[]>> = { ...slots };
    if (paths === null) { delete next[slot]; result = "ok"; return { slots: next }; }
    const valid = referencePathsOf([...new Set(paths)]);
    if (!valid) { result = "invalid"; return null; }
    if (stylingSlotLocked(slots, slot)) { result = "locked"; return null; }
    if (STYLING_SLOTS.some((other) => other !== slot && slots[other]?.some((path) => valid.includes(path)))) { result = "duplicate"; return null; }
    next[slot] = valid;
    result = "ok";
    return { slots: next };
  });
  return result;
}

/** Writes the prompt again from the options and photos (after the sentence table changed), one history step. */
export const resyncStylingPrompt = (id: string): boolean => writeStyling(id, () => ({}));

/** Sets how many images the fed image node makes; the same guard as its own count picker (nothing while a run is going). */
export function setNodeCount(id: string, n: number): boolean {
  const state = useAppStore.getState();
  const node = state.graphNodes.find((entry) => entry.id === id);
  if (!node || !Number.isInteger(n) || n < 1 || state.nodeRunPlan || state.nodeBatchRunning || node.data.status === "pending" || node.data.status === "reconciling") return false;
  state.recordGraphHistory("node-count");
  useAppStore.setState({ graphNodes: useAppStore.getState().graphNodes.map((entry) => entry.id === id ? { ...entry, data: { ...entry.data, n } } : entry) });
  useAppStore.getState().scheduleGraphSave();
  return true;
}
