import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import type { ResultActionHandler, ResultActionHandlers } from "../../lib/resultActions/run";
import { copyResultText } from "../../lib/resultMediaActions";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";

// The details dialog is long and rarely opened: it is loaded when the first one is asked for.
const ResultMetadataModal = lazy(() => import("../ResultMetadataModal").then((module) => ({ default: module.ResultMetadataModal })));

/**
 * The "info" action for a surface that has no dialog of its own: the handler to give `useResultActions`, and the dialog to draw next to the
 * actions. The dialog is the one the result's details have always had (`ResultMetadataModal`); it mounts only while it is open.
 */
export function useResultInfo(): { readonly handlers: ResultActionHandlers; readonly dialog: ReactNode } {
  const { t } = useI18n();
  const showToast = useAppStore((state) => state.showToast);
  const [item, setItem] = useState<GenerateItem | null>(null);
  const handlers = useMemo<ResultActionHandlers>(() => {
    const info: ResultActionHandler = (target) => { setItem(target); };
    return { info };
  }, []);
  const dialog = item ? (
    <Suspense fallback={null}>
      <ResultMetadataModal
        item={item}
        onClose={() => setItem(null)}
        onCopy={(value) => void copyResultText(value, () => showToast(t("toast.metadataCopied")), () => showToast(t("clipboard.writeFailed"), true))}
      />
    </Suspense>
  ) : null;
  return { handlers, dialog };
}
