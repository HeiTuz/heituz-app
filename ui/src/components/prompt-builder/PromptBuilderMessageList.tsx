import { useEffect, useRef } from "react";
import { usePromptBuilderStore } from "../../store/promptBuilderStore";
import { useI18n } from "../../i18n";
import { PromptBuilderMessage } from "./PromptBuilderMessage";

function PromptBuilderError() {
  const error = usePromptBuilderStore((s) => s.error);
  const errorSource = usePromptBuilderStore((s) => s.errorSource);
  const failedSend = usePromptBuilderStore((s) => s.failedSend);
  const restoreFailedSend = usePromptBuilderStore((s) => s.restoreFailedSend);
  const restoreDisabled = usePromptBuilderStore((s) => s.loading || s.draft.length > 0 || s.attachments.length > 0);
  const configLoading = usePromptBuilderStore((s) => s.configLoading);
  const loadConfig = usePromptBuilderStore((s) => s.loadConfig);
  const { t } = useI18n();
  if (!error && !failedSend && errorSource !== "sendRestored") return null;
  return (
    <div className="prompt-builder__empty prompt-builder__error" role="alert">
      {error}
      {errorSource === "configLoad" ? (
        <button type="button" disabled={configLoading} onClick={() => void loadConfig()}>
          {t("gallery.retry")}
        </button>
      ) : null}
      {errorSource === "sendRestored" ? <div>{t("promptBuilder.sendDraftRestored")}</div> : null}
      {failedSend ? (
        <>
          <div>{t("promptBuilder.sendDraftKept")}</div>
          <button type="button" disabled={restoreDisabled} onClick={restoreFailedSend}>
            {t("promptBuilder.restoreFailedSend")}
          </button>
        </>
      ) : null}
    </div>
  );
}

export function PromptBuilderMessageList() {
  const messages = usePromptBuilderStore((s) => s.messages);
  const loading = usePromptBuilderStore((s) => s.loading);
  const messagesRef = useRef<HTMLDivElement>(null);
  const { t } = useI18n();

  useEffect(() => {
    const el = messagesRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, loading]);

  return (
    <div ref={messagesRef} className="prompt-builder__messages">
      {messages.length === 0 && (
        <div className="prompt-builder__empty">{t("promptBuilder.empty")}</div>
      )}
      {messages.map((message) => (
        <PromptBuilderMessage key={message.id} message={message} />
      ))}
      {loading && (
        <div className="prompt-builder__thinking" role="status" aria-live="polite">
          <span className="prompt-builder__thinking-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span>{t("promptBuilder.thinking")}</span>
        </div>
      )}
      <PromptBuilderError />
    </div>
  );
}
