import { useMemo, useState, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { useIsMobile } from "../../hooks/useIsMobile";
import { Button, Drawer, IconButton, Sheet } from "../ui";
import { CloseIcon, PlusIcon, SearchIcon } from "./AgentIcons";
import { AgentSessionList } from "./AgentSessionList";
import type { AgentImageHandle, AgentSessionRunSummary, AgentSessionSummary } from "./agentTypes";

type Props = {
  open: boolean;
  sessions: AgentSessionSummary[];
  /** The conversation on screen; null while a new one has not been started. */
  selectedId: string | null;
  imagesById: Record<string, AgentImageHandle>;
  runSummaryBySession?: Record<string, AgentSessionRunSummary>;
  onClose: () => void;
  onCreate: () => void;
  onSelect: (id: string) => void;
  onRename: (id: string) => void;
  onDelete: (id: string) => void;
};

/** What stands in the panel: its title and the way out, a new conversation, a search box and the conversations. */
function DrawerBody({ sessions, selectedId, imagesById, runSummaryBySession, onClose, onCreate, onSelect, onRename, onDelete }: Omit<Props, "open">) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return normalized ? sessions.filter((session) => session.title.toLowerCase().includes(normalized)) : sessions;
  }, [query, sessions]);
  return (
    <div className="agent-session-drawer">
      <header className="agent-panel__head">
        <h2 className="agent-panel__title">{t("agent.sessions")}</h2>
        <IconButton variant="ghost" label={t("agent.closeSessions")} icon={<CloseIcon size={17} />} onClick={onClose} />
      </header>
      <Button className="agent-sessions__create" variant="primary" icon={<PlusIcon size={16} />} disabled={selectedId === null} onClick={onCreate}>{t("agent.newSession")}</Button>
      <label className="agent-sessions__search">
        <SearchIcon size={15} />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("agent.sessionSearch")} aria-label={t("agent.sessionSearch")} />
      </label>
      <AgentSessionList sessions={filtered} selectedId={selectedId} imagesById={imagesById} runSummaryBySession={runSummaryBySession} onSelect={onSelect} onRename={onRename} onDelete={onDelete} />
    </div>
  );
}

/**
 * The list of conversations: a panel from the left edge (the astryx drawer, over the conversation without moving it), and on a phone a sheet from
 * the bottom edge. Mounted only while open. Both close on Escape and on a press outside, and give the focus back to what opened them.
 */
export function AgentSessionDrawer({ open, onClose, ...body }: Props) {
  const { t } = useI18n();
  const phone = useIsMobile();
  if (!open) return null;
  const content: ReactNode = <DrawerBody {...body} onClose={onClose} />;
  if (phone) return <Sheet open onClose={() => onClose()} label={t("agent.sessions")} height="tall" className="agent-session-sheet">{content}</Sheet>;
  return (
    <Drawer isOpen onOpenChange={(next) => { if (!next) onClose(); }} label={t("agent.sessions")} side="start" width={360}>
      {content}
    </Drawer>
  );
}
