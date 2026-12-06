/** Text put in from outside (a saved prompt, an example card) goes after what is already written; nothing typed is replaced. */
export function appendToDraft(draft: string, text: string): string {
  const written = draft.trim();
  return written ? `${written}\n\n${text}` : text;
}

/** A request that did not go out comes back ahead of whatever was typed while it was on its way. */
export function giveBackToDraft(draft: string, text: string): string {
  const written = draft.trim();
  return written ? `${text}\n\n${written}` : text;
}

/** One draft per conversation. The key null is the conversation that has not been started yet. */
export type AgentDrafts = ReadonlyMap<string | null, string>;

export function draftOf(drafts: AgentDrafts, sessionId: string | null): string {
  return drafts.get(sessionId) ?? "";
}

export function withDraft(drafts: AgentDrafts, sessionId: string | null, draft: string): AgentDrafts {
  return new Map(drafts).set(sessionId, draft);
}

/**
 * An example's sentence, for the conversation on screen when it arrives. The photo example arrives after its photo, and the
 * photo is what created the conversation: the sentence belongs to that conversation, not to the next new one.
 */
export function withDraftAppended(drafts: AgentDrafts, sessionId: string | null, text: string): AgentDrafts {
  return withDraft(drafts, sessionId, appendToDraft(draftOf(drafts, sessionId), text));
}

/** The words of a request that was not sent (not confirmed, or it never reached the server), back in its conversation's composer. */
export function withDraftGivenBack(drafts: AgentDrafts, sessionId: string | null, text: string): AgentDrafts {
  return withDraft(drafts, sessionId, giveBackToDraft(draftOf(drafts, sessionId), text));
}

/**
 * The not yet started conversation became `sessionId` (its first request or first photo created it): what was being
 * written goes with it. Opening some other, existing conversation is not this: it must not receive the new one's draft.
 */
export function adoptNewConversationDraft(drafts: AgentDrafts, sessionId: string): AgentDrafts {
  const written = drafts.get(null);
  if (!written) return drafts;
  const next = new Map(drafts);
  next.delete(null);
  if (!next.get(sessionId)) next.set(sessionId, written);
  return next;
}
