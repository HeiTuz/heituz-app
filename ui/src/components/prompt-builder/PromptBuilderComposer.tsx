import { useRef, useState, type ClipboardEvent, type RefObject } from "react";
import { usePromptBuilderStore } from "../../store/promptBuilderStore";
import { useAppStore } from "../../store/useAppStore";
import { selectCreateVisibleImage } from "../../store/createVisibleImage";
import { useI18n } from "../../i18n";
import { PromptBuilderAttachmentTray } from "./PromptBuilderAttachments";
import { PromptBuilderConfirmDialog } from "./PromptBuilderStructuredCard";

function submit() {
  const { draft, attachments, loading, configLoaded, sendMessage } = usePromptBuilderStore.getState();
  if ((!draft.trim() && attachments.length === 0) || loading || !configLoaded) return;
  const state = useAppStore.getState();
  void sendMessage({
    currentPrompt: state.prompt,
    insertedPrompts: state.insertedPrompts.map((p) => ({ name: p.name, text: p.text })),
    settings: { quality: state.quality, size: state.getResolvedSize() },
    currentResultPrompt: selectCreateVisibleImage(state)?.prompt ?? null,
  });
}

function PromptBuilderInput({ fileInputRef }: { fileInputRef: RefObject<HTMLInputElement | null> }) {
  const draft = usePromptBuilderStore((s) => s.draft);
  const setDraft = usePromptBuilderStore((s) => s.setDraft);
  const addAttachments = usePromptBuilderStore((s) => s.addAttachments);
  const { t } = useI18n();
  const handleFiles = (files: File[]) => {
    if (files.length === 0) return;
    void addAttachments(files);
  };
  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    handleFiles(files);
  };

  return <>
      <textarea
        value={draft}
        placeholder={t("promptBuilder.placeholder")}
        onChange={(e) => setDraft(e.target.value)}
        onPaste={handlePaste}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          handleFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
  </>;
}

export function PromptBuilderComposer() {
  const draft = usePromptBuilderStore((s) => s.draft);
  const loading = usePromptBuilderStore((s) => s.loading);
  const configLoaded = usePromptBuilderStore((s) => s.configLoaded);
  const messages = usePromptBuilderStore((s) => s.messages);
  const clearMessages = usePromptBuilderStore((s) => s.clearMessages);
  const attachments = usePromptBuilderStore((s) => s.attachments);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { t } = useI18n();
  const clear = () => {
    if (usePromptBuilderStore.getState().loading) return;
    clearMessages();
    setConfirmOpen(false);
  };
  return (
    <div className="prompt-builder__composer">
      <PromptBuilderAttachmentTray />
      <PromptBuilderInput fileInputRef={fileInputRef} />
      <div className="prompt-builder__composer-actions">
        <button type="button" className="prompt-builder__attach" onClick={() => fileInputRef.current?.click()}
          disabled={loading} aria-label={t("promptBuilder.attach")} title={t("promptBuilder.attach")}>+</button>
        <button type="button" className="prompt-builder__clear" onClick={() => setConfirmOpen(true)}
          disabled={messages.length === 0 || loading}>{t("promptBuilder.clear")}</button>
        <button type="button" className="prompt-builder__send" onClick={submit}
          disabled={(!draft.trim() && attachments.length === 0) || loading || !configLoaded}>
          {loading ? t("promptBuilder.sending") : t("promptBuilder.send")}
        </button>
      </div>
      {confirmOpen ? <PromptBuilderConfirmDialog
        title={t("promptBuilder.clearTitle")} body={t("promptBuilder.clearBody")}
        confirmLabel={t("promptBuilder.clear")} onConfirm={clear} onCancel={() => setConfirmOpen(false)}
      /> : null}
    </div>
  );
}
