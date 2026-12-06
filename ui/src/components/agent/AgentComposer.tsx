import { useEffect, useId, useRef, type ClipboardEvent, type KeyboardEvent } from "react";
import { useI18n } from "../../i18n";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { openAccountSettings } from "../../lib/settingsFocus";
import { AgentCountChips } from "./AgentCountChips";
import { PaperclipIcon, SendIcon } from "./AgentIcons";
import { sendOnComposerKey, TOUCH_KEYBOARD_QUERY } from "./agentComposerKeys";
import type { AgentGenerationSettings } from "./agentTypes";

type Props = {
  draft: string;
  onDraftChange: (draft: string) => void;
  sendBlockedReason: string | null;
  settings: Pick<AgentGenerationSettings, "generationStrategy" | "variants">;
  onSettingsChange: (patch: Partial<AgentGenerationSettings>) => void;
  /** Changes when something outside (an example card) filled the draft, so typing can continue without a click. */
  focusRequest?: number;
  onAttachFiles: (files: File[]) => Promise<boolean>;
  onSend: (text: string) => boolean;
};

function imageFilesFromList(files: FileList | File[]): File[] {
  return Array.from(files).filter((file) => file.type.startsWith("image/"));
}

function imageFilesFromClipboard(event: ClipboardEvent<HTMLTextAreaElement>): File[] {
  return Array.from(event.clipboardData?.items ?? [])
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => !!file);
}

/**
 * What stands in the composer's place while the conversation's account is not connected: a request could only fail, so
 * the way to connect is offered instead of a box to type into.
 */
export function AgentComposerLocked({ accountName }: { accountName: string }) {
  const { t } = useI18n();
  return (
    <div className="agent-composer agent-composer--locked" role="status">
      <span>{t("agent.connectToStart", { account: accountName })}</span>
      <button type="button" onClick={() => openAccountSettings("connections")}>{t("agent.connectAction")}</button>
    </div>
  );
}

/** The paperclip: opens the file picker, and hands the pictures chosen there to the conversation. */
function ComposerAttach({ onAttachFiles }: Pick<Props, "onAttachFiles">) {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        hidden
        onChange={(event) => {
          const files = imageFilesFromList(event.target.files ?? []);
          if (files.length > 0) void onAttachFiles(files);
          event.target.value = "";
        }}
      />
      <button type="button" className="agent-composer__attach" onClick={() => fileInputRef.current?.click()} aria-label={t("agent.attachPhoto")} title={t("agent.attachPhoto")}>
        <PaperclipIcon size={16} />
      </button>
    </>
  );
}

export function AgentComposer({ draft, onDraftChange, sendBlockedReason, settings, onSettingsChange, focusRequest, onAttachFiles, onSend }: Props) {
  const { t } = useI18n();
  const touchKeyboard = useMediaQuery(TOUCH_KEYBOARD_QUERY);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const blockedReasonId = useId();
  const canSend = !sendBlockedReason && draft.trim().length > 0;
  useEffect(() => {
    if (focusRequest) textareaRef.current?.focus();
  }, [focusRequest]);
  const submit = () => {
    const text = draft.trim();
    if (!text || sendBlockedReason || !onSend(text)) return;
    onDraftChange("");
  };
  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = imageFilesFromClipboard(event);
    if (files.length === 0) return;
    event.preventDefault();
    void onAttachFiles(files);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { key, shiftKey, metaKey, ctrlKey, altKey, keyCode } = event;
    const pressed = { key, shiftKey, metaKey, ctrlKey, altKey, keyCode, isComposing: event.nativeEvent.isComposing };
    if (sendOnComposerKey(pressed, touchKeyboard, submit)) event.preventDefault();
  };

  return (
    <div className="agent-composer">
      <textarea
        ref={textareaRef}
        value={draft}
        aria-label={t("agent.composerLabel")}
        aria-describedby={sendBlockedReason ? blockedReasonId : undefined}
        autoCapitalize="off" autoCorrect="off" enterKeyHint={touchKeyboard ? "enter" : "send"}
        placeholder={t("agent.composerPlaceholder")}
        onChange={(event) => onDraftChange(event.target.value)}
        onPaste={handlePaste} onKeyDown={handleKeyDown}
      />
      {sendBlockedReason ? <p id={blockedReasonId} role="status">{sendBlockedReason}</p> : null}
      <div className="agent-composer__actions">
        <ComposerAttach onAttachFiles={onAttachFiles} />
        <AgentCountChips settings={settings} onChange={onSettingsChange} />
        <button type="button" className="agent-composer__send" onClick={submit} disabled={!canSend} aria-label={t("agent.send")}>
          <SendIcon size={16} /><span>{t("agent.send")}</span>
        </button>
      </div>
    </div>
  );
}
