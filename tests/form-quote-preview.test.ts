import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { RunQuote } from "../shared/run/quote.ts";
import { costLineOf } from "../ui/src/lib/costLine.ts";
import {
  FORM_QUOTE_DEBOUNCE_MS, createFormQuoteLoader, formQuoteBody, quoteStateOf, type FormQuoteState, type QuoteScheduler,
} from "../ui/src/lib/quotePreview.ts";

/**
 * The price the create form's cost line states before anything is sent (plan v2 M7): the question a form asks (its own values, references counted by
 * number, no run's id, ceiling or hash), when it is asked (after the values sat still, only the latest answer counts), what each answer means (a price,
 * or "no quote": never zero, never a stop), and how the cost line words it. The wait is a scheduler the test drives by hand: no timer, no sleep.
 */

/** A scheduler that runs nothing by itself: `fire()` runs the one pending task. */
function manualScheduler(): QuoteScheduler & { pending: () => number; fire: () => void; lastWait: () => number | null } {
  const tasks = new Map<number, { run: () => void; ms: number }>();
  let next = 0, last: number | null = null;
  return {
    set: (run, ms) => { const id = next++; tasks.set(id, { run, ms }); last = ms; return id; },
    clear: (handle) => { tasks.delete(handle as number); },
    pending: () => tasks.size,
    lastWait: () => last,
    fire: () => { const [id, task] = [...tasks.entries()][0] ?? []; if (id === undefined || !task) throw new Error("nothing is waiting"); tasks.delete(id); task.run(); },
  };
}

const quote = (over: Partial<RunQuote> = {}): RunQuote => ({ credits: 6, basis: "exact", billing: "credits", unavailable: false, ...over });

/** An `ask` the test answers by hand, in any order. */
function manualAsk() {
  const calls: Array<{ body: Record<string, unknown>; signal: AbortSignal; resolve: (value: RunQuote) => void; reject: (error: unknown) => void }> = [];
  const ask = (body: Record<string, unknown>, signal: AbortSignal) => new Promise<RunQuote>((resolve, reject) => { calls.push({ body, signal, resolve, reject }); });
  return { ask, calls };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function loaderOf(bodyNow: () => Record<string, unknown> | null = () => ({ template: {} })) {
  const scheduler = manualScheduler();
  const { ask, calls } = manualAsk();
  const delivered: Array<[string, FormQuoteState]> = [];
  const loader = createFormQuoteLoader({ ask, bodyNow, deliver: (key, state) => { delivered.push([key, state]); }, scheduler });
  return { loader, scheduler, calls, delivered };
}

test("the form's values must sit still for 400ms before a quote is asked, and values that keep moving ask once, for the last of them", async () => {
  const { loader, scheduler, calls } = loaderOf();
  assert.equal(FORM_QUOTE_DEBOUNCE_MS, 400);
  loader.request("a");
  loader.request("ab");
  loader.request("abc");
  assert.equal(scheduler.pending(), 1, "each new value resets the wait: one timer is left");
  assert.equal(scheduler.lastWait(), 400);
  assert.equal(calls.length, 0, "nothing is asked while the values are moving");
  scheduler.fire();
  await flush();
  assert.equal(calls.length, 1, "one question, after the wait");
});

test("only the answer to the latest question is delivered; an older one that arrives late is dropped, and its request is aborted", async () => {
  const { loader, scheduler, calls, delivered } = loaderOf();
  loader.request("first");
  scheduler.fire();
  loader.request("second");
  assert.equal(calls[0]!.signal.aborted, true, "asking again drops the question in flight");
  scheduler.fire();
  calls[1]!.resolve(quote({ credits: 9, basis: "provisional" }));
  await flush();
  calls[0]!.resolve(quote({ credits: 6 }));
  await flush();
  assert.deepEqual(delivered, [["second", { kind: "quote", quote: quote({ credits: 9, basis: "provisional" }) }]], "the first answer came late and is not shown");
});

test("cancel drops the wait and the answer: nothing is asked and nothing is delivered after it", async () => {
  const { loader, scheduler, calls, delivered } = loaderOf();
  loader.request("a");
  loader.cancel();
  assert.equal(scheduler.pending(), 0);
  loader.request("b");
  scheduler.fire();
  loader.cancel();
  calls[0]!.resolve(quote());
  await flush();
  assert.deepEqual(delivered, []);
  assert.equal(calls[0]!.signal.aborted, true);
});

test("a form that is not a template run asks nothing", async () => {
  const { loader, scheduler, calls, delivered } = loaderOf(() => null);
  loader.request("classic");
  scheduler.fire();
  await flush();
  assert.deepEqual([calls.length, delivered.length], [0, 0]);
});

test("what an answer means: a price, or no quote; a refusal, a lost connection and a quote without a price are no quote, never zero credits", async () => {
  assert.deepEqual(quoteStateOf(quote()), { kind: "quote", quote: quote() });
  assert.deepEqual(quoteStateOf(quote({ credits: null })), { kind: "none" });
  assert.deepEqual(quoteStateOf(quote({ credits: 0 })), { kind: "none" }, "zero is not a price");
  assert.deepEqual(quoteStateOf(quote({ unavailable: true, credits: null })), { kind: "none" });
  assert.deepEqual(quoteStateOf(quote({ billing: "subscription", credits: null })), { kind: "none" });
  const { loader, scheduler, calls, delivered } = loaderOf();
  loader.request("product");
  scheduler.fire();
  calls[0]!.reject(Object.assign(new Error("not yet"), { status: 409, code: "PRODUCT_CREDIT_UNAVAILABLE" }));
  await flush();
  assert.deepEqual(delivered, [["product", { kind: "none" }]], "a product build that cannot price a credit model yet has no quote: the line states the model's price hint");
});

test("the question is the form's own: its values, a reference as one pixel, and nothing that starts, confirms or limits a run", () => {
  const big = "data:image/png;base64," + "A".repeat(5000);
  const body = formQuoteBody({ prompt: "a harbour", provider: "fal", model: "x", references: [big, { result: "abc123" }] });
  const text = JSON.stringify(body);
  assert.equal(text.includes(big), false, "the photo is not sent: a reference counts by number");
  assert.equal(text.includes("abc123"), true, "a stored result is a name, kept");
  assert.deepEqual(Object.keys(body), ["template"], "no request id of a run, no ceiling, no plan hash, no dry run flag");
  assert.deepEqual((body.template as { id: string }).id, "basic-image");
  const references = ((body.template as { bindings: { references: unknown[] } }).bindings).references;
  assert.equal(references.length, 2, "the count is kept");
  assert.equal(typeof references[0], "string");
  assert.deepEqual(formQuoteBody({ prompt: "p" }), { template: { id: "basic-image", version: 1, bindings: { prompt: "p" } } });
});

test("the hook asks the quote route only, marked as a preview, and never the run route or anything that submits", () => {
  const hook = readFileSync("ui/src/hooks/useFormQuote.ts", "utf8");
  assert.match(hook, /"\/api\/runs\/quote"/);
  assert.match(hook, /x-imggen2-purpose|FORM_QUOTE_HEADER/);
  assert.doesNotMatch(hook, /\/api\/runs["'`]|submitTemplateRun|planTemplateRun|expectedPlanHash|spendCap|requestId/, "it is not a plan and confirms nothing");
});

test("the cost line states the price: 'about N · balance M' for a firm quote, 'from' for a start and for the hint when no quote can be had, and plain credits with nothing to say", () => {
  const input = { billing: "credits" as const, count: 1, maximum: false, mpw: false, creditsRunnable: true, creditState: "ready" as const, balance: 70 };
  const line = (over: Record<string, unknown>) => costLineOf({ ...input, ...over });
  const firm: FormQuoteState = { kind: "quote", quote: quote({ credits: 5 }) };
  assert.deepEqual(line({ quote: firm }), { kind: "credits", price: { n: 5, basis: "firm", balance: 70 } });
  assert.deepEqual(line({ quote: { kind: "quote", quote: quote({ credits: 9, basis: "provisional" }) } }), { kind: "credits", price: { n: 9, basis: "provisional", balance: 70 } });
  assert.deepEqual(line({ quote: { kind: "quote", quote: quote({ credits: 9, basis: "upper-bound" }) } }), { kind: "credits", price: { n: 9, basis: "firm", balance: 70 } }, "an upper bound is a price the bill cannot pass");
  const hint = { amount: 6, basis: "firm" as const };
  assert.deepEqual(line({ quote: { kind: "none" }, hint }), { kind: "credits", price: { n: 6, basis: "provisional", balance: 70 } }, "no quote: the model's price as a start, never as a firm price");
  assert.deepEqual(line({ quote: { kind: "loading" }, hint: { amount: 5.2, basis: "provisional" } }), { kind: "credits", price: { n: 6, basis: "provisional", balance: 70 } }, "rounded up, never read lower");
  assert.deepEqual(line({ quote: { kind: "none" } }), { kind: "credits", price: null }, "nothing to state: the plain credits line");
  assert.deepEqual(line({ quote: { kind: "none" }, hint: { amount: 0, basis: "firm" } }), { kind: "credits", price: null }, "zero is never stated");
  assert.deepEqual(line({ quote: firm, balance: null }), { kind: "credits", price: { n: 5, basis: "firm", balance: null } });
  // A state that is not an answer keeps its own line whatever a quote says.
  assert.deepEqual(line({ creditState: "signedOut", quote: firm }), { kind: "creditsState", state: "signedOut" });
  assert.deepEqual(line({ creditState: "error", quote: firm }), { kind: "creditsState", state: "error" });
});
