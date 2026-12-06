import { useI18n } from "../i18n";
import { useAttentionItems } from "../lib/attentionItems";
import { reviewSubjectOf } from "../lib/reviewHold";
import { useFormRunStore } from "../store/formRunState";
import { AttentionRow } from "./hold/AttentionRow";
import { useHoldActions } from "./hold/useHoldActions";
import { StatusNote } from "./ui";

/**
 * The create screen's "result needs checking": the requests whose outcome is in doubt (the classic request and the form's
 * template run alike), listed with the two things that can be done. "Check again" only reads (the server looks at staged files
 * and, for an accepted task, asks the provider with a GET); "generate anew" is a decision the app's dialog asks about first.
 * There is no retry button.
 */
export function ClassicHoldNotice({ withBar = false }: { withBar?: boolean } = {}) {
  // The bar shows one run at a time. `withBar`: this notice sits on the screen that has the bar, so the review step of the run the
  // bar shows is answered there and not listed twice; any other waiting run (the bar shows another run, or none) is listed here.
  const barReview = useFormRunStore((state) => (withBar && state.run ? reviewSubjectOf(state.run)?.key ?? null : null));
  // The create screen lists its own requests in doubt; a held node is listed in the sheet and on the home screen.
  const items = useAttentionItems().filter((item) => item.source === "create" && !(item.origin === "review" && item.key === barReview));
  const { recheck, anew, dismiss } = useHoldActions();
  const { t } = useI18n();
  if (items.length === 0) return null;
  return (
    <StatusNote tone="warning" live="off" className="hold-notice" title={t("hold.heading")}>
      <ul className="hold-notice__list">
        {items.map((item) => (
          <AttentionRow key={item.key} item={item} variant="full" onRecheck={recheck} onAnew={anew} onDismiss={(attemptId) => dismiss(attemptId, "notice")} />
        ))}
      </ul>
    </StatusNote>
  );
}
