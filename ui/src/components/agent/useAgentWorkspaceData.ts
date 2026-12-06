import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { getAgentWorkspace } from "../../lib/agentApi";
import { useAppStore } from "../../store/useAppStore";
import { agentScreenMemory, bootTargetOf, viewOf } from "./agentScreenMemory";
import { historyItemFromAgentImage } from "./agentWorkspaceState";
import { isBusy, pollIntervalOf, withoutSettledPendingTurns } from "./agentWorkspaceSync";
import { useAgentWorkspaceResponses, type AgentLoadMode } from "./useAgentWorkspaceResponses";
import type { AgentImageHandle, AgentRuntimeStatus, AgentWorkspacePayload } from "./agentTypes";

/** New results go to the library. What the other screens are showing is theirs: nothing is selected for them. */
function useNewResultsToLibrary(imagesById: AgentWorkspacePayload["imagesById"]) {
  const addHistoryItem = useAppStore((s) => s.addHistoryItem);
  const known = useRef<Set<string> | null>(null);
  /** Results that already existed are in the library already; only what arrives after the first answer is added to it. */
  const markExisting = useCallback((loaded: AgentWorkspacePayload) => { known.current ??= new Set(Object.keys(loaded.imagesById)); }, []);
  useEffect(() => {
    const seen = known.current;
    if (!seen) return;
    const fresh = Object.values(imagesById).filter((handle): handle is AgentImageHandle => !!handle && !seen.has(handle.id));
    for (const handle of fresh) {
      seen.add(handle.id);
      addHistoryItem(historyItemFromAgentImage(handle));
    }
  }, [imagesById, addHistoryItem]);
  return markExisting;
}

/** The count of requests on their way to the server, and the "thinking" bubbles that are cleared once their run settled. */
function useGenerationBridge(responses: { workspace: AgentWorkspacePayload; setWorkspace: Dispatch<SetStateAction<AgentWorkspacePayload>> }, setRuntimeStatus: (status: AgentRuntimeStatus) => void) {
  const { workspace, setWorkspace } = responses;
  const pending = useRef(0);
  useEffect(() => {
    setWorkspace((current) => (pending.current > 0 ? current : withoutSettledPendingTurns(current)));
  }, [workspace.turnsBySession, workspace.runSummaryBySession, setWorkspace]);
  const beginGeneration = useCallback(() => {
    pending.current += 1;
    setRuntimeStatus("generating");
  }, [setRuntimeStatus]);
  const finishGeneration = useCallback(() => {
    pending.current = Math.max(0, pending.current - 1);
    if (pending.current === 0) setRuntimeStatus("ready");
  }, [setRuntimeStatus]);
  return { beginGeneration, finishGeneration };
}

/** Calls `tick` every `interval` ms (not at all for null). The timer starts over when `restartKey` changes. */
function usePolling(interval: number | null, restartKey: string, tick: () => void) {
  const latest = useRef(tick);
  latest.current = tick;
  useEffect(() => {
    if (interval === null) return;
    const timer = window.setInterval(() => latest.current(), interval);
    return () => window.clearInterval(timer);
  }, [interval, restartKey]);
}

type Responses = ReturnType<typeof useAgentWorkspaceResponses>;

/** Reading the conversations from the server: the first load, a load the user asked for, and the state both leave behind. */
function useWorkspaceLoading(responses: Responses, describeError: (error: unknown) => string) {
  const { requestSeq, selectionSeq, loadsInFlight, applyLoaded } = responses;
  const loadedOnce = useRef(false);
  const [runtimeStatus, setRuntimeStatus] = useState<AgentRuntimeStatus>("reconnecting");
  const [bootError, setBootError] = useState<string | null>(null);
  const markExisting = useNewResultsToLibrary(responses.workspace.imagesById);

  const fetchWorkspace = useCallback(async (preferredId: string | null, mode: AgentLoadMode) => {
    const sent = ++requestSeq.current;
    const sentAt = selectionSeq.current;
    const loaded = await getAgentWorkspace(preferredId);
    if (sent !== requestSeq.current) return;
    markExisting(loaded);
    loadedOnce.current = true;
    applyLoaded(loaded, sentAt, mode);
    setRuntimeStatus("ready");
  }, [applyLoaded, markExisting, requestSeq, selectionSeq]);

  /** A load the user asked for. While it is on its way the poll stands back, so its answer is the one that is applied. */
  const loadWorkspace = useCallback(async (preferredId: string | null, mode: AgentLoadMode = "replace") => {
    loadsInFlight.current += 1;
    setRuntimeStatus("reconnecting");
    setBootError(null);
    try {
      await fetchWorkspace(preferredId, mode);
    } finally {
      loadsInFlight.current -= 1;
    }
  }, [fetchWorkspace, loadsInFlight]);

  /** Opens where the user left the screen (see agentScreenMemory), or the server's newest conversation the first time. */
  const boot = useCallback(() => {
    const target = bootTargetOf(agentScreenMemory.view);
    void loadWorkspace(target.preferredId, target.keepNewConversation ? "keep" : "replace").catch((error) => {
      setBootError(describeError(error));
      setRuntimeStatus("reconnecting");
    });
  }, [describeError, loadWorkspace]);

  return { loadedOnce, runtimeStatus, setRuntimeStatus, bootError, fetchWorkspace, loadWorkspace, boot };
}

/**
 * The conversations as the server has them, and which one is on screen. `selectedSessionId` is null for a conversation
 * that has not been started: nothing is created on the server until its first request.
 */
export function useAgentWorkspaceData(describeError: (error: unknown) => string) {
  const responses = useAgentWorkspaceResponses();
  const { workspace, selectedSessionId, selectionSeq, loadsInFlight } = responses;
  const { loadedOnce, runtimeStatus, setRuntimeStatus, bootError, fetchWorkspace, loadWorkspace, boot } = useWorkspaceLoading(responses, describeError);
  const generation = useGenerationBridge(responses, setRuntimeStatus);
  const bootstrapped = useRef(false);

  useEffect(() => {
    if (bootstrapped.current) return;
    bootstrapped.current = true;
    boot();
  }, [boot]);

  useEffect(() => {
    if (loadedOnce.current) agentScreenMemory.view = viewOf(selectedSessionId);
  }, [loadedOnce, selectedSessionId, runtimeStatus]);

  const selectedRunSummary = selectedSessionId ? workspace.runSummaryBySession[selectedSessionId] : undefined;
  const pollInterval = pollIntervalOf({
    conversationOpen: selectedSessionId !== null, busy: isBusy(selectedRunSummary?.status), runtimeStatus, bootFailed: bootError !== null,
  });
  usePolling(pollInterval, `${selectedSessionId}:${selectedRunSummary?.queuedCount}:${selectedRunSummary?.runningCount}`, () => {
    if (loadsInFlight.current > 0) return;
    // With no conversation on screen the answer is only taken: the server names its newest one, which is not where the user is.
    void fetchWorkspace(selectedSessionId, selectedSessionId ? "merge" : "keep").catch(() => setRuntimeStatus("reconnecting"));
  });

  /** Opens a conversation that exists. Answers still on their way for the one left behind no longer move the screen. */
  const openSession = useCallback((id: string) => {
    selectionSeq.current += 1;
    return loadWorkspace(id);
  }, [loadWorkspace, selectionSeq]);

  return {
    workspace, setWorkspace: responses.setWorkspace, selectedSessionId, selectedRunSummary, runtimeStatus, bootError,
    sessionSelectionSeq: selectionSeq, boot, applyMutationWorkspace: responses.applyMutationWorkspace, openSession,
    /** Shows the first screen again. The conversation itself is created by its first request. */
    openNewConversation: responses.selectNewConversation,
    ...generation,
  };
}
