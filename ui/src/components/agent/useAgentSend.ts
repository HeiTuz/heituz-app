import { useRef, useState } from "react";
import { useGrokStatus } from "../../hooks/useGrokStatus";
import { useOAuthStatus } from "../../hooks/useOAuthStatus";
import { useI18n } from "../../i18n";
import { enqueueAgentTurn, updateAgentSession } from "../../lib/agentApi";
import { useAppStore } from "../../store/useAppStore";
import { attachAgentImageFiles } from "./agentAttachFiles";
import { startAgentConversation } from "./agentConversationStart";
import { conversationTitleFromRequest } from "./agentConversationTitle";
import { localPendingTurn, localUserTurn } from "./agentLocalTurns";
import { requestOptionsOf, requestSettingsOf, sendCheckFor, type AgentRequestOptions } from "./agentSendCheck";
import { confirmAgentSend } from "./agentSendConfirm";
import { videoAccountMissing } from "./agentSettingsModel";
import { appendTurns, withoutTurns } from "./agentWorkspaceState";
import type { useAgentSessionDraft } from "./useAgentSessionDraft";
import type { useAgentWorkspaceData } from "./useAgentWorkspaceData";
import type { AgentGenerationSettings } from "./agentTypes";

type Input = {
  data: ReturnType<typeof useAgentWorkspaceData>;
  drafts: ReturnType<typeof useAgentSessionDraft>;
  /** The settings of the conversation on screen, or what was chosen for the one not started yet. */
  settings: AgentGenerationSettings;
  /** The next request is the one that names the conversation on screen. */
  namesConversation: boolean;
  reportError: (error: unknown) => void;
};

/** Creates the conversation on screen when its first request or first photo needs it. */
function useConversationStart({ data, drafts, settings, reportError }: Input) {
  const { t } = useI18n();
  const startingRef = useRef(false);
  const [starting, setStarting] = useState(false);
  /** The conversation on screen, created now if it does not exist. Null while one is already being created. */
  const ensureSession = async (): Promise<string | null> => {
    if (data.selectedSessionId) return data.selectedSessionId;
    if (startingRef.current) return null;
    startingRef.current = true;
    setStarting(true);
    const applyCreated = data.applyMutationWorkspace();
    try {
      return await startAgentConversation({
        title: t("agent.newSession"),
        settings,
        // What was being written goes with the conversation it was written for.
        applyCreated: (payload) => { if (payload.selectedSessionId) drafts.adoptDraft(payload.selectedSessionId); applyCreated(payload); },
        applySettings: data.applyMutationWorkspace(),
        reportError,
      });
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };
  return { starting, ensureSession };
}

/** Puts a request into the conversation's queue, with the user's words and a "thinking" bubble shown until the server answers. */
function useEnqueue({ data, drafts, reportError }: Input) {
  const { t } = useI18n();
  /** `selects`: the answers may put this conversation on screen. False once the user has gone elsewhere while it was being created. */
  return (sessionId: string, text: string, options: AgentRequestOptions, nameFromRequest: boolean, selects: boolean) => {
    const createdAt = Date.now();
    const userTurn = localUserTurn(text, createdAt);
    const pendingTurn = localPendingTurn(t("agent.pending"), createdAt + 1);
    // Settle the user turn on the 202; the cleanup effect owns the pending turn.
    const applyResponse = data.applyMutationWorkspace(new Set([userTurn.id]), selects);
    // Taken at send time like applyResponse: the rename answers with this conversation selected, and it must not
    // pull the user back from one they picked while the request was on its way.
    const applyRename = data.applyMutationWorkspace(new Set(), selects);

    data.beginGeneration();
    data.setWorkspace((current) => appendTurns(current, sessionId, [userTurn, pendingTurn]));
    void enqueueAgentTurn(sessionId, text, options)
      .then((payload) => {
        applyResponse(payload.workspace);
        // A title is a convenience: when the rename fails the request itself still ran, so nothing is reported.
        if (nameFromRequest) void updateAgentSession(sessionId, { title: conversationTitleFromRequest(text) }).then(applyRename).catch(() => undefined);
      })
      .catch((error) => {
        // The request never reached the server: nothing of it stays in the conversation, and the words go back to be sent again.
        data.setWorkspace((current) => withoutTurns(current, sessionId, [userTurn.id, pendingTurn.id]));
        drafts.giveBackDraft(text, sessionId);
        reportError(error);
      })
      .finally(data.finishGeneration);
  };
}

/** Attaches photos to the conversation on screen, creating it first when the photo is the first thing in it. */
function useAttachFiles({ data, reportError }: Input, ready: boolean, ensureSession: () => Promise<string | null>) {
  const importLocalImageToHistory = useAppStore((s) => s.importLocalImageToHistory);
  return async (files: File[]): Promise<boolean> => {
    if (files.length === 0 || !ready) return false;
    const sentAt = data.sessionSelectionSeq.current;
    const applyWorkspace = data.applyMutationWorkspace();
    try {
      const sessionId = await ensureSession();
      if (!sessionId) return false;
      const attached = await attachAgentImageFiles({ sessionId, files, importLocalImageToHistory, applyWorkspace });
      // "Attached" is for the conversation on screen: after a switch the picture is on the one the user left.
      return attached && sentAt === data.sessionSelectionSeq.current;
    } catch (error) {
      reportError(error);
      return false;
    }
  };
}

/** Sending a request and attaching a photo, each creating the conversation first when it is the first thing in it. */
export function useAgentSend(input: Input) {
  const { data, drafts, settings, namesConversation, reportError } = input;
  const { t } = useI18n();
  // Video always runs on the Grok account, whichever account the conversation plans with.
  const videoMissing = videoAccountMissing(useOAuthStatus(), useGrokStatus());
  const showToast = useAppStore((s) => s.showToast);
  const { starting, ensureSession } = useConversationStart(input);
  const enqueue = useEnqueue(input);
  const sendReady = data.runtimeStatus !== "reconnecting" && !starting;
  const attachFiles = useAttachFiles(input, sendReady, ensureSession);

  /** Sends a confirmed request to the conversation on screen, creating it first if this is its first request. */
  const dispatch = async (text: string, options: AgentRequestOptions) => {
    if (data.selectedSessionId) return enqueue(data.selectedSessionId, text, options, namesConversation, true);
    const sentAt = data.sessionSelectionSeq.current;
    // Nothing exists on the server until now: the first request creates the conversation it is sent to.
    const sessionId = await ensureSession();
    if (!sessionId) return drafts.giveBackDraft(text);
    // Creating took a while, and the user may have opened another conversation meanwhile. The request still goes to the
    // one it was written for; its answers leave the screen where the user put it.
    enqueue(sessionId, text, options, true, sentAt === data.sessionSelectionSeq.current);
  };
  const sendMessage = (text: string) => {
    if (!sendReady) {
      showToast(t("agent.sessionNotReady"), true);
      return false;
    }
    const requestSettings = requestSettingsOf(text, settings);
    const check = sendCheckFor(text, requestSettings, videoMissing);
    // The composer was cleared when the request was accepted. Five pictures or more, and a video, are confirmed first;
    // a request that is not confirmed, or whose conversation could not start, gives the words back.
    void confirmAgentSend(check)
      .then((confirmed) => (confirmed ? dispatch(text, requestOptionsOf(requestSettings, check)) : drafts.giveBackDraft(text)))
      .catch((error) => {
        drafts.giveBackDraft(text);
        reportError(error);
      });
    return true;
  };
  return { sendReady, attachFiles, sendMessage };
}
