import { useEffect, useRef } from "react";
import { useI18n } from "../../i18n";
import { useAttentionItems, type HoldAttentionItem } from "../../lib/attentionItems";
import { isCheckingHold } from "../../lib/classicHold";
import { useAppStore } from "../../store/useAppStore";
import { AttentionRow } from "./AttentionRow";
import { useHoldActions } from "./useHoldActions";

/**
 * The side sheet behind the rail's "needs a check" badge: every request waiting on the user, each with where it was made
 * and the full hold row. It is not a modal: the page behind stays usable. Focus moves to its heading when it opens and goes
 * back to where it was when it closes; Escape inside the sheet closes it, and that is the only place Escape is handled.
 */
export function HoldCenter() {
  const { t } = useI18n();
  const open = useAppStore((state) => state.holdCenterOpen);
  const close = useAppStore((state) => state.closeHoldCenter);
  const items = useAttentionItems();
  const { recheck, anew, dismiss, dismissAll } = useHoldActions();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    headingRef.current?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, [open]);

  // "Remove all": the requests in doubt that can be removed right now. One that is being checked, or whose replacement is under way, stays
  // (the dialog says how many); a review step is not in doubt and has nothing to remove.
  const holds = items.filter((item): item is HoldAttentionItem => item.origin !== "review");
  const removable = holds.filter((item) => !item.anewRunning && item.hold.checking !== true && !isCheckingHold(item.hold));
  if (!open) return null;
  return (
    <aside
      id="hold-center"
      className="hold-center"
      aria-labelledby="hold-center-title"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        close();
      }}
    >
      <header className="hold-center__header">
        <h2 id="hold-center-title" ref={headingRef} tabIndex={-1}>{t("holdCenter.title")}</h2>
        <button type="button" className="hold-center__close" aria-label={t("holdCenter.close")} onClick={close}>
          <span aria-hidden="true">×</span>
        </button>
      </header>
      {removable.length > 1 ? (
        <div className="hold-center__tools">
          <button type="button" className="hold-row__action hold-center__dismiss-all"
            onClick={() => dismissAll(removable.map((item) => item.hold.attemptId), "center", holds.length - removable.length)}>
            {t("holdCenter.dismissAll")}
          </button>
        </div>
      ) : null}
      {items.length === 0 ? (
        <p className="hold-center__empty" role="status">{t("holdCenter.empty")}</p>
      ) : (
        <ul className="hold-center__list">
          {items.map((item) => (
            <li key={item.key} className="hold-center__item">
              <span className="hold-center__source">{t(item.source === "node" ? "holdCenter.source.node" : "holdCenter.source.create")}</span>
              <ul className="hold-center__rows">
                <AttentionRow item={item} variant="full" onRecheck={recheck} onAnew={anew} onDismiss={(attemptId) => dismiss(attemptId, "center")} />
              </ul>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
