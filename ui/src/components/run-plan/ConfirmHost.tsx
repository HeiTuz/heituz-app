import { useAppStore } from "../../store/useAppStore";
import { RunPlanDialog } from "./RunPlanDialog";
import { useConfirmDialog } from "./useConfirmDialog";

/**
 * Mounted once in the app: shows whatever `askConfirm` is waiting on. Each ask gets its own dialog (the key), and a plan that
 * cannot be confirmed because a step it reads is in doubt can take the user to the sheet that lists what needs a check.
 */
export function ConfirmHost() {
  const { model, askId, settle } = useConfirmDialog();
  const openHoldCenter = useAppStore((state) => state.openHoldCenter);
  return model ? <RunPlanDialog key={askId} model={model} onSettle={settle} onOpenHolds={openHoldCenter} /> : null;
}
