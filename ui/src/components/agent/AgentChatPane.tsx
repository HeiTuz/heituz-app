import { useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { useOAuthStatus } from "../../hooks/useOAuthStatus";
import { useGrokStatus } from "../../hooks/useGrokStatus";
import { AgentChatHeader } from "./AgentChatHeader";
import { AgentComposer, AgentComposerLocked } from "./AgentComposer";
import { AgentMessageList } from "./AgentMessageList";
import type { AgentResultCardActions } from "./AgentResultCard";
import { AgentSettingsPopover } from "./AgentSettingsPopover";
import { ACCOUNT_NAME, agentAccountMissing, agentAccountOf, videoAccountMissing } from "./agentSettingsModel";
import type { AgentRunProgress } from "./agentRunProgress";
import type { AgentGenerationSettings, AgentImageHandle, AgentQueueItem, AgentTurn } from "./agentTypes";

type Props = {
  /** The conversation's name, or the words for one that has not been started. */
  title: string;
  draft: string;
  onDraftChange: (draft: string) => void;
  /** Adds text from outside (an example) to what is written in the conversation on screen when it arrives. */
  onDraftAppend: (text: string) => void;
  /** Why nothing can be sent right now (the screen is still loading, a conversation is being created), or null. */
  sendBlockedReason: string | null;
  turns: AgentTurn[];
  /** The server's queue for this conversation: the conversation shows what is being made, what waits and what failed. */
  queueItems: readonly AgentQueueItem[];
  imagesById: Record<string, AgentImageHandle>;
  /** The result the result area (or the viewer) is showing. */
  viewedImageId: string | null;
  /** The picture the assistant edits next. */
  editTargetId: string | null;
  runProgress: AgentRunProgress | null;
  settings: AgentGenerationSettings;
  onSettingsChange: (patch: Partial<AgentGenerationSettings>) => void;
  settingsPresentation: "popover" | "sheet";
  newConversationDisabled: boolean;
  onOpenSessions: () => void;
  onNewConversation: () => void;
  /** Resolves to whether a picture is now on the conversation the user is looking at. */
  onAttachFiles: (files: File[]) => Promise<boolean>;
  /** Looking at a result. It never changes which picture the assistant edits. */
  onImageView: (imageId: string) => void;
  /** The buttons under a result in the conversation; null where the result area beside it holds them. */
  resultActions: AgentResultCardActions | null;
  onSend: (text: string) => boolean;
  /** Takes a request out of the queue: the one being made ("stop") or one that waits ("cancel"). */
  onCancelItem: (itemId: string) => void;
  /** Queues a failed or stopped request again. */
  onRetryItem: (itemId: string) => void;
};

export function AgentChatPane({
  title, draft, onDraftChange, onDraftAppend, sendBlockedReason, turns, queueItems, imagesById, viewedImageId, editTargetId, runProgress, settings, onSettingsChange,
  settingsPresentation, newConversationDisabled, onOpenSessions, onNewConversation, onAttachFiles, onImageView, resultActions, onSend, onCancelItem, onRetryItem,
}: Props) {
  const { t } = useI18n();
  const oauth = useOAuthStatus();
  const grok = useGrokStatus();
  const accountMissing = agentAccountMissing(settings.provider, oauth, grok);
  const accountName = ACCOUNT_NAME[agentAccountOf(settings.provider)];
  const [settingsOpen, setSettingsOpen] = useState(false);
  const gearRef = useRef<HTMLButtonElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  // An example only fills the composer: sending stays the user's step, and what they were writing is kept. The photo
  // example arrives after its photo, which may have created the conversation: the text goes to the one on screen then.
  const pickExample = (text: string) => {
    onDraftAppend(text);
    setFocusRequest((value) => value + 1);
  };

  return (
    <section className="agent-chat" aria-label={t("agent.chat")}>
      <AgentChatHeader
        title={title}
        settingsOpen={settingsOpen}
        settingsButtonRef={gearRef}
        newConversationDisabled={newConversationDisabled}
        onOpenSessions={onOpenSessions}
        onNewConversation={onNewConversation}
        onToggleSettings={() => setSettingsOpen((open) => !open)}
      />
      <AgentSettingsPopover open={settingsOpen} presentation={settingsPresentation} anchorRef={gearRef} settings={settings} onChange={onSettingsChange} onClose={() => setSettingsOpen(false)} />
      {accountMissing ? <p className="agent-account-banner" role="status">{t("agent.accountBanner", { account: accountName })}</p> : null}
      <AgentMessageList
        turns={turns} queueItems={queueItems} runProgress={runProgress} imagesById={imagesById} viewedImageId={viewedImageId} editTargetId={editTargetId}
        onImageView={onImageView} resultActions={resultActions} onCancelItem={onCancelItem} onRetryItem={onRetryItem}
        videoAccountMissing={videoAccountMissing(oauth, grok)} attachReady={!sendBlockedReason} examplesLocked={accountMissing}
        onPickExample={pickExample} onAttachFiles={onAttachFiles}
      />
      {accountMissing
        ? <AgentComposerLocked accountName={accountName} />
        : <AgentComposer draft={draft} onDraftChange={onDraftChange} sendBlockedReason={sendBlockedReason} settings={settings} onSettingsChange={onSettingsChange} focusRequest={focusRequest} onAttachFiles={onAttachFiles} onSend={onSend} />}
    </section>
  );
}
