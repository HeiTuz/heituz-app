import { useAppStore } from "../../store/useAppStore";
import { useI18n } from "../../i18n";
import { isCreditLane, laneCapabilityOf } from "../../lib/modelRowChips";
import { Badge } from "../ui";

/**
 * Who pays for this node's run, as a badge on its heading: the user's own AI account ("My account") or HeiTuz credits. It only tells; the run
 * still asks at the plan dialog before anything is spent. A lane that is neither (a development lane) carries no badge, as in the model list.
 */
export function NodeBillingBadge({ provider }: { provider: string | null | undefined }) {
  const { t } = useI18n();
  const inherited = useAppStore((s) => s.provider);
  const capabilities = useAppStore((s) => s.modelCapabilities);
  const lane = provider ?? inherited;
  const credits = isCreditLane(lane, capabilities);
  const account = !credits && laneCapabilityOf(capabilities, lane)?.billing === "subscription";
  if (!credits && !account) return null;
  return <span className="image-node__billing" data-testid="node-billing-badge" data-billing={credits ? "credits" : "account"}>
    <Badge label={credits ? t("capability.billing.credits") : t("capability.billing.subscription")} variant="neutral" />
  </span>;
}
