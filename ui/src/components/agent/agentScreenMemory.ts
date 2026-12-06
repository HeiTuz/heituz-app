import type { AgentDrafts } from "./agentComposerDraft";
import type { AgentGenerationSettings } from "./agentTypes";

/**
 * What the screen keeps while the app runs, outside the component: opening the account settings takes the screen's place
 * (it is unmounted), and the user comes back to the conversation they left, with what they had written and what they had
 * set for a conversation that was not started yet.
 */
export type AgentScreenView = { kind: "new" } | { kind: "session"; id: string };

type AgentScreenMemory = {
  drafts: AgentDrafts;
  /** Settings chosen on the first screen of a conversation that does not exist on the server yet. */
  newConversationSettings: AgentGenerationSettings | null;
  /** Where the user was. Null until the screen has loaded once. */
  view: AgentScreenView | null;
};

const fresh = (): AgentScreenMemory => ({ drafts: new Map(), newConversationSettings: null, view: null });

export const agentScreenMemory: AgentScreenMemory = fresh();

export function viewOf(selectedSessionId: string | null): AgentScreenView {
  return selectedSessionId ? { kind: "session", id: selectedSessionId } : { kind: "new" };
}

/**
 * How the first load opens the screen: the conversation the user left is asked for by id, and a new conversation they were
 * on stays on screen although the server names its newest one. With nothing remembered the server's choice stands.
 */
export function bootTargetOf(view: AgentScreenView | null): { preferredId: string | null; keepNewConversation: boolean } {
  if (view?.kind === "session") return { preferredId: view.id, keepNewConversation: false };
  return { preferredId: null, keepNewConversation: view?.kind === "new" };
}
