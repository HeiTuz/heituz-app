import { Button, IconButton } from "../ui";
import { PhosphorIcon } from "../icons/MenuIcons";
import { useI18n } from "../../i18n";
import { shellText } from "../../i18n/uiShell";
import { screenOf } from "../../lib/editSession";
import { navigateTo } from "../../lib/navigate";
import type { GenerateItem, UIMode } from "../../types";
import { useEditSession } from "../../store/storeEditSession";
import { useWorkTarget, type WorkTargetSource } from "../../store/workTarget";
import { useAppStore } from "../../store/useAppStore";

const NAME_LENGTH = 24;

/** What to call a result in a sentence: the start of its prompt, else its file name. */
export function resultNameOf(item: GenerateItem): string {
  const prompt = (item.prompt ?? "").replace(/\s+/g, " ").trim();
  if (prompt) return prompt.length > NAME_LENGTH ? `${prompt.slice(0, NAME_LENGTH)}…` : prompt;
  return item.filename ?? "";
}

const SOURCE_SCREEN: Record<WorkTargetSource, UIMode> = { library: "library", agent: "agent", styles: "styles" };

/**
 * What the shell offers to pick back up (R1, C10), one chip and never a silent change:
 * - a result another screen offered as the thing to work on (`useWorkTarget`): "Continue with ○○ from the library" [Continue] [x]. The result
 *   becomes the current one only when [Continue] is pressed, and the chip is not drawn on the screen that offered it;
 * - an edit session that is open while the settings page covers its screen: "Resume editing ○○", which goes back to that screen.
 * Nothing here replaces a target by itself.
 *
 * On the settings page the tray would float over the page's head (its title and its close button), so the chip is drawn there in the
 * page's own flow (`inline`, mounted by SettingsWorkspace) and the tray draws nothing for it.
 */
export function ContinueChip({ inline = false }: { readonly inline?: boolean }) {
  const { locale } = useI18n();
  const offer = useWorkTarget((s) => s.offer);
  const session = useEditSession((s) => s.session);
  const uiMode = useAppStore((s) => s.uiMode);
  const settingsOpen = useAppStore((s) => s.settingsOpen);
  if (settingsOpen !== inline) return null;
  const chipClass = inline ? "shell-chip shell-chip--continue shell-chip--inline" : "shell-chip shell-chip--continue";
  if (offer && (settingsOpen || uiMode !== SOURCE_SCREEN[offer.from])) {
    const name = resultNameOf(offer.item);
    return (
      <div className={chipClass} role="group" aria-label={shellText(locale, "continueFromLibrary", { name })} data-testid="continue-offer">
        <span className="shell-chip__text">{shellText(locale, "continueFromLibrary", { name })}</span>
        <Button size="sm" variant="secondary" onClick={() => useWorkTarget.getState().accept()}>{shellText(locale, "continueAccept")}</Button>
        <IconButton size="sm" label={shellText(locale, "continueDismiss")} icon={<PhosphorIcon name="x" size={14} />} onClick={() => useWorkTarget.getState().dismiss()} />
      </div>
    );
  }
  if (session && (settingsOpen || uiMode !== screenOf(session.surface))) {
    const name = resultNameOf(session.target);
    return (
      <div className={chipClass} role="group" aria-label={shellText(locale, "continueEditing", { name })} data-testid="continue-edit">
        <span className="shell-chip__text">{shellText(locale, "continueEditing", { name })}</span>
        <Button size="sm" variant="secondary" onClick={() => navigateTo(screenOf(session.surface))}>{shellText(locale, "continueEditingAction")}</Button>
      </div>
    );
  }
  return null;
}
