import { useEffect, useMemo, useState } from "react";
import { useCreditPlan } from "./useCreditPlan";
import { useLaneCatalog } from "./useLaneCatalog";
import { creditPriceOf, type CreditPrice } from "../lib/costLine";
import { catalogHintOf } from "../lib/creditRow";
import { FORM_QUOTE_HEADER, createFormQuoteLoader, formQuoteBody, type FormQuoteState } from "../lib/quotePreview";
import { jsonFetch } from "../lib/api-core";
import { bindingsKeyOf } from "../lib/basicImageForm";
import type { RunQuote } from "../../../shared/run/quote";
import { createRouteOf } from "../store/storeFormRun";
import { useAppStore } from "../store/useAppStore";

/** The read-only quote of POST /api/runs/quote, marked as a preview. Nothing is submitted and the answer is never used to confirm a run. */
const askQuote = (body: Record<string, unknown>, signal: AbortSignal): Promise<RunQuote> =>
  jsonFetch<RunQuote>("/api/runs/quote", {
    method: "POST", headers: { "Content-Type": "application/json", [FORM_QUOTE_HEADER.name]: FORM_QUOTE_HEADER.value }, body: JSON.stringify(body), signal,
  });

const BROWSER_SCHEDULER = { set: (run: () => void, ms: number) => setTimeout(run, ms), clear: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) };

/** The form's values as one string (a reference reduced to its length and hash), empty when the form's request is not a template run. */
function useFormKey(): string {
  return useAppStore((state) => {
    const route = createRouteOf(state);
    return route.kind === "template" ? bindingsKeyOf(route.bindings) : "";
  });
}

/**
 * The price of what the form would send now (plan v2 M7). `enabled` is whether the cost line has a use for a price at all (a credit model whose
 * credit state is an answer): otherwise nothing is asked. It asks again when the values change, after they have sat still for a moment, and says
 * `loading` until the answer to the current values arrives; an answer to older values is dropped. The quote is the form's own call, never the
 * run's: it carries no request id of the run, and a run is planned and confirmed on its own (the plan dialog).
 */
export function useFormQuote(enabled: boolean): FormQuoteState {
  const key = useFormKey();
  const asked = enabled && key !== "" ? key : null;
  const [answer, setAnswer] = useState<{ readonly key: string; readonly state: FormQuoteState } | null>(null);
  const loader = useMemo(() => createFormQuoteLoader({
    ask: askQuote,
    bodyNow: () => { const route = createRouteOf(useAppStore.getState()); return route.kind === "template" ? formQuoteBody(route.bindings) : null; },
    deliver: (answeredKey, state) => setAnswer({ key: answeredKey, state }),
    scheduler: BROWSER_SCHEDULER,
  }), []);
  useEffect(() => {
    if (asked === null) { loader.cancel(); return; }
    loader.request(asked);
    return () => loader.cancel();
  }, [asked, loader]);
  if (asked === null) return { kind: "idle" };
  return answer?.key === asked ? answer.state : { kind: "loading" };
}

/**
 * What the cost line of a credit model states as its price: the quote's, or when no quote can be had the model's price hint as a start, with the balance of
 * the shared credit read. `enabled` is whether the line is a credit model in an answered state (the line's own category says so): otherwise nothing is
 * asked and there is no price. Null: nothing to state, and the line says only that the model uses credits.
 */
export function useCreditPrice(enabled: boolean): CreditPrice | null {
  const quote = useFormQuote(enabled);
  const answer = useCreditPlan();
  const catalog = useLaneCatalog().catalog;
  const provider = useAppStore((state) => state.provider);
  const model = useAppStore((state) => state.imageModel);
  if (!enabled) return null;
  const balance = answer && (answer.state === "ready" || answer.state === "ready-beta") ? answer.view.balance.available : null;
  return creditPriceOf({ quote, balance, hint: catalogHintOf(catalog)(provider, model) });
}
