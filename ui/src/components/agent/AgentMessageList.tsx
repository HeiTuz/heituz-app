import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useI18n } from "../../i18n";
import { AgentFailureCard } from "./AgentFailureCard";
import { AgentFirstRun } from "./AgentFirstRun";
import { AgentMessage } from "./AgentMessage";
import { AgentProgressCard } from "./AgentProgressCard";
import { AgentRunGroup } from "./AgentRunGroup";
import { buildAgentThread, type AgentThreadEntry } from "./agentThread";
import type { AgentResultCardActions } from "./AgentResultCard";
import type { AgentRunProgress } from "./agentRunProgress";
import type { AgentImageHandle, AgentQueueItem, AgentTurn } from "./agentTypes";

type Props = {
  turns: AgentTurn[];
  /** What the server's queue holds for this conversation: which request is being made, waits, failed or was stopped. */
  queueItems: readonly AgentQueueItem[];
  runProgress: AgentRunProgress | null;
  imagesById: Record<string, AgentImageHandle>;
  /** The result the result area (or the viewer) is showing; its thumbnails are marked. */
  viewedImageId: string | null;
  /** The picture the assistant edits next. */
  editTargetId: string | null;
  /** A thumbnail was pressed: look at that result. It never changes which picture the assistant edits. */
  onImageView: (imageId: string) => void;
  /** The buttons under a reply's result. Null where the result area beside the conversation holds them. */
  resultActions?: AgentResultCardActions | null | undefined;
  onCancelItem: (itemId: string) => void;
  onRetryItem: (itemId: string) => void;
  videoAccountMissing: boolean;
  attachReady: boolean;
  /** Nothing can be sent (no account): an example would fill a composer that is not there. */
  examplesLocked?: boolean;
  onPickExample: (text: string) => void;
  onAttachFiles: (files: File[]) => Promise<boolean>;
};

/**
 * Whether the list keeps to the newest message after its length changed. An empty conversation always does: nothing is
 * scrolled away in it, and its hidden log fires no scroll event that would clear "the reader scrolled up" from the last one.
 */
export function followsLatestMessage(entryCount: number, wasNearBottom: boolean): boolean {
  return entryCount === 0 || wasNearBottom;
}

/** Within this distance of the end, the reader counts as following the conversation. */
const FOLLOW_DISTANCE = 120;

/**
 * Whether the reader is still following the conversation after a scroll event. The event of the list's own scroll to the
 * end arrives a frame later, and by then an entry may have grown (a picture arrived): measured at that moment the end
 * looks far away although the reader never moved. So a scroll event at the position the list itself set says nothing;
 * only a position the reader chose is measured.
 */
export function followsAfterScroll(
  wasFollowing: boolean,
  position: { scrollTop: number; scrollHeight: number; clientHeight: number },
  pinnedTop: number | null,
): boolean {
  if (pinnedTop !== null && position.scrollTop === pinnedTop) return wasFollowing;
  return position.scrollHeight - position.scrollTop - position.clientHeight <= FOLLOW_DISTANCE;
}

type EntryProps = Pick<Props, "runProgress" | "imagesById" | "viewedImageId" | "editTargetId" | "onImageView" | "resultActions" | "onCancelItem" | "onRetryItem"> & { entry: AgentThreadEntry };

function ThreadEntry({ entry, runProgress, onCancelItem, onRetryItem, resultActions, ...shown }: EntryProps) {
  switch (entry.kind) {
    case "user":
      return <AgentMessage turn={entry.turn} note={entry.note} onCancelItem={onCancelItem} onRetryItem={onRetryItem} {...shown} />;
    case "reply":
      return <AgentRunGroup turns={entry.turns} resultActions={resultActions} {...shown} />;
    case "progress": {
      const { itemId } = entry;
      return <AgentProgressCard progress={runProgress} onCancel={itemId ? () => onCancelItem(itemId) : undefined} />;
    }
    case "failure": {
      const { retryItemId } = entry;
      return <AgentFailureCard item={entry.item} text={entry.text} onRetry={retryItemId ? () => onRetryItem(retryItemId) : undefined} />;
    }
  }
}

/**
 * An entry can grow after the list was scrolled to its end: a result shown large takes its height when the picture
 * arrives, a failure's details are opened. A reader who was following the conversation would be left looking at the top
 * of the newest entry, with its buttons out of view, so `onGrow` puts the list back at its end while they follow.
 */
function useEntryGrowth(listRef: RefObject<HTMLDivElement | null>, entries: readonly AgentThreadEntry[], onGrow: (el: HTMLDivElement) => void) {
  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => onGrow(el));
    for (const entry of el.children) observer.observe(entry);
    return () => observer.disconnect();
  }, [listRef, entries, onGrow]);
}

/**
 * Keeps the list at its newest entry while the reader is there, and offers the way back once they have scrolled up.
 */
function useFollowLatest(entries: readonly AgentThreadEntry[]) {
  const entryCount = entries.length;
  const listRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  // Where the list last put itself, so its own scroll events are told from the reader's.
  const pinnedTopRef = useRef<number | null>(null);
  const [showJump, setShowJump] = useState(false);

  const pinToLatest = useCallback((el: HTMLDivElement) => {
    el.scrollTop = el.scrollHeight;
    pinnedTopRef.current = el.scrollTop;
  }, []);
  const pinWhileFollowing = useCallback((el: HTMLDivElement) => { if (nearBottomRef.current) pinToLatest(el); }, [pinToLatest]);

  const onScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    nearBottomRef.current = followsAfterScroll(nearBottomRef.current, el, pinnedTopRef.current);
    if (nearBottomRef.current) setShowJump(false);
  }, []);

  const jumpToLatest = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    nearBottomRef.current = true;
    setShowJump(false);
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const follow = followsLatestMessage(entryCount, nearBottomRef.current);
    nearBottomRef.current = follow;
    if (follow) pinToLatest(el);
    setShowJump(!follow);
  }, [entryCount, pinToLatest]);
  useEntryGrowth(listRef, entries, pinWhileFollowing);

  return { listRef, showJump, onScroll, jumpToLatest };
}

export function AgentMessageList({ turns, queueItems, videoAccountMissing, attachReady, examplesLocked = false, onPickExample, onAttachFiles, ...entryProps }: Props) {
  const { t } = useI18n();
  const thread = useMemo(() => buildAgentThread(turns, queueItems), [turns, queueItems]);
  const { listRef, showJump, onScroll, jumpToLatest } = useFollowLatest(thread);

  // role="log" is the append-only semantic for a transcript: implicitly polite
  // and non-atomic, so assistive tech reads new entries instead of re-reading
  // the whole thread on each append. The jump control lives outside the log so
  // showing it does not announce a button as transcript content. The first-run
  // examples are buttons too, so an empty conversation shows them in place of the
  // log's row and keeps the (empty) log mounted for the first message.
  const empty = thread.length === 0;
  return (
    <div className="agent-message-list-wrap">
      {empty ? <AgentFirstRun videoAccountMissing={videoAccountMissing} attachReady={attachReady} locked={examplesLocked} onPickExample={onPickExample} onAttachFiles={onAttachFiles} /> : null}
      <div ref={listRef} className="agent-message-list" role="log" aria-label={t("agent.transcript")} hidden={empty} onScroll={onScroll} data-menu-boundary="">
        {thread.map((entry) => <ThreadEntry key={entry.key} entry={entry} {...entryProps} />)}
      </div>
      {showJump ? <button type="button" className="agent-message-list__jump" onClick={jumpToLatest}>{t("agent.emptyJumpLatest")}</button> : null}
    </div>
  );
}
