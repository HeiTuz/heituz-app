import { useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import type { PromptBuilderFinalPromptBlock } from "../../lib/promptBuilder/structuredOutput";
import { putPromptInNode, useInsertTarget, type PromptInsertTarget } from "../../lib/promptInsertTarget";
import { ConfirmDialog } from "../ui";
import { uiFirstRunNodeNoPrompt, uiFirstRunPickNode } from "../../i18n/uiFirstRun";

type Props = {
  messageId: string;
  prompt: PromptBuilderFinalPromptBlock;
  /** Where the prompt goes: the selected node of the workflow screen, or nothing for the composer. Absent: read from the screen that is open. */
  insertTarget?: PromptInsertTarget | undefined;
};

type ConfirmProps = {
  readonly title: string;
  readonly body: string;
  readonly confirmLabel: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
};

/**
 * The question before a prompt-builder history is cleared or a style photo is removed. It is the kit's ConfirmDialog (it used to be a portal of its
 * own in the run-plan dialog's markup): Cancel takes the first focus, Escape answers only the top layer, and the scrim sits over the tab bar.
 */
export function PromptBuilderConfirmDialog({ title, body, confirmLabel, onConfirm, onCancel }: ConfirmProps) {
  const { t } = useI18n();
  return <ConfirmDialog open title={title} body={body} confirmLabel={confirmLabel} cancelLabel={t("common.cancel")} onConfirm={onConfirm} onCancel={onCancel} />;
}

/** Where the card's prompt goes, and why it cannot go there (the line the buttons carry) when no node of the workflow screen can take it. */
function useCardTarget(insertTarget: PromptInsertTarget | undefined) {
  const { locale } = useI18n();
  const ownTarget = useInsertTarget();
  const target = insertTarget ?? ownTarget;
  const blocked = target?.kind === "blocked" ? (target.reason === "noPrompt" ? uiFirstRunNodeNoPrompt[locale] : uiFirstRunPickNode[locale]) : undefined;
  return { target, blocked };
}

export function PromptBuilderStructuredCard({ messageId, prompt, insertTarget }: Props) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const setPrompt = useAppStore((s) => s.setPrompt);
  const insertPromptToComposer = useAppStore((s) => s.insertPromptToComposer);
  const showToast = useAppStore((s) => s.showToast);
  const { t } = useI18n();
  const { target, blocked } = useCardTarget(insertTarget);

  const title = prompt.language === "ko" ? t("promptBuilder.finalKoreanPrompt") : t("promptBuilder.finalEnglishPrompt");

  const apply = () => {
    if (target?.kind === "node") putPromptInNode(target, prompt.text, "replace");
    else setPrompt(prompt.text);
    showToast(t("promptBuilder.applied"));
    setConfirmOpen(false);
  };
  const applyToPrompt = () => {
    const currentPrompt = target?.kind === "node" ? target.prompt : useAppStore.getState().prompt;
    if (currentPrompt.trim() && currentPrompt !== prompt.text) setConfirmOpen(true);
    else apply();
  };
  const insertAsBlock = () => {
    if (target?.kind === "node") putPromptInNode(target, prompt.text, "append");
    else insertPromptToComposer({
      id: `builder_${messageId}_${prompt.language}`,
      name: title,
      text: prompt.text,
      placement: "after",
    });
    showToast(t("promptBuilder.inserted"));
  };

  return (
    <section className="prompt-builder__structured-card" aria-label={title}>
      <div className="prompt-builder__structured-card-header">
        <strong>{title}</strong>
        <span>{prompt.language.toUpperCase()}</span>
      </div>
      <p>{prompt.text}</p>
      <div className="prompt-builder__structured-actions">
        <button type="button" onClick={applyToPrompt} disabled={blocked !== undefined} title={blocked}>{t("promptBuilder.applyToPrompt")}</button>
        <button type="button" onClick={insertAsBlock} disabled={blocked !== undefined} title={blocked}>{t("promptBuilder.insertAsBlock")}</button>
      </div>
      {confirmOpen ? <PromptBuilderConfirmDialog
        title={t("promptBuilder.replacePromptTitle")} body={t("promptBuilder.replacePromptBody")}
        confirmLabel={t("promptBuilder.applyToPrompt")} onConfirm={apply} onCancel={() => setConfirmOpen(false)}
      /> : null}
    </section>
  );
}
