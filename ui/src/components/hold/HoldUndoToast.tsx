import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { holdUndoExpired, useHoldUndoStore } from "../../store/holdUndoState";
import { useAppStore } from "../../store/useAppStore";

/**
 * Right after a request is removed from the list of things to check, the way back for a few seconds. It does not change what was
 * removed; it only puts it back if nothing newer was done about the same request (the server decides).
 */
export function HoldUndoToast() {
  const pending = useHoldUndoStore((state) => state.pending);
  const undo = useAppStore((state) => state.undoHoldDismissal);
  const { t } = useI18n();
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!pending) return undefined;
    setNow(Date.now());
    const id = window.setInterval(() => {
      const next = Date.now();
      setNow(next);
      if (holdUndoExpired(pending, next)) useHoldUndoStore.setState({ pending: null });
    }, 500);
    return () => window.clearInterval(id);
  }, [pending]);

  if (!pending) return null;
  return (
    <div className="trash-undo-toast hold-undo-toast" role="status" data-hold-undo={pending.decisionId}>
      <span>{t("hold.dismiss.done", { n: pending.count })}</span>
      <button type="button" className="trash-undo-toast__undo" onClick={() => void undo()}>
        {t("hold.dismiss.undo")}
      </button>
      <span className="trash-undo-toast__timer">{t("gallery.secondsSuffix", { n: Math.max(0, Math.ceil((pending.expiresAt - now) / 1000)) })}</span>
    </div>
  );
}
