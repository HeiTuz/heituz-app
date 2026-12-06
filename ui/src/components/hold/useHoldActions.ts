import type { HoldDismissOrigin } from "../../../../shared/run/holdDismissal";
import { useAppStore } from "../../store/useAppStore";
import { useFormRunStore } from "../../store/formRunState";

/**
 * What a held request offers, bound to the store. "Check again" reads; "generate anew" and "remove from the list" ask first. A request made as
 * a template run (the create form) goes to the form's actions, a node of the open graph to the node's, any other to the classic
 * ones; the attempt id says which.
 */
export function useHoldActions(): {
  recheck: (attemptId: string) => void; anew: (attemptId: string) => void;
  /** Removes one request from the list (after the dialog says what that does). */
  dismiss: (attemptId: string, origin: HoldDismissOrigin) => void;
  /** Removes several; `skipped` is how many rows were left out because they are being checked. */
  dismissAll: (attemptIds: readonly string[], origin: HoldDismissOrigin, skipped?: number) => void;
} {
  const dismissHolds = useAppStore((state) => state.dismissHolds);
  const reconcile = useAppStore((state) => state.reconcileClassicHold);
  const generateAnew = useAppStore((state) => state.generateClassicAnew);
  const reconcileTemplate = useAppStore((state) => state.reconcileTemplateHold);
  const generateTemplateAnew = useAppStore((state) => state.generateTemplateAnew);
  const reconcileNode = useAppStore((state) => state.reconcileNodeHold);
  const generateNodeAnew = useAppStore((state) => state.generateNodeAnew);
  const nodeOf = (attemptId: string) => useAppStore.getState().graphNodes.find((node) => node.data.ledgerHold?.attemptId === attemptId)?.id ?? null;
  const isTemplate = (attemptId: string) => useFormRunStore.getState().templateHolds.some((entry) => entry.hold.attemptId === attemptId);
  return {
    recheck: (attemptId) => {
      const node = nodeOf(attemptId);
      void (node ? reconcileNode(node) : isTemplate(attemptId) ? reconcileTemplate(attemptId) : reconcile(attemptId));
    },
    anew: (attemptId) => {
      const node = nodeOf(attemptId);
      void (node ? generateNodeAnew(node) : isTemplate(attemptId) ? generateTemplateAnew(attemptId) : generateAnew(attemptId));
    },
    dismiss: (attemptId, origin) => { void dismissHolds([attemptId], origin); },
    dismissAll: (attemptIds, origin, skipped) => { void dismissHolds(attemptIds, origin, skipped); },
  };
}
