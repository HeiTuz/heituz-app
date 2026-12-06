import type { AgentLayoutMode } from "./agentTypes";

/**
 * Whether the viewer may stay open. It stands in for the result area, so it is done once the window has room for the area
 * itself; and it shows a result, so it is done when there is none left to show (the last one went to the trash). A viewer
 * left "open" with nothing to show would come back by itself, over the composer, when the next result arrived.
 */
export function viewerMayStayOpen(layout: AgentLayoutMode, hasResult: boolean): boolean {
  return layout === "single-pane" && hasResult;
}
