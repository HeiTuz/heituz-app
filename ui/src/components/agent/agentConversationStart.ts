import { createAgentSession, updateAgentSession } from "../../lib/agentApi";
import { shownSettingsOf } from "../../lib/agentGenerationSettings";
import type { AgentGenerationSettings, AgentWorkspacePayload } from "./agentTypes";

type StartAgentConversationInput = {
  title: string;
  /** What the user set on the first screen, before the conversation existed. */
  settings: AgentGenerationSettings;
  applyCreated: (payload: AgentWorkspacePayload) => void;
  applySettings: (payload: AgentWorkspacePayload) => void;
  reportError: (error: unknown) => void;
};

/**
 * Creates the conversation its first request (or first photo) is for. Nothing exists on the server before this, and it is
 * created empty: no picture from another screen is put on it. Only the settings the screen shows are stored; the rest keep
 * the server's defaults. A conversation whose settings could not be stored still starts, because the first request
 * carries those settings itself.
 */
export async function startAgentConversation({ title, settings, applyCreated, applySettings, reportError }: StartAgentConversationInput): Promise<string | null> {
  const created = await createAgentSession({ title, webSearchEnabled: settings.webSearchEnabled });
  const sessionId = created.selectedSessionId;
  if (!sessionId) return null;
  applyCreated(created);
  await updateAgentSession(sessionId, { generationSettings: shownSettingsOf(settings) }).then(applySettings).catch(reportError);
  return sessionId;
}
