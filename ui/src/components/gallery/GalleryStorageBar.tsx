import type { StorageStatus } from "../../lib/api";
import { Button } from "../ui";

type TranslateFn = (key: string, vars?: Record<string, string | number>) => string;

type GalleryStorageBarProps = {
  status: StorageStatus | null;
  dismissed: boolean;
  onOpenFolder: () => void;
  opening?: boolean;
  onDismiss: () => void;
  t: TranslateFn;
  /** In the desktop shell the path is this computer's and the folder can be opened; a browser only ever copies the path. */
  desktop?: boolean;
  /**
   * The library holds nothing yet: there is no folder worth showing. The path and the "copy path" button are hidden (a browser has nothing to open
   * and nothing worth copying), the desktop shell keeps only "open folder", and a phone shows none of it. A notice about the folder still shows.
   */
  emptyLibrary?: boolean;
  phone?: boolean;
};

/** The last folder's name, for the browser where the absolute path is not the user's own. */
function folderName(label: string): string {
  const trimmed = label.replace(/[/\\]+$/, "");
  return trimmed.split(/[/\\]/).pop() || trimmed;
}

/** The folder's path under the header. Hidden while the library is empty: there is nothing in the folder worth showing yet. */
function QuietPath({ emptyLibrary, desktop, label, text }: { emptyLibrary: boolean; desktop: boolean; label: string; text: string }) {
  if (emptyLibrary) return <div className="gallery__storage-copy gallery__storage-copy--quiet" />;
  return <div className="gallery__storage-copy gallery__storage-copy--quiet" title={desktop ? undefined : label}>{text}</div>;
}

export function GalleryStorageBar({
  status,
  dismissed,
  onOpenFolder,
  opening=false,
  onDismiss,
  t,
  desktop=true,
  emptyLibrary=false,
  phone=false,
}: GalleryStorageBarProps) {
  const showNotice = status != null && (status.state === "unknown" || status.targetExists === false) && !dismissed;
  const noticeKey =
    status?.state !== "unknown" && status?.targetExists === false ? "gallery.storageFolderMissing"
      : "gallery.storageNoticeUnknown";
  const label = status?.generatedDirLabel || t("gallery.storagePathUnknown");
  // A browser shows the folder's own name; the whole path stays in the title.
  const pathText = desktop ? label : folderName(label);
  if (!showNotice && emptyLibrary && (phone || !desktop)) return null;

  return (
    <div className={`gallery__storage-bar${showNotice ? " gallery__storage-bar--notice" : ""}`}>
      {showNotice ? (
        <div className="gallery__storage-copy">
          <div className="gallery__storage-title">{t("gallery.storageNoticeTitle")}</div>
          <div className="gallery__storage-text">{t(noticeKey)}</div>
          <div className="gallery__storage-text" title={label}>{pathText}</div>
        </div>
      ) : (
        <QuietPath emptyLibrary={emptyLibrary} desktop={desktop} label={label} text={t("gallery.storageFolderLabel", { path: pathText })} />
      )}
      <div className="gallery__storage-actions">
        <Button
          size="sm"
          className="gallery__storage-button"
          onClick={onOpenFolder}
          disabled={opening}
          isLoading={opening}
          title={t(desktop ? "gallery.openGeneratedDirTitle" : "gallery.copyGeneratedDirTitle")}
        >
          {t(desktop ? "gallery.openGeneratedDir" : "gallery.copyGeneratedDir")}
        </Button>
        {showNotice && (
          <Button size="sm" variant="ghost" className="gallery__storage-button gallery__storage-button--ghost" onClick={onDismiss}>
            {t("common.close")}
          </Button>
        )}
      </div>
    </div>
  );
}
