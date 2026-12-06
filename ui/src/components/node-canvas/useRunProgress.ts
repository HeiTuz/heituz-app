import { useEffect, useState } from "react";
import { getRunByRequestId } from "../../lib/api-runs";
import { stepOutcome } from "../../lib/nodeRunPlan";

const POLL_MS = 1000;

export interface RunProgress { readonly done: number; readonly total: number }

/** Steps of the run that have ended. A read that fails keeps the last count: the store's own follow decides how the run ends. */
export function useRunProgress(requestId: string | null): RunProgress | null {
  const [progress, setProgress] = useState<RunProgress | null>(null);
  useEffect(() => {
    setProgress(null);
    if (!requestId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const run = await getRunByRequestId(requestId).catch(() => null);
      if (!active) return;
      if (run?.steps.length) setProgress({ done: run.steps.filter((step) => stepOutcome(step) !== "working").length, total: run.steps.length });
      timer = setTimeout(() => void read(), POLL_MS);
    };
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [requestId]);
  return progress;
}
