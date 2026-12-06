import { useMemo } from "react";
import { useAppStore } from "../store/useAppStore";
import { selectCanvasSessionOpen, useEditSession } from "../store/storeEditSession";
import { selectCreateVisibleImage } from "../store/createVisibleImage";
import { useI18n } from "../i18n";
import { useResultActions } from "../hooks/useResultActions";
import type { ResultActionHandlers } from "../lib/resultActions/run";
import type { ResultSurface } from "../lib/resultActions/catalog";
import type { GenerateItem } from "../types";
import { OtherModelCta } from "./result/OtherModelCta";
import { ResultActionRow } from "./result/ResultActionRow";
import { varyOnCanvas } from "./result/canvasVary";
import { useResultExtras } from "./result/useResultExtras";
import { useResultInfo } from "./result/useResultInfo";

interface ResultActionsProps {
  imageOverride?: GenerateItem | null;
  onAfterDeleteFocus?: () => void;
  /** For a host that unmounts these actions while the user stays on its screen (a panel that folds): a running extension goes on. */
  keepExtensionInLibrary?: boolean;
  /** Kept for the callers that pass it. The row is the same on a phone: the main actions, save, and the menu (a sheet on a touch screen). */
  compactOnPhone?: boolean;
  /** Where the row is drawn. Without it: the create screen's result, or the library's details when a result is handed in. */
  surface?: ResultSurface;
}

/**
 * The actions of one result, on the create screen under the picture and in the library's details panel: "vary" and "edit" first, "save" beside
 * them and everything else under "more" (plan 2.4). The names and the order come from the result action dictionary (`useResultActions`); what the
 * dictionary does not name (a clip's frames and continuation, ComfyUI, deleting for good) is drawn under it in the same menu. Under the row, one
 * quiet offer when a credit model could make this result again (it only moves the settings to the create form; nothing is generated).
 */
export function ResultActions({ imageOverride = null, onAfterDeleteFocus, keepExtensionInLibrary = false, surface }: ResultActionsProps) {
  const { t } = useI18n();
  const currentImage = useAppStore(selectCreateVisibleImage);
  const canvasSessionOpen = useEditSession(selectCanvasSessionOpen);
  const actionImage = imageOverride ?? currentImage;
  const info = useResultInfo();
  const extras = useResultExtras(actionImage, { keepExtensionInLibrary, onAfterDeleteFocus });
  const handlers = useMemo<ResultActionHandlers>(() => ({
    ...info.handlers,
    trash: async (item) => {
      try { await useAppStore.getState().trashHistoryItem(item); } finally { onAfterDeleteFocus?.(); }
    },
    // A result made inside the canvas is varied without leaving the canvas.
    ...(canvasSessionOpen && imageOverride ? { vary: varyOnCanvas } : {}),
  }), [info.handlers, onAfterDeleteFocus, canvasSessionOpen, imageOverride]);
  const where: ResultSurface = surface ?? (imageOverride ? "libraryInfo" : "create");
  // The canvas is already the screen while its session is open, so "area edit" has nowhere to go.
  const { groups, run } = useResultActions(actionImage, where, { handlers, hidden: canvasSessionOpen ? ["editCanvas"] : [] });
  if (!actionImage) return null;
  return (
    <div className="result-actions-block">
      <ResultActionRow groups={groups} run={run} moreLabel={t("result.more")} extraItems={extras.items} pending={extras.pending} />
      <OtherModelCta item={actionImage} />
      {info.dialog}
      {extras.dialogs}
    </div>
  );
}
