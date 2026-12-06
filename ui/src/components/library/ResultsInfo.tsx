import { useI18n } from "../../i18n";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";
import { ResultActions } from "../ResultActions";
import { ResultPromptSummary } from "../ResultPromptSummary";
import { ResultMeta } from "./ResultMeta";
import { MenuIcon } from "../icons/MenuIcons";
import { Sheet } from "../ui";

function focusViewer(): void {
  window.requestAnimationFrame(() => document.getElementById("library-viewer")?.focus());
}

/**
 * The panel beside the viewer: the facts of the current result, its prompt, and the same actions a result has everywhere
 * else (download, copy, edit again, continue in the workflow, save to the shelf, delete).
 */
export function ResultsInfo({ item }: { item: GenerateItem }) {
  const { t } = useI18n();
  const setPanel = useAppStore((s) => s.setLibraryPanel);
  const showToast = useAppStore((s) => s.showToast);
  const phone = useIsMobile();
  const close = () => setPanel("info", false);
  const copyPrompt = () => {
    if (!item.prompt) return;
    void navigator.clipboard?.writeText(item.prompt).then(() => showToast(t("toast.promptCopied")), () => showToast(t("clipboard.writeFailed"), true));
  };
  const body = (
    <>
      <header className="library-info__header">
        <button type="button" className="library-info__close" aria-label={t("library.infoClose")} onClick={close}><MenuIcon name="close" /></button>
      </header>
      <ResultMeta item={item} />
      {item.prompt ? <ResultPromptSummary prompt={item.prompt} onCopy={copyPrompt} /> : null}
      <ResultActions imageOverride={item} onAfterDeleteFocus={focusViewer} keepExtensionInLibrary />
    </>
  );
  // On a phone the details are a sheet of the kit (its own focus, scrim and Escape), so the result's menu, which opens above it, is not fought over by a
  // second focus trap. On a wide screen they are a panel beside the picture.
  if (phone) return <Sheet open label={t("library.infoTitle")} onClose={close} className="library-info" data-testid="library-info-sheet">{body}</Sheet>;
  return <aside id="library-info" className="library-info" aria-label={t("library.infoTitle")}>{body}</aside>;
}
