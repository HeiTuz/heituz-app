import { useCallback, useRef, useState } from "react";
import { emptyWorkspace, mergeWorkspaceWithLocalTurns, withSelectionKept } from "./agentWorkspaceState";
import type { AgentWorkspacePayload } from "./agentTypes";

/** How a loaded answer is applied: in place of what is there, merged with the local turns, or merged without moving the screen. */
export type AgentLoadMode = "replace" | "merge" | "keep";

/** An answer merged into what is on screen: the local optimistic turns stay, and with `keepSelection` so does where the user is. */
function mergedWorkspace(current: AgentWorkspacePayload, payload: AgentWorkspacePayload, settledLocalIds: Set<string>, keepSelection: boolean): AgentWorkspacePayload {
  const normalized = { ...emptyWorkspace(), ...payload };
  const merged = mergeWorkspaceWithLocalTurns(current, normalized, settledLocalIds);
  return keepSelection ? withSelectionKept(current, merged) : merged;
}

/**
 * The conversations as the server last sent them and which one is on screen, with the one rule every answer follows: an
 * answer may put its conversation on screen only if the user has not chosen another place since the request was sent.
 */
export function useAgentWorkspaceResponses() {
  const requestSeq = useRef(0);
  const selectionSeq = useRef(0);
  /** Loads the user asked for (the first one, opening a conversation) that have not answered yet. */
  const loadsInFlight = useRef(0);
  const [workspace, setWorkspace] = useState<AgentWorkspacePayload>(() => emptyWorkspace());
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);

  const applyMerged = useCallback((payload: AgentWorkspacePayload, settledLocalIds: Set<string>, keepSelection: boolean) => {
    setWorkspace((current) => mergedWorkspace(current, payload, settledLocalIds, keepSelection));
    if (!keepSelection) setSelectedSessionId(payload.selectedSessionId ?? null);
  }, []);

  /**
   * The handler for one request's answer, taken when the request is sent. The answer selects its conversation only when
   * the request was about the one on screen (`selects`), the user has not moved since, and no conversation is being
   * opened: an answer about the conversation being left must not win over the one the user asked for.
   */
  const applyMutationWorkspace = useCallback((settledLocalIds = new Set<string>(), selects = true) => {
    const sentAt = selectionSeq.current;
    return (payload: AgentWorkspacePayload) => {
      const keepSelection = !selects || sentAt !== selectionSeq.current || loadsInFlight.current > 0;
      if (!keepSelection) requestSeq.current += 1;
      applyMerged(payload, settledLocalIds, keepSelection);
    };
  }, [applyMerged]);

  /** Applies a load or a poll. If the user moved while it was on its way, the data is taken but the screen stays where they put it. */
  const applyLoaded = useCallback((loaded: AgentWorkspacePayload, sentAt: number, mode: AgentLoadMode) => {
    const moved = mode === "keep" || sentAt !== selectionSeq.current;
    if (mode === "replace" && !moved) {
      setWorkspace({ ...emptyWorkspace(), ...loaded });
      setSelectedSessionId(loaded.selectedSessionId ?? null);
      return;
    }
    // A poll must keep the local optimistic turns (the pending bubble) alive; a full replace would wipe them.
    applyMerged(loaded, new Set(), moved);
  }, [applyMerged]);

  /** The user chose the first screen of a new conversation: answers still on their way for the place they left no longer move the screen. */
  const selectNewConversation = useCallback(() => {
    selectionSeq.current += 1;
    setSelectedSessionId(null);
    setWorkspace((current) => ({ ...current, selectedSessionId: null, currentImageId: null }));
  }, []);

  return { workspace, setWorkspace, selectedSessionId, requestSeq, selectionSeq, loadsInFlight, applyMutationWorkspace, applyLoaded, selectNewConversation };
}
