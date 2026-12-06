import type { AttentionItem } from "../../lib/attentionItems";
import { HoldRow } from "./HoldRow";
import { ReviewItemRow } from "./ReviewRow";

/** One entry of the attention list as its row: a request in doubt gets the hold row and its verbs, a review step its two answers. */
export function AttentionRow({ item, variant, onRecheck, onAnew, onDismiss }: {
  item: AttentionItem; variant: "compact" | "full"; onRecheck: (attemptId: string) => void; onAnew: (attemptId: string) => void;
  onDismiss?: (attemptId: string) => void;
}) {
  if (item.origin === "review") return <ReviewItemRow subject={item.review} variant={variant} />;
  return <HoldRow hold={item.hold} variant={variant} anewRunning={item.anewRunning} onRecheck={onRecheck} onAnew={onAnew} onDismiss={onDismiss} />;
}
