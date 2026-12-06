import { useEffect, useRef } from "react";
import { classicReasonsOf, bindingsKeyOf, type ClassicReason } from "../../lib/basicImageForm";
import { runIsMoving } from "../../lib/nodeRunPlan";
import { useFormRunStore } from "../../store/formRunState";
import { createRouteOf, dismissEndedRun, formSourceOf } from "../../store/storeFormRun";
import { useAppStore } from "../../store/useAppStore";

/**
 * Why the form's request is not a template run, as the screen shows it: empty while it is one. The selector returns the reasons
 * joined, a plain string, so a store change that leaves them as they were does not draw the form again.
 */
export function useClassicReasons(): ClassicReason[] {
  const joined = useAppStore((state) => classicReasonsOf(formSourceOf(state)).join(","));
  return joined ? (joined.split(",") as ClassicReason[]) : [];
}

/** The same values are already being generated: the generate button waits (the server has no node to lock for a template run). */
export function useSameRequestInFlight(): boolean {
  const active = useFormRunStore((state) => state.active);
  return useAppStore((state) => {
    if (Object.keys(active).length === 0) return false;
    const route = createRouteOf(state);
    return route.kind === "template" && bindingsKeyOf(route.bindings) in active;
  });
}

/** The values the form would send now, as one string; empty when the form's request is not a template run. */
function useFormWish(): string {
  return useAppStore((state) => {
    const route = createRouteOf(state);
    return route.kind === "template" ? bindingsKeyOf(route.bindings) : "";
  });
}

/**
 * A run that has ended is put away from the step bar once the form's values move off the ones it showed when the run ended: the
 * bar must not keep speaking of a request the form no longer describes. A run still going is never put away.
 */
export function useDismissEndedRunOnFormChange(): void {
  const wish = useFormWish();
  const run = useFormRunStore((state) => state.run);
  const seen = useRef<{ requestId: string; wish: string } | null>(null);
  const requestId = run?.requestId ?? null;
  const ended = run !== null && !runIsMoving(run);
  useEffect(() => {
    if (requestId === null || !ended) { seen.current = null; return; }
    if (seen.current?.requestId !== requestId) seen.current = { requestId, wish };
    else if (seen.current.wish !== wish) dismissEndedRun();
  }, [requestId, ended, wish]);
}
