import { useMemo, useRef, useState } from "react";
import { adoptNewConversationDraft, draftOf, withDraft, withDraftAppended, withDraftGivenBack, type AgentDrafts } from "./agentComposerDraft";
import { agentScreenMemory } from "./agentScreenMemory";

/**
 * The composer's text, one per conversation. It outlives the screen (see agentScreenMemory). Text that arrives after an
 * await (an example that follows its photo, a request handed back) goes to the conversation on screen at that moment,
 * not to the one that was on screen when the wait began.
 */
export function useAgentSessionDraft(sessionId: string | null) {
  const [drafts, setDrafts] = useState<AgentDrafts>(() => agentScreenMemory.drafts);
  const onScreen = useRef(sessionId);
  onScreen.current = sessionId;

  const actions = useMemo(() => {
    // The memory is the record and the state its mirror: words handed back as the screen is being left (the way to the
    // account settings unmounts it) must not depend on a state update that may never run.
    const update = (change: (current: AgentDrafts) => AgentDrafts) => {
      agentScreenMemory.drafts = change(agentScreenMemory.drafts);
      setDrafts(agentScreenMemory.drafts);
    };
    const here = () => onScreen.current;
    return {
      setDraft: (draft: string) => { const id = here(); update((current) => withDraft(current, id, draft)); },
      appendDraft: (text: string) => { const id = here(); update((current) => withDraftAppended(current, id, text)); },
      /** `target` names the conversation a request was sent to; without it the words go to the one on screen. */
      giveBackDraft: (text: string, target?: string) => { const id = target ?? here(); update((current) => withDraftGivenBack(current, id, text)); },
      adoptDraft: (createdSessionId: string) => update((current) => adoptNewConversationDraft(current, createdSessionId)),
    };
  }, []);
  return { draft: draftOf(drafts, sessionId), ...actions };
}
