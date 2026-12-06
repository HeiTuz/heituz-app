import type { Ref } from "react";
import { useI18n } from "../../i18n";
import { MenuIcon, PlusIcon, SettingsIcon } from "./AgentIcons";

type Props = {
  /** The conversation on screen, or the words for one that has not been started. */
  title: string;
  settingsOpen: boolean;
  /** The gear: the settings popover is placed by it. */
  settingsButtonRef?: Ref<HTMLButtonElement>;
  /** Already on a conversation that has not been started: there is nothing newer to open. */
  newConversationDisabled: boolean;
  onOpenSessions: () => void;
  onNewConversation: () => void;
  onToggleSettings: () => void;
};

/** One row: the conversation list (which carries the title) on the left, a new conversation and the settings on the right. */
export function AgentChatHeader({ title, settingsOpen, settingsButtonRef, newConversationDisabled, onOpenSessions, onNewConversation, onToggleSettings }: Props) {
  const { t } = useI18n();
  return (
    <header className="agent-chat-header">
      <button type="button" className="agent-chat-header__sessions" onClick={onOpenSessions} aria-haspopup="dialog" aria-label={t("agent.openSessionsNamed", { title })} title={t("agent.openSessions")}>
        <MenuIcon size={17} />
        <strong>{title}</strong>
      </button>
      <div className="agent-chat-header__actions">
        <button type="button" onClick={onNewConversation} disabled={newConversationDisabled} aria-label={t("agent.newSession")} title={t("agent.newSession")}>
          <PlusIcon size={17} />
        </button>
        <button ref={settingsButtonRef} type="button" onClick={onToggleSettings} aria-haspopup="dialog" aria-expanded={settingsOpen} aria-label={t("agent.openSettings")} title={t("agent.openSettings")}>
          <SettingsIcon size={17} />
        </button>
      </div>
    </header>
  );
}
