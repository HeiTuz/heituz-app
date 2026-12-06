import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { formatAgentRelativeTime } from "../../lib/agentRelativeTime";
import { ImageIcon, MoreIcon } from "./AgentIcons";
import { AgentSafeImage } from "./AgentSafeImage";
import { rowAfterRemoval } from "./agentSessionFocus";
import { AgentSessionSpinner } from "./AgentSessionSpinner";
import type { AgentImageHandle, AgentSessionRunSummary, AgentSessionSummary } from "./agentTypes";

type Props = {
  sessions: AgentSessionSummary[];
  /** The conversation on screen; null while a new one has not been started. */
  selectedId: string | null;
  imagesById: Record<string, AgentImageHandle>;
  runSummaryBySession?: Record<string, AgentSessionRunSummary>;
  onSelect: (id: string) => void;
  onRename: (id: string) => void;
  onDelete: (id: string) => void;
};

type RowProps = Pick<Props, "onSelect" | "onRename" | "onDelete"> & {
  session: AgentSessionSummary;
  active: boolean;
  image: AgentImageHandle | null;
  runSummary: AgentSessionRunSummary | undefined;
  menuOpen: boolean;
  onMenu: (open: boolean) => void;
};

function AgentSessionRow({ session, active, image, runSummary, menuOpen, onMenu, onSelect, onRename, onDelete }: RowProps) {
  const { t, locale } = useI18n();
  const menuButton = useRef<HTMLButtonElement>(null);
  const act = (action: (id: string) => void) => {
    // The menu's item is about to go: focus moves to the menu's button first, so the dialog the action opens has a
    // place inside the drawer to give the focus back to.
    menuButton.current?.focus();
    onMenu(false);
    action(session.id);
  };
  return (
    <div className={`agent-session-row${active ? " is-active" : ""}`} data-session-id={session.id}>
      <button type="button" aria-current={active ? "page" : undefined} onClick={() => onSelect(session.id)}>
        <span className="agent-session-row__thumb">
          {image ? <AgentSafeImage src={image.thumbUrl ?? image.url} alt="" iconSize={17} /> : <ImageIcon size={17} />}
        </span>
        <span className="agent-session-row__body">
          <strong>{session.title}</strong>
          <span>{t("agent.imageCount", { count: session.imageCount })} · {formatAgentRelativeTime(session.updatedAt, locale)}</span>
        </span>
        <span className="agent-session-row__badges"><AgentSessionSpinner summary={runSummary} /></span>
      </button>
      <div
        className="agent-session-row__actions"
        // Leaving the row's menu (Tab away, a click elsewhere) closes it.
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) onMenu(false); }}
        onKeyDown={(event) => {
          // Escape closes the menu only, not the drawer around it (its layer would take the press too: the press is stopped and its own
          // default, the browser's close request, is cancelled), and focus goes back to the menu's button.
          if (event.key !== "Escape" || !menuOpen) return;
          event.stopPropagation();
          event.preventDefault();
          onMenu(false);
          menuButton.current?.focus();
        }}
      >
        <button ref={menuButton} type="button" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => onMenu(!menuOpen)} aria-label={t("agent.sessionMenu", { title: session.title })} title={t("agent.sessionMenuShort")}>
          <MoreIcon size={16} />
        </button>
        {menuOpen ? (
          <div className="agent-session-row__menu" role="menu">
            <button type="button" role="menuitem" onClick={() => act(onRename)}>{t("agent.renameSession")}</button>
            <button type="button" role="menuitem" onClick={() => act(onDelete)}>{t("agent.deleteSession")}</button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Keeps the focus in the list when the row that had it is removed: it moves to a neighbouring row, or to the list. */
function useFocusAfterRemoval(ids: readonly string[]) {
  const listRef = useRef<HTMLDivElement>(null);
  const focusedRow = useRef<string | null>(null);
  const previousIds = useRef(ids);
  useEffect(() => {
    const before = previousIds.current;
    previousIds.current = ids;
    const lost = focusedRow.current;
    const list = listRef.current;
    if (!list || !lost || ids.includes(lost)) return;
    focusedRow.current = null;
    // Only when the focus fell to the page: a row filtered away while the search box is typed into has not lost it.
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const next = rowAfterRemoval(before, lost, ids);
    const row = next ? [...list.children].find((child) => child instanceof HTMLElement && child.dataset.sessionId === next) : null;
    (row?.querySelector<HTMLButtonElement>("button") ?? list).focus();
  }, [ids]);
  const onFocus = (target: Element) => {
    focusedRow.current = target.closest<HTMLElement>("[data-session-id]")?.dataset.sessionId ?? null;
  };
  return { listRef, onFocus };
}

export function AgentSessionList({ sessions, selectedId, imagesById, runSummaryBySession = {}, onSelect, onRename, onDelete }: Props) {
  // One row's menu at a time.
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const { listRef, onFocus } = useFocusAfterRemoval(sessions.map((session) => session.id));
  return (
    <div ref={listRef} className="agent-session-list" tabIndex={-1} onFocus={(event) => onFocus(event.target)}>
      {sessions.map((session) => (
        <AgentSessionRow
          key={session.id}
          session={session}
          active={session.id === selectedId}
          image={session.lastImageId ? imagesById[session.lastImageId] ?? null : null}
          runSummary={runSummaryBySession[session.id]}
          menuOpen={menuFor === session.id}
          onMenu={(open) => setMenuFor((current) => (open ? session.id : current === session.id ? null : current))}
          onSelect={onSelect} onRename={onRename} onDelete={onDelete}
        />
      ))}
    </div>
  );
}
