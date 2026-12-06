import type { ChangeEvent, DragEvent, RefObject } from "react";
import { Button } from "../ui";

type Props = {
  t: (key: string, vars?: Record<string, string | number>) => string;
  fileInputRef: RefObject<HTMLInputElement | null>;
  dragActive: boolean;
  setDragActive: (on: boolean) => void;
  handleDrop: (event: DragEvent) => void;
  handleFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
};

/** Files in: the drop zone and the file chooser. */
export function PromptImportDropzone({ t, fileInputRef, dragActive, setDragActive, handleDrop, handleFileChange }: Props) {
  return (
    <div
      className={`prompt-import-dialog__dropzone${dragActive ? " active" : ""}`}
      onDragOver={(event) => {
        event.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={handleDrop}
    >
      <strong>{t("promptLibrary.importDropTitle")}</strong>
      <span>{t("promptLibrary.importDropHint")}</span>
      <Button onClick={() => fileInputRef.current?.click()}>{t("promptLibrary.importChooseFiles")}</Button>
      <input
        ref={fileInputRef}
        className="prompt-library-panel__file-input"
        type="file"
        accept=".txt,.md,.markdown,text/plain,text/markdown"
        multiple
        onChange={handleFileChange}
      />
    </div>
  );
}
