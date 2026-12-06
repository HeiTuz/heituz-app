import type { AgentLayoutMode } from "../components/agent/agentTypes";

/** Below this window width there is no room for results beside the conversation. */
export const AGENT_TWO_PANE_MIN_WIDTH = 1100;

export function resolveAgentLayout(input: { width: number }): AgentLayoutMode {
  return input.width >= AGENT_TWO_PANE_MIN_WIDTH ? "two-pane" : "single-pane";
}
