import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";

/**
 * I6, row parity (plan v2 6.3): the two sections of the model picker, "my account" and "credit
 * models", draw a row with the same slots: the name, a billing badge, one line for what the row is worth and one for its price or state. A credit row is
 * not larger than an account row, in any state of the credit read (the first list says it by the slots, the second by the rules that draw them: one
 * stylesheet for both, no size of its own for a billing). The rendered height of both is measured in a browser by ui/e2e/ui-model-picker.spec.ts.
 */

interface Rendered {
  /** The row of a billing in a credit state, as the markup the picker draws for it. */
  row(billing: "account" | "credits", state: string, options?: { hint?: { amount: number; basis: string } | null; needsConnect?: boolean }): string;
  /** The sections the lists show for rows given in this order, by their billing: the titles, then the values of each. */
  sections(rows: Array<{ value: string; billing: "account" | "credits" | "plain" }>): Array<{ title: string | undefined; values: string[] }>;
}

const load = (): Promise<Rendered> => loadUiModule<Rendered>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { ModelPickerRow } from "./ui/src/components/genModelSelect/ModelPickerRow.tsx";
  import { pickerOptionOf, pickerSectionsOf } from "./ui/src/components/genModelSelect/modelPickerRows.ts";
  import { billingRowFacts, creditRowsOf } from "./ui/src/lib/creditRow.ts";
  const t = (key) => key;
  const words = { account: "my account", credits: "credit models", accountPrice: "no credits", needsConnect: "connect", value: (key) => key };
  const itemOf = (billing, state, options = {}) => {
    const credit = creditRowsOf(state, t, false, () => options.hint ?? null);
    const chips = billing === "credits" ? ["credits"] : options.needsConnect ? ["needsConnect"] : ["account"];
    const facts = billingRowFacts(credit, chips, { id: "model", purpose: "image", status: "ready" }, options.hint ?? null);
    return { value: "model", label: "Model", chips, facts };
  };
  export const row = (billing, state, options) => renderToStaticMarkup(createElement(ModelPickerRow, { option: pickerOptionOf(itemOf(billing, state, options), words) }));
  export const sections = (rows) => pickerSectionsOf([{ label: "group", items: rows.map((entry) => ({ value: entry.value, label: entry.value,
    ...(entry.billing === "plain" ? { chips: ["unverified"] } : { chips: [entry.billing === "credits" ? "credits" : "account"], facts: itemOf(entry.billing, "ready").facts }) })) }], words)
    .map((section) => ({ title: section.title, values: section.options.map((option) => option.value) }));
`);

const SLOTS = ["name", "badge", "value", "price"];
const slotsOf = (html: string): string[] => [...html.matchAll(/data-row-slot="(\w+)"/g)].map((match) => match[1]!);
const STATES = ["loading", "signedOut", "betaRequired", "readyBeta", "ready", "error", "unavailable"];

test("a row of either section has the same four slots, in the same order, in every credit state", async () => {
  const view = await load();
  for (const state of STATES) {
    const account = slotsOf(view.row("account", state));
    const credits = slotsOf(view.row("credits", state));
    assert.deepEqual(account, SLOTS, `account row, ${state}`);
    assert.deepEqual(credits, SLOTS, `credit row, ${state}`);
  }
  // An account row whose account is not connected, and a credit row with a price the server states or a start, are rows of the same shape.
  assert.deepEqual(slotsOf(view.row("account", "ready", { needsConnect: true })), SLOTS);
  assert.deepEqual(slotsOf(view.row("credits", "ready", { hint: { amount: 6, basis: "firm" } })), SLOTS);
  assert.deepEqual(slotsOf(view.row("credits", "ready", { hint: { amount: 9, basis: "provisional" } })), SLOTS);
});

test("the price slot says the price of a credit row (each or from), the state where there is no price, and that an account row uses no credits", async () => {
  const view = await load();
  const price = (html: string) => html.match(/data-row-slot="price">([^<]*)</)?.[1];
  assert.equal(price(view.row("credits", "ready", { hint: { amount: 6, basis: "firm" } })), "credit.row.ready");
  assert.equal(price(view.row("credits", "ready", { hint: { amount: 9, basis: "provisional" } })), "credit.row.readyFrom");
  assert.equal(price(view.row("credits", "readyBeta", { hint: { amount: 6, basis: "firm" } })), "credit.row.readyBeta");
  assert.equal(price(view.row("credits", "signedOut")), "credit.row.signedOut");
  assert.equal(price(view.row("account", "ready")), "no credits");
  assert.equal(price(view.row("account", "signedOut")), "no credits", "an account row does not follow the credit state");
  assert.match(price(view.row("account", "ready", { needsConnect: true })) ?? "", /^connect · no credits$/);
  // "Coming soon" is the unavailable state's alone.
  for (const state of STATES) assert.equal(price(view.row("credits", state)) === "credit.row.unavailable", state === "unavailable", state);
});

test("the sections are 'my account' first, then 'credit models', whatever order the rows were built in; a row that makes no claim stays under its group", async () => {
  const view = await load();
  const sections = view.sections([
    { value: "fal", billing: "credits" }, { value: "oauth", billing: "account" }, { value: "comfy", billing: "plain" }, { value: "grok", billing: "account" },
  ]);
  assert.deepEqual(sections, [
    { title: "my account", values: ["oauth", "grok"] },
    { title: "credit models", values: ["fal"] },
    { title: "group", values: ["comfy"] },
  ]);
});

test("one stylesheet draws both sections: a row has no size, spacing or line of its own for a billing, and a line never wraps", () => {
  const css = readFileSync(new URL("../ui/src/styles/ui-model-picker.css", import.meta.url), "utf8");
  // No rule keys on the billing of a row (the closed row is dimmed, which is not a size).
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ selector: match[1]!.trim(), body: match[2]! }));
  for (const rule of rules.filter((entry) => /data-row-billing/.test(entry.selector))) assert.fail(`a rule keys on the billing: ${rule.selector}`);
  const line = rules.find((entry) => entry.selector.includes(".model-row__value"));
  assert.ok(line && /white-space:\s*nowrap/.test(line.body) && /text-overflow:\s*ellipsis/.test(line.body), "the value and price lines are one line each, with an ellipsis");
  const component = readFileSync(new URL("../ui/src/components/genModelSelect/ModelPickerRow.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(component, /billing === "credits" \?[^:]*(className|style)/, "the component does not draw a credit row another way");
});
