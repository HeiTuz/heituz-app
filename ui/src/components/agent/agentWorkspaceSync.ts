import { isLocalPendingTurn } from "./agentLocalTurns";
import type { AgentRuntimeStatus, AgentWorkspacePayload } from "./agentTypes";

// When the screen asks the server again, and what it clears once a run has settled.

export const isBusy = (status: string | undefined) => status === "queued" || status === "running";

const POLL_BUSY_MS = 1500;
const POLL_IDLE_MS = 4000;

type PollInput = {
  /** A conversation is on screen (not the first screen of one that has not been started). */
  conversationOpen: boolean;
  /** That conversation has a request waiting or being made. */
  busy: boolean;
  runtimeStatus: AgentRuntimeStatus;
  /** The first load failed: the screen shows its own "try again". */
  bootFailed: boolean;
};

/**
 * How often the server is asked again, or null for not at all. A conversation on screen is followed. The first screen of
 * a new conversation has nothing to follow, but once the server stopped answering it is asked until it answers again:
 * otherwise "getting ready" would stay there, with sending blocked, until the user opened some other conversation.
 */
export function pollIntervalOf({ conversationOpen, busy, runtimeStatus, bootFailed }: PollInput): number | null {
  if (conversationOpen) return busy ? POLL_BUSY_MS : POLL_IDLE_MS;
  return runtimeStatus === "reconnecting" && !bootFailed ? POLL_IDLE_MS : null;
}

/** Local "thinking" bubbles stay through planner replies and go once the conversation's run has settled. */
export function withoutSettledPendingTurns(current: AgentWorkspacePayload): AgentWorkspacePayload {
  let changed = false;
  const turnsBySession = { ...current.turnsBySession };
  for (const [sessionId, turns] of Object.entries(turnsBySession)) {
    if (!turns.some(isLocalPendingTurn) || isBusy(current.runSummaryBySession[sessionId]?.status)) continue;
    turnsBySession[sessionId] = turns.filter((turn) => !isLocalPendingTurn(turn));
    changed = true;
  }
  return changed ? { ...current, turnsBySession } : current;
}
