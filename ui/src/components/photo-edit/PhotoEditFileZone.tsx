import { useRef, useState, type DragEvent } from "react";
import { useI18n } from "../../i18n";

const ACCEPT = "image/png,image/jpeg,image/webp";
const hasFiles = (event: DragEvent<HTMLElement>): boolean => Array.from(event.dataTransfer.types).includes("Files");

/** "Open a file": a button that opens the hidden file input, and a drop target for a photo dragged in from the desktop. */
export function PhotoEditFileZone({ busy, onFile }: { busy: boolean; onFile: (file: File) => void }) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleDragOver = (event: DragEvent<HTMLElement>): void => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    setDragging(true);
  };
  const handleDragLeave = (event: DragEvent<HTMLElement>): void => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragging(false);
  };
  const handleDrop = (event: DragEvent<HTMLElement>): void => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file && !busy) onFile(file);
  };

  return (
    <div className={`photo-edit-picker__drop${dragging ? " is-dragging" : ""}`}
      onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
      <button type="button" className="photo-edit-picker__drop-button" disabled={busy} onClick={() => inputRef.current?.click()}>
        <strong>{t("photoEdit.openFile")}</strong>
        <span>{busy ? t("photoEdit.importing") : t("photoEdit.openFileHint")}</span>
      </button>
      <input ref={inputRef} type="file" hidden accept={ACCEPT} onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) onFile(file);
      }} />
    </div>
  );
}
