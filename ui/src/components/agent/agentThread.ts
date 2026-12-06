import { isLocalTurn } from "./agentLocalTurns";
import { findActiveQueueItem } from "./agentRunProgress";
import type { AgentQueueItem, AgentTurn } from "./agentTypes";

/**
 * The conversation as it is drawn. The server keeps turns in the order they were written and requests in a queue beside
 * them, so a request sent while another is being made is stored ahead of that one's reply. Here every reply is put back
 * under the request it answers, and what the queue knows about a request (waiting, being made, failed, stopped) becomes
 * part of the conversation: a note on the request, a progress card where the reply will be, a failure card with what to do.
 */
export type AgentRequestNote =
  /** Sent while an earlier request is still being made. `itemId` is null until the server has the request. */
  | { kind: "waiting"; itemId: string | null }
  /** Stopped by the user. It can be run again while it is the latest request. */
  | { kind: "stopped"; retryItemId: string | null };

export type AgentThreadEntry =
  | { kind: "user"; key: string; turn: AgentTurn; note: AgentRequestNote | null }
  | { kind: "reply"; key: string; turns: AgentTurn[] }
  /** `item` is the failed request this card speaks for; without one the card only has the words of the failed turn. */
  | { kind: "failure"; key: string; item: AgentQueueItem | null; text: string; retryItemId: string | null }
  | { kind: "progress"; key: string; itemId: string | null };

type Exchange = { user: AgentTurn | null; item: AgentQueueItem | null; replies: AgentTurn[] };

/** The server writes a failure's turn right after it marks the request failed, so that turn is a little later than the end. */
const FAILURE_TURN_GRACE_MS = 100;

const isFailureTurn = (turn: AgentTurn): boolean => turn.role === "assistant" && turn.status === "error";
/** A request that has not reached the server: its own turn and nothing after it. */
const isBeingSent = (exchange: Exchange): boolean => exchange.user !== null && isLocalTurn(exchange.user) && exchange.replies.length === 0;

/** Each queue item goes to the last request written before it: the server writes the user's turn, then queues the work. */
function assignItems(exchanges: readonly Exchange[], queueItems: readonly AgentQueueItem[]): void {
  const requests = exchanges.filter((exchange) => exchange.user && !isLocalTurn(exchange.user) && exchange.user.createdAt != null);
  for (const item of [...queueItems].sort((a, b) => a.createdAt - b.createdAt)) {
    let owner: Exchange | null = null;
    for (const request of requests) {
      const sentAt = request.user!.createdAt!;
      if (sentAt <= item.createdAt && (!owner || sentAt >= owner.user!.createdAt!)) owner = request;
    }
    if (owner && !owner.item) owner.item = item;
  }
}

/**
 * The request a reply answers. One conversation makes one request at a time, so it is the request that started last before
 * the reply was written, as long as the reply falls within that run. Anything else (an answer given at once, a conversation
 * older than the queue the server still lists, a request whose times moved when it was run again) stays under the
 * request written before it.
 */
function ownerOf(turn: AgentTurn, previous: Exchange | null, exchanges: readonly Exchange[]): Exchange | null {
  const writtenAt = turn.createdAt;
  if (isLocalTurn(turn) || writtenAt == null) return previous;
  let running: Exchange | null = null;
  for (const exchange of exchanges) {
    const startedAt = exchange.item?.startedAt;
    if (startedAt == null || startedAt > writtenAt) continue;
    if (!running || startedAt > running.item!.startedAt!) running = exchange;
  }
  if (!running) return previous;
  const finishedAt = running.item!.finishedAt;
  const within = finishedAt == null || writtenAt <= finishedAt + (isFailureTurn(turn) ? FAILURE_TURN_GRACE_MS : 0);
  return within ? running : previous;
}

function exchangesOf(turns: readonly AgentTurn[], queueItems: readonly AgentQueueItem[]): Exchange[] {
  const byRequest = new Map<string, Exchange>();
  for (const turn of turns) if (turn.role === "user") byRequest.set(turn.id, { user: turn, item: null, replies: [] });
  const exchanges = [...byRequest.values()];
  assignItems(exchanges, queueItems);
  // Replies written before any request (none in practice) keep their place at the top.
  const unasked: Exchange = { user: null, item: null, replies: [] };
  let previous: Exchange | null = null;
  for (const turn of turns) {
    if (turn.role === "user") previous = byRequest.get(turn.id) ?? previous;
    else (ownerOf(turn, previous, exchanges) ?? unasked).replies.push(turn);
  }
  return unasked.replies.length > 0 ? [unasked, ...exchanges] : exchanges;
}

/** A failed turn is a card of its own; the turns around it stay replies, so a reply is never labelled by a failure beside it. */
function replyEntries(exchange: Exchange, latest: boolean): AgentThreadEntry[] {
  const entries: AgentThreadEntry[] = [];
  let run: AgentTurn[] = [];
  const closeRun = () => {
    // Keyed on the run's first turn: a key that changed as the run grew would remount the reply and announce it again.
    if (run.length > 0) entries.push({ kind: "reply", key: `run-${run[0]!.id}`, turns: run });
    run = [];
  };
  for (const turn of exchange.replies) {
    if (!isFailureTurn(turn)) { run.push(turn); continue; }
    closeRun();
    entries.push({ kind: "failure", key: turn.id, item: null, text: turn.text, retryItemId: null });
  }
  closeRun();
  const item = exchange.item;
  if (item?.status !== "failed") return entries;
  // The request is failed now: its last failure card is the one that can act. A failure the server wrote no turn for
  // (the app restarted mid-run) still gets its card.
  const last = entries[entries.length - 1];
  const retryItemId = latest ? item.id : null;
  if (last?.kind === "failure") entries[entries.length - 1] = { ...last, item, retryItemId };
  else entries.push({ kind: "failure", key: `failure-${item.id}`, item, text: "", retryItemId });
  return entries;
}

function noteOf(exchange: Exchange, activeId: string | null, latest: boolean, waitsUnsent: boolean): AgentRequestNote | null {
  const item = exchange.item;
  if (item?.status === "queued" && item.id !== activeId) return { kind: "waiting", itemId: item.id };
  if (item?.status === "canceled") return { kind: "stopped", retryItemId: latest ? item.id : null };
  return waitsUnsent ? { kind: "waiting", itemId: null } : null;
}

export function buildAgentThread(turns: readonly AgentTurn[], queueItems: readonly AgentQueueItem[]): AgentThreadEntry[] {
  const exchanges = exchangesOf(turns, queueItems);
  const activeId = findActiveQueueItem(queueItems)?.id ?? null;
  // Only the latest request can be run again: an older one would start over far above where the user is reading.
  const latestRequest = [...exchanges].reverse().find((exchange) => exchange.user) ?? null;
  const entries: AgentThreadEntry[] = [];
  // One thing is made at a time, so there is one progress card: under the request being made, or the first one on its way.
  let progressPlaced = activeId !== null;
  for (const exchange of exchanges) {
    const latest = exchange === latestRequest;
    const unsent = isBeingSent(exchange);
    const startsNow = unsent && !progressPlaced;
    if (exchange.user) entries.push({ kind: "user", key: exchange.user.id, turn: exchange.user, note: noteOf(exchange, activeId, latest, unsent && !startsNow) });
    entries.push(...replyEntries(exchange, latest));
    if (exchange.item && exchange.item.id === activeId) entries.push({ kind: "progress", key: "progress", itemId: activeId });
    else if (startsNow) { entries.push({ kind: "progress", key: "progress", itemId: null }); progressPlaced = true; }
  }
  // Work whose request is not among the turns (they were trimmed, or have not arrived) still shows that it is running.
  if (activeId !== null && !entries.some((entry) => entry.kind === "progress")) entries.push({ kind: "progress", key: "progress", itemId: activeId });
  return entries;
}

/** One result is shown large; several share a grid. */
export function resultCardLayout(count: number): "single" | "grid" {
  return count === 1 ? "single" : "grid";
}
