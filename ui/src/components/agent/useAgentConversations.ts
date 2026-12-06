import { useState } from "react";
import { deleteAgentSession, updateAgentSession } from "../../lib/agentApi";
import { settingsForNewConversation, withAgentGenerationDefaults } from "../../lib/agentGenerationSettings";
import { askConfirm, askName } from "../../lib/confirmQueue";
import { deleteConversationDialog, renameConversationDialog } from "../../lib/manageDialogModel";
import { agentScreenMemory } from "./agentScreenMemory";
import type { useAgentWorkspaceData } from "./useAgentWorkspaceData";
import type { AgentGenerationSettings } from "./agentTypes";

type Input = {
  data: ReturnType<typeof useAgentWorkspaceData>;
  reportError: (error: unknown) => void;
};

/** What the user set for the conversation that has not been started; a started conversation keeps its own on the server. */
function useNewConversationSettings() {
  const [settings, setSettings] = useState<AgentGenerationSettings | null>(() => agentScreenMemory.newConversationSettings);
  const remember = (next: AgentGenerationSettings | null) => {
    agentScreenMemory.newConversationSettings = next;
    setSettings(next);
  };
  return [settings, remember] as const;
}

/** The conversation list's actions (open, new, rename, delete) and the settings of the conversation on screen. */
export function useAgentConversations({ data, reportError }: Input) {
  const { workspace, selectedSessionId, applyMutationWorkspace } = data;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [newConversationSettings, setNewConversationSettings] = useNewConversationSettings();
  const selectedSession = workspace.sessions.find((session) => session.id === selectedSessionId) ?? null;
  const settings = selectedSession
    ? withAgentGenerationDefaults(selectedSession.generationSettings)
    : newConversationSettings ?? settingsForNewConversation(workspace.sessions[0]?.generationSettings);

  const select = (id: string) => {
    setDrawerOpen(false);
    void data.openSession(id).catch(reportError);
  };
  const startNew = () => {
    setDrawerOpen(false);
    setNewConversationSettings(null);
    data.openNewConversation();
  };
  const rename = async (id: string) => {
    const session = workspace.sessions.find((item) => item.id === id);
    if (!session) return;
    const title = await askName(renameConversationDialog(session.title));
    if (!title) return;
    void updateAgentSession(id, { title }).then(applyMutationWorkspace(new Set(), id === selectedSessionId)).catch(reportError);
  };
  const remove = async (id: string) => {
    const session = workspace.sessions.find((item) => item.id === id);
    if (!session || !await askConfirm(deleteConversationDialog(session.title))) return;
    // Deleting the one on screen moves to the newest that is left; deleting another leaves the screen where it is.
    void deleteAgentSession(id).then(applyMutationWorkspace(new Set(), id === selectedSessionId)).catch(reportError);
  };
  const updateSettings = (patch: Partial<AgentGenerationSettings>) => {
    const nextSettings = withAgentGenerationDefaults({ ...settings, ...patch });
    if (!selectedSessionId) return setNewConversationSettings(nextSettings);
    data.setWorkspace((current) => ({
      ...current,
      sessions: current.sessions.map((session) => session.id === selectedSessionId
        ? { ...session, generationSettings: nextSettings, webSearchEnabled: nextSettings.webSearchEnabled }
        : session),
    }));
    void updateAgentSession(selectedSessionId, { generationSettings: patch }).then(applyMutationWorkspace()).catch(reportError);
  };
  return {
    selectedSession, settings, updateSettings, drawerOpen, openDrawer: () => setDrawerOpen(true), closeDrawer: () => setDrawerOpen(false),
    select, startNew, rename: (id: string) => void rename(id), remove: (id: string) => void remove(id),
  };
}
