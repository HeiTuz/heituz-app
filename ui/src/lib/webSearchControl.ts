import { activeCapabilityOf, type CapabilitySelectionState } from "./capabilityFacts";
import { imageOptionSupport } from "./imageOptionSupport";

/**
 * Whether the web search control is shown for a selection. The lane's contract (the registry's `fields`) says the option
 * exists; the Grok lanes add a second condition from the server's capability list: their web search is a step inside the
 * image planner, so while the planner is off (`grokProvider.planner`, the default) the control lists no `webSearchEnabled` and
 * is hidden. This decides what is SHOWN only. A saved value is neither cleared nor dropped from the request (`imageRequestOptions`
 * still reads the lane contract), so a reopened graph keeps its plan hash; the server ignores the value.
 * A capability list that has not loaded yet counts as planner off, the default, so the control does not flash in.
 */
export function webSearchControlShown(state: CapabilitySelectionState): boolean {
  if (!imageOptionSupport(state.provider, state.imageModel ?? "").has("webSearchEnabled")) return false;
  if (state.provider !== "grok" && state.provider !== "grok-api") return true;
  return activeCapabilityOf(state)?.controls.advanced.includes("webSearchEnabled") === true;
}
