import { useCallback } from "react";
import "../../styles/ui-agent.css";
import { useI18n } from "../../i18n";
import { agentErrorText, cancelAgentQueueItem, retryAgentQueueItem } from "../../lib/agentApi";
import { useAppStore } from "../../store/useAppStore";
import { useAgentWorkspaceLayout } from "../../hooks/useAgentWorkspaceLayout";
import { useIsMobile } from "../../hooks/useIsMobile";
import { AgentChatPane } from "./AgentChatPane";
import { AgentResultActions } from "./AgentResultActions";
import type { AgentResultCardActions } from "./AgentResultCard";
import { AgentResultViewer } from "./AgentResultViewer";
import { AgentSessionDrawer } from "./AgentSessionDrawer";
import { AgentStagePane } from "./AgentStagePane";
import { shouldNameConversation } from "./agentConversationTitle";
import { isLocalPendingTurn } from "./agentLocalTurns";
import { deriveAgentRunProgress } from "./agentRunProgress";
import { useAgentConversations } from "./useAgentConversations";
import { useAgentRemovedResults } from "./useAgentRemovedResults";
import { useAgentResultView } from "./useAgentResultView";
import { useAgentSend } from "./useAgentSend";
import { useAgentSessionDraft } from "./useAgentSessionDraft";
import { useAgentWorkspaceData } from "./useAgentWorkspaceData";
import type { AgentImageHandle, AgentLayoutMode } from "./agentTypes";

/** The conversation on screen as the panes draw it: its turns, its queue, its results without the ones sent to the trash. */
function useShownConversation(data: ReturnType<typeof useAgentWorkspaceData>) {
  const { workspace, selectedSessionId, selectedRunSummary } = data;
  const { isRemoved, markRemoved, anyRemoved } = useAgentRemovedResults();
  // A result moved to the trash from here is no longer one of the conversation's results.
  const imagesById = anyRemoved
    ? Object.fromEntries(Object.entries(workspace.imagesById).filter(([, image]) => !isRemoved(image)))
    : workspace.imagesById;
  const images = selectedSessionId
    ? (workspace.imageIdsBySession[selectedSessionId] ?? []).map((imageId) => imagesById[imageId]).filter((image): image is AgentImageHandle => !!image)
    : [];
  const turns = selectedSessionId ? workspace.turnsBySession[selectedSessionId] ?? [] : [];
  const displayTurns = turns.filter((turn) => !isLocalPendingTurn(turn));
  const queueItems = selectedSessionId ? workspace.queueBySession[selectedSessionId] ?? [] : [];
  const runProgress = deriveAgentRunProgress({ turns, queueItems, runSummary: selectedRunSummary, localPendingCount: turns.length - displayTurns.length });
  return { imagesById, images, turns, displayTurns, queueItems, runProgress, markRemoved };
}

/** The first load failed: what the server said, and the way to try again. */
function AgentBootError({ layoutMode, message, onRetry }: { layoutMode: AgentLayoutMode; message: string; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <main className="agent-workspace agent-workspace--boot-error" data-layout={layoutMode} aria-label={t("agent.workspace")}>
      <section className="agent-workspace__boot-error" role="alert">
        <strong>{t("agent.bootFailed")}</strong>
        <span title={message}>{message}</span>
        <button type="button" onClick={onRetry}>{t("agent.bootRetry")}</button>
      </section>
    </main>
  );
}

/** The two things the conversation's cards do to a request: take it out of the queue, and put it back in. */
function useQueueActions(data: ReturnType<typeof useAgentWorkspaceData>, reportError: (error: unknown) => void) {
  /** "Stop" on the progress card and "cancel" on a request that waits: both take the request out of the queue. */
  const cancelItem = (itemId: string) => void cancelAgentQueueItem(itemId).then(data.applyMutationWorkspace()).catch(reportError);
  /** "Try again" on the latest request, failed or stopped: the same request goes back into the queue. */
  const retryItem = (itemId: string) => void retryAgentQueueItem(itemId).then(data.applyMutationWorkspace()).catch(reportError);
  return { cancelItem, retryItem };
}

export function AgentWorkspace() {
  const { t } = useI18n();
  const layoutMode = useAgentWorkspaceLayout();
  // The phone layout (the tab bar along the bottom edge) is the app's own; this screen only puts its settings in a sheet there.
  const phone = useIsMobile();
  const showToast = useAppStore((s) => s.showToast);
  const errorMessage = useCallback((error: unknown) => agentErrorText(error, t), [t]);
  const data = useAgentWorkspaceData(errorMessage);
  const reportError = useCallback((error: unknown) => {
    showToast(t("agent.workspaceActionFailed", { reason: errorMessage(error) }), true);
  }, [errorMessage, showToast, t]);
  const { workspace, selectedSessionId } = data;
  const drafts = useAgentSessionDraft(selectedSessionId);
  const conversations = useAgentConversations({ data, reportError });
  const shown = useShownConversation(data);
  const view = useAgentResultView({ data, layoutMode, images: shown.images, reportError });
  const send = useAgentSend({
    data, drafts, settings: conversations.settings, reportError,
    // The first request names the conversation, unless it was already given a name of its own.
    namesConversation: shouldNameConversation(shown.turns, conversations.selectedSession?.title ?? ""),
  });
  const { cancelItem, retryItem } = useQueueActions(data, reportError);
  if (data.bootError) return <AgentBootError layoutMode={layoutMode} message={data.bootError} onRetry={data.boot} />;

  const stageProps = { image: view.viewedImage, images: shown.images, editTargetId: workspace.currentImageId, onView: view.viewImage, onEditThis: view.setEditTarget, onRemoved: shown.markRemoved };
  // Without the result area, a result's buttons stand under it in the conversation.
  const resultActions: AgentResultCardActions | null = layoutMode === "single-pane"
    ? (image, isEditTarget) => <AgentResultActions compact image={image} isEditTarget={isEditTarget} onEditThis={view.setEditTarget} onRemoved={shown.markRemoved} />
    : null;
  return (
    <main className={`agent-workspace agent-workspace--${layoutMode}`} data-layout={layoutMode} aria-label={t("agent.workspace")}>
      <AgentChatPane
        title={conversations.selectedSession?.title ?? t("agent.newSession")}
        draft={drafts.draft} onDraftChange={drafts.setDraft} onDraftAppend={drafts.appendDraft}
        sendBlockedReason={send.sendReady ? null : t("agent.sessionNotReady")}
        turns={shown.displayTurns} queueItems={shown.queueItems} imagesById={shown.imagesById} viewedImageId={view.viewedImage?.id ?? null}
        editTargetId={workspace.currentImageId} runProgress={shown.runProgress}
        settings={conversations.settings} onSettingsChange={conversations.updateSettings}
        settingsPresentation={phone ? "sheet" : "popover"} newConversationDisabled={selectedSessionId === null}
        onOpenSessions={conversations.openDrawer} onNewConversation={conversations.startNew}
        onAttachFiles={send.attachFiles} onImageView={view.viewImage} resultActions={resultActions} onSend={send.sendMessage}
        onCancelItem={cancelItem} onRetryItem={retryItem}
      />
      {layoutMode === "two-pane" ? <AgentStagePane {...stageProps} /> : null}
      <AgentSessionDrawer open={conversations.drawerOpen} sessions={workspace.sessions} selectedId={selectedSessionId} imagesById={shown.imagesById} runSummaryBySession={workspace.runSummaryBySession} onClose={conversations.closeDrawer} onCreate={conversations.startNew} onSelect={conversations.select} onRename={conversations.rename} onDelete={conversations.remove} />
      {layoutMode === "single-pane" ? <AgentResultViewer open={view.viewerOpen} {...stageProps} onEditThis={view.editFromViewer} onClose={view.closeViewer} /> : null}
    </main>
  );
}
