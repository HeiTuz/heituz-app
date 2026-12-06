import { useI18n } from "../../i18n";
import { Button, StatusMark } from "../ui";
import type { StatusTone } from "../ui";

type VersionState = "idle" | "saving" | "saved" | "error" | "connection-error";

/** What the line says, and in which tone: a draft that could not be read or saved or a version that could not be saved is an error, one being saved is progress, a saved one is done. */
function statusOf(t: ReturnType<typeof useI18n>["t"], draftLoadFailed: boolean, draftFailed: boolean, versionState: VersionState): { tone: StatusTone; message: string } {
  if (draftLoadFailed) return { tone: "error", message: t("canvas.draft.loadFailed") };
  if (draftFailed) return { tone: "error", message: t("canvas.draft.failed") };
  if (versionState === "saving") return { tone: "progress", message: t("canvas.version.saving") };
  if (versionState === "saved") return { tone: "done", message: t("canvas.version.saved") };
  if (versionState === "connection-error") return { tone: "error", message: t("canvas.version.connectionFailed") };
  return { tone: "error", message: t("canvas.version.failed") };
}

/**
 * Where the canvas stands with saving, as a status (icon, word and message) and, when something failed, the button that tries again. A failure is
 * an alert, anything else a polite status. Nothing is shown while there is nothing to say.
 */
export function CanvasSaveStatus({ draftFailed, draftLoadFailed, versionState, saving, retryDraft, retryDraftLoad, retryVersion }: {
  draftFailed: boolean;
  draftLoadFailed: boolean;
  versionState: VersionState;
  saving: boolean;
  retryDraft: () => void;
  retryDraftLoad: () => void;
  retryVersion: () => Promise<void>;
}) {
  const { t } = useI18n();
  if (!draftLoadFailed && !draftFailed && versionState === "idle") return null;
  const failed = draftLoadFailed || draftFailed || (versionState === "error" || versionState === "connection-error");
  const { tone, message } = statusOf(t, draftLoadFailed, draftFailed, versionState);
  return <div className={`canvas-save-state${failed ? " canvas-save-state--error" : ""}`} role={failed ? "alert" : "status"}>
    <StatusMark tone={tone} label={message} />
    {failed && <Button size="sm" disabled={saving} onClick={() => {
      if (draftLoadFailed) retryDraftLoad(); else if (draftFailed) retryDraft(); else void retryVersion();
    }}>{draftLoadFailed ? t("canvas.draft.retryLoad") : versionState === "connection-error" && !draftFailed ? t("canvas.version.retryConnection") : t("canvas.draft.retry")}</Button>}
  </div>;
}
