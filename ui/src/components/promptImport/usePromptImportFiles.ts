import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { previewPromptImport, type PromptImportCandidate } from "../../lib/api";
import { useI18n } from "../../i18n";
import { supportedFiles } from "./candidateTransitions";
import { runImportStep, type PromptImportStatus } from "./promptImportStatus";

type Args = {
  open: boolean;
  status: PromptImportStatus;
  addPreviewCandidates: (next: PromptImportCandidate[]) => void;
};

/** The candidates of each file, previewed one after the other. */
async function previewLocalFiles(files: File[]): Promise<PromptImportCandidate[]> {
  const found: PromptImportCandidate[] = [];
  for (const file of files) {
    const preview = await previewPromptImport({ source: { kind: "local", filename: file.name, text: await file.text() } });
    found.push(...preview.candidates);
  }
  return found;
}

/** Receiving files: the file input, the drop zone and the window-wide drop while the dialog is open. */
export function usePromptImportFiles({ open, status, addPreviewCandidates }: Args) {
  const { t } = useI18n();
  const { setBusy, setError } = status;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);

  const previewFiles = useCallback(
    async (files: File[]) => {
      const supported = supportedFiles(files);
      if (supported.length === 0) {
        setError(t("promptLibrary.importNoValidFiles"));
        return;
      }
      await runImportStep(setBusy, setError, t("promptLibrary.importFailed"), async () => {
        addPreviewCandidates(await previewLocalFiles(supported));
      });
    },
    [addPreviewCandidates, setBusy, setError, t],
  );

  const handleFileChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      if (files.length > 0) void previewFiles(files);
      event.target.value = "";
    },
    [previewFiles],
  );

  const handleDrop = useCallback(
    (event: DragEvent | globalThis.DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setDragActive(false);
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length > 0) void previewFiles(files);
    },
    [previewFiles],
  );

  useWindowDrop(open, setDragActive, handleDrop);

  return { fileInputRef, dragActive, setDragActive, handleFileChange, handleDrop };
}

/** While the dialog is open a file dropped anywhere in the window is received, and the drop zone lights up as it passes over. */
function useWindowDrop(open: boolean, setDragActive: (on: boolean) => void, handleDrop: (event: globalThis.DragEvent) => void) {
  useEffect(() => {
    if (!open) return;
    const onDragOver = (event: globalThis.DragEvent) => {
      event.preventDefault();
      setDragActive(true);
    };
    const onDragLeave = (event: globalThis.DragEvent) => {
      if (event.relatedTarget === null) setDragActive(false);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", handleDrop as EventListener);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", handleDrop as EventListener);
    };
  }, [handleDrop, open, setDragActive]);
}
