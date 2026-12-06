import type { RunQuote } from "../../../shared/run/quote";
import { BASIC_IMAGE_TEMPLATE, type FormBindings } from "./basicImageForm";

/**
 * The price the create form's cost line shows before anyone presses generate (plan v2 M7, decisions-extra E10). It asks the server's read-only
 * quote (POST /api/runs/quote: nothing is submitted, held or billed, and the answer is not a plan, so nothing confirmed against it can be sent
 * back) when the form's values have sat still for a moment, and shows only the answer to the latest question. It never replaces the plan
 * dialog: the run asks the server for a plan and the user confirms that.
 *
 * Only the question, the answer's meaning and the guard against late answers live here (pure: no React, no network, no timers of its own).
 * The hook that asks is hooks/useFormQuote.ts.
 */

/** A valid 1x1 PNG, sent in place of each reference photo (the fal video preview sends the same one): a reference counts by number, not by picture. */
const ONE_PIXEL_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** How long the form must sit still before a quote is asked for (the same wait a fal video node uses). */
export const FORM_QUOTE_DEBOUNCE_MS = 400;
/** Sent with every preview quote so a server (and a test) can tell it from the call a run makes. */
export const FORM_QUOTE_HEADER = { name: "x-imggen2-purpose", value: "quote-preview" } as const;

/** What the form knows about its price right now. `none`: no quote can be had (the product build cannot price a credit model yet, or the call failed): the line falls back to the model's price hint. */
export type FormQuoteState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "quote"; readonly quote: RunQuote }
  | { readonly kind: "none" };

/** The body of the quote call for a form's values. A reference counts by number, so a photo is sent as one pixel: the price does not depend on the picture. */
export function formQuoteBody(bindings: FormBindings): Record<string, unknown> {
  const references = Array.isArray(bindings.references)
    ? bindings.references.map((reference) => (typeof reference === "string" ? ONE_PIXEL_PNG : reference))
    : undefined;
  return { template: { ...BASIC_IMAGE_TEMPLATE, bindings: { ...bindings, ...(references ? { references } : {}) } } };
}

/** The quote as far as a cost line may use it: a price in credits, or none. A quote the server could not price is no quote, never zero. */
export function quoteStateOf(quote: RunQuote): FormQuoteState {
  const priced = !quote.unavailable && quote.billing === "credits" && quote.credits !== null && Number.isFinite(quote.credits) && quote.credits > 0;
  return priced ? { kind: "quote", quote } : { kind: "none" };
}

/** Timers the loader waits with: the page's own in the app, a hand-driven one in a test. */
export interface QuoteScheduler {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface FormQuoteLoader {
  /** Asks for the quote of the form as it is when the wait is over. Whatever was asked before is dropped: its answer, when it comes, is not delivered. */
  readonly request: (key: string) => void;
  readonly cancel: () => void;
}

export interface FormQuoteLoaderOptions {
  /** The quote call. `body` is the form's values when the wait ended; null: the form is not one a quote can be asked for (nothing is asked). */
  readonly ask: (body: Record<string, unknown>, signal: AbortSignal) => Promise<RunQuote>;
  /** The form's values now, as a quote body, or null when it is not a template run. */
  readonly bodyNow: () => Record<string, unknown> | null;
  readonly deliver: (key: string, state: FormQuoteState) => void;
  readonly scheduler: QuoteScheduler;
  readonly debounceMs?: number;
}

/**
 * One loader per form: at most one answer counts, the one for the latest request, and none after `cancel`. A request waits out the debounce
 * (a newer request resets it), is answered with the quote the server gave, and any failure (a 409 PRODUCT_CREDIT_UNAVAILABLE from a product
 * build, a lost connection) is the form having no quote (`none`): the line then states the model's price hint instead, and never stops the run.
 */
export function createFormQuoteLoader(options: FormQuoteLoaderOptions): FormQuoteLoader {
  const { ask, bodyNow, deliver, scheduler, debounceMs = FORM_QUOTE_DEBOUNCE_MS } = options;
  let latest = 0;
  let timer: unknown = null;
  let controller: AbortController | null = null;
  const cancel = (): void => {
    latest += 1;
    if (timer !== null) scheduler.clear(timer);
    timer = null;
    controller?.abort();
    controller = null;
  };
  const request: FormQuoteLoader["request"] = (key) => {
    cancel();
    const mine = latest;
    timer = scheduler.set(() => {
      timer = null;
      const body = bodyNow();
      if (body === null || latest !== mine) return;
      const own = new AbortController();
      controller = own;
      const current = (): boolean => latest === mine && !own.signal.aborted;
      ask(body, own.signal).then(
        (quote) => { if (current()) deliver(key, quoteStateOf(quote)); },
        () => { if (current()) deliver(key, { kind: "none" }); },
      );
    }, debounceMs);
  };
  return { request, cancel };
}
