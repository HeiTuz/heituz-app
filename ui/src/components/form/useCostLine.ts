import { useCreditPlan } from "../../hooks/useCreditPlan";
import { useLaneCatalog } from "../../hooks/useLaneCatalog";
import { activeCapabilityOf } from "../../lib/capabilityFacts";
import { costLineOf, type CostLineView } from "../../lib/costLine";
import { creditSurfaceStateOf } from "../../lib/creditPlanModel";
import { IS_DEV_UI } from "../../lib/devMode";
import { generationSummary } from "../../lib/generationSummary";
import { creditsRunnable } from "../../lib/modelRowChips";
import { useMpwStore } from "../../store/mpwStore";
import { useAppStore } from "../../store/useAppStore";

/** What the form says about cost for the model it has selected: the cost line draws it, and the generate button asks whether it stops the run. */
export function useCostLine(): CostLineView {
  const billing = useAppStore((s) => activeCapabilityOf(s)?.billing ?? (!IS_DEV_UI && s.provider === "fal" ? "credits" : undefined));
  const count = useAppStore((s) => generationSummary(s, s.getResolvedSize()).count);
  const maximum = useAppStore((s) => generationSummary(s, s.getResolvedSize()).maximum);
  const provider = useAppStore((s) => s.provider);
  const mpw = useMpwStore((s) => s.enabled);
  const laneReady = useLaneCatalog().catalog?.[provider]?.status === "ready";
  const creditState = creditSurfaceStateOf(useCreditPlan());
  const runnable = creditsRunnable({ devUi: Boolean(IS_DEV_UI), laneReady, creditState });
  return costLineOf({ billing, count, maximum, mpw, creditsRunnable: runnable, creditState });
}
