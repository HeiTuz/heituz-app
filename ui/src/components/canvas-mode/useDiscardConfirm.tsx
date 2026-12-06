import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { ConfirmDialog } from "../ui";

/** What would be thrown away: the retouch edits on the photo being left, or the ones a baking of annotations would drop. */
export type DiscardKind = "discardPhotoEdit" | "discardRetouch";

type Translate = ReturnType<typeof useI18n>["t"];

function wordsOf(t: Translate, kind: DiscardKind): { title: string; body: string; action: string } {
  return kind === "discardRetouch"
    ? { title: t("manage.discardRetouchTitle"), body: t("manage.discardRetouchConfirm"), action: t("manage.discardRetouch") }
    : { title: t("manage.discardPhotoEditTitle"), body: t("manage.discardPhotoEditConfirm"), action: t("manage.discardPhotoEdit") };
}

/**
 * The question "unapplied edits will be lost, go on?" of the two edit screens (the canvas tool and the photo editor), asked in a `ConfirmDialog`
 * that the screen itself draws: `ask(kind)` resolves with the user's answer, so a leave guard (a screen change, a rail press, the way to settings)
 * waits for it to the end. Cancel (the first focus), Escape and a screen that goes away mid-question all answer no; a second question asked while one
 * is open is answered no at once, so a guard never leaves a question hanging. Render `dialog` anywhere in the screen: the dialog is drawn in the top layer.
 */
export function useDiscardConfirm(): { ask: (kind: DiscardKind) => Promise<boolean>; dialog: ReactNode } {
  const { t } = useI18n();
  const [kind, setKind] = useState<DiscardKind | null>(null);
  const answer = useRef<((ok: boolean) => void) | null>(null);

  const settle = useCallback((ok: boolean) => {
    const resolve = answer.current;
    answer.current = null;
    setKind(null);
    resolve?.(ok);
  }, []);

  const ask = useCallback((next: DiscardKind) => {
    if (answer.current) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      answer.current = resolve;
      setKind(next);
    });
  }, []);

  useEffect(() => () => {
    const resolve = answer.current;
    answer.current = null;
    resolve?.(false);
  }, []);

  const words = kind ? wordsOf(t, kind) : null;
  const dialog = (
    <ConfirmDialog
      open={words !== null}
      title={words?.title ?? ""}
      body={words?.body ?? ""}
      confirmLabel={words?.action ?? ""}
      cancelLabel={t("runPlan.cancel")}
      destructive
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
      data-testid="discard-confirm"
    />
  );
  return { ask, dialog };
}
