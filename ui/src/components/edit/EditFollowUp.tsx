import { useI18n } from "../../i18n";
import { editSessionText } from "../../i18n/uiEditSession";
import { getGalleryItemKey } from "../../lib/galleryNavigation";
import { openLibrary } from "../../lib/navigate";
import { railNavigate } from "../../lib/railNavigate";
import { runLeaveGuarded } from "../../lib/leaveGuard";
import { addResultReference } from "../../lib/resultReference";
import { downloadResult } from "../../lib/resultMediaActions";
import { requestPromptFocus } from "../../store/promptFocus";
import { useEditSession } from "../../store/storeEditSession";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { Button, Card, StatusMark } from "../ui";
import "../../styles/ui-edit-session.css";

/** "Make from this photo": the saved version becomes a reference of the create form, and the cursor goes to the prompt. The only way an apply reaches the references. */
async function makeFromThis(item: GenerateItem): Promise<void> {
  if (!await railNavigate("classic")) return;
  await addResultReference(item);
  requestPromptFocus();
}

/** The library opens with this version picked; marking the create screen's current result as seen keeps the pick (as the agent's "show in library" does). */
function showInLibrary(item: GenerateItem): Promise<boolean> {
  return runLeaveGuarded(() => {
    const state = useAppStore.getState();
    state.setLibrarySelection("results", getGalleryItemKey(item));
    useAppStore.setState({ libraryStudioSeen: state.currentImage ? getGalleryItemKey(state.currentImage) : null });
    openLibrary("results");
    useEditSession.getState().close("leave");
  });
}

/**
 * What to do with a version an apply just saved, the same on the canvas tool and on the photo editor. Nothing here runs by itself: the
 * version reaches the create form's references only from the first button.
 */
export function EditFollowUp({ item }: { readonly item: GenerateItem }) {
  const { t, locale } = useI18n();
  const text = (key: Parameters<typeof editSessionText>[1]) => editSessionText(locale, key);
  return (
    <Card className="edit-followup" role="region" aria-label={text("followAria")} data-testid="edit-followup" padding={3} variant="muted">
      <StatusMark tone="done" live="polite" className="edit-followup__title" label={text("followTitle")} />
      <div className="edit-followup__actions">
        <Button variant="primary" size="sm" onClick={() => void makeFromThis(item)}>{text("makeFromThis")}</Button>
        <Button size="sm" onClick={() => downloadResult(item)}>{t("result.action.save")}</Button>
        <Button size="sm" onClick={() => void showInLibrary(item)}>{t("result.action.showInLibrary")}</Button>
      </div>
    </Card>
  );
}
