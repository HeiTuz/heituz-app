import type { CreditFactKey } from "../../i18n/uiCreditState";
import type { ListGroup, ListItem } from "../../lib/laneRows";
import type { ModelChipKind } from "../../lib/modelRowChips";

/**
 * The rows of the model picker as data (B3a), built from the lists the lane and model selects already build (`laneRows`, `modelRows`). The list is
 * in two sections, "my account" and "credit models" (decision O4); a row of either has the same slots: its name, a billing badge, one line that says
 * what it is worth choosing for, and one line for its price or its state. A credit row's price line is the credit state's own words (`creditRowOf`:
 * "about N credits/image", "from about N credits", "HeiTuz sign-in needed"); an account row's says it uses no credits. The limit line is not in the
 * row: it is folded into the facts panel under the selected model (`CapabilityFacts`). A row that makes no billing claim (an effort level, a
 * ComfyUI workflow, a model no capability backs) is a plain row: its name and, at most, one line of what is known.
 * Pure: no React, no store, no request.
 */

export type RowBilling = "account" | "credits";

export interface PickerRowData {
  /** Who pays; null for a plain row. */
  readonly billing: RowBilling | null;
  readonly chips: readonly ModelChipKind[];
  /** What the row is worth choosing for; null where the row has no line. */
  readonly valueLine: string | null;
  /** The price (a credit row) or the no-credits line (an account row), after its state words; null for a plain row. */
  readonly priceLine: string | null;
  /** The folded line about the row's limit (the facts panel draws it); null for a plain row. */
  readonly limitKey: CreditFactKey | null;
  /** What a plain row says after its name (its chips as words, its reason). */
  readonly plainLine: string;
  /** The text the closed control adds after the selected name (`withChipText`). */
  readonly sub: string;
  /** The row can be asked: false for a credit row the build cannot ask at all (`unavailable`). */
  readonly selectable: boolean;
  /** The reason of a row the server locked, as a hover title. */
  readonly title: string | undefined;
}

export interface PickerOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly row: PickerRowData;
}

export interface PickerSection { readonly title?: string; readonly options: PickerOption[] }

/** The words the rows need; the caller fills them from the dictionary, `uiModelPicker` and `uiCreditState`. */
export interface PickerWords {
  readonly account: string;
  readonly credits: string;
  readonly accountPrice: string;
  readonly needsConnect: string;
  readonly value: (key: CreditFactKey) => string;
}

const billingOf = (item: ListItem): RowBilling | null =>
  item.facts?.chip === "credits" ? "credits" : item.facts?.chip === "account" ? "account" : null;

/** The price line: the credit state's words (a lane badge before them), or, for an account row, its state and then that it uses no credits. */
function priceLineOf(item: ListItem, billing: RowBilling, words: PickerWords): string {
  const note = item.note ?? "";
  if (billing === "credits") {
    const label = item.facts?.label ?? "";
    return note && !note.includes(label) ? `${note} · ${label}` : label;
  }
  const connect = item.chips?.includes("needsConnect") ? words.needsConnect : "";
  return [connect, note && note !== connect ? note : "", words.accountPrice].filter(Boolean).join(" · ");
}

export function pickerOptionOf(item: ListItem, words: PickerWords): PickerOption {
  const billing = billingOf(item);
  const facts = item.facts;
  const row: PickerRowData = {
    billing,
    chips: item.chips ?? [],
    valueLine: billing && facts?.valueKey ? words.value(facts.valueKey) : null,
    priceLine: billing ? priceLineOf(item, billing, words) : null,
    limitKey: billing ? facts?.limitKey ?? null : null,
    plainLine: item.sub ?? "",
    sub: item.sub ?? "",
    selectable: item.disabled !== true,
    title: item.title,
  };
  return { value: item.value, label: item.label, ...(item.disabled ? { disabled: true } : {}), row };
}

/**
 * The sections of a list: every row that states who pays goes under "my account" or "credit models" whatever group it was built in (the lane list
 * keeps its lanes that cannot run now at the end of their section, where they were), and a plain row stays under the group it was built under.
 */
export function pickerSectionsOf(groups: readonly ListGroup[], words: PickerWords): PickerSection[] {
  const out: PickerSection[] = [];
  const shared: Record<RowBilling, PickerSection | undefined> = { account: undefined, credits: undefined };
  const sharedAt = (billing: RowBilling): PickerSection => {
    const found = shared[billing];
    if (found) return found;
    const created: PickerSection = { title: billing === "account" ? words.account : words.credits, options: [] };
    shared[billing] = created;
    // "my account" always comes before "credit models".
    const credits = shared.credits;
    if (billing === "account" && credits) out.splice(out.indexOf(credits), 0, created);
    else out.push(created);
    return created;
  };
  for (const group of groups) {
    const plain: PickerOption[] = [];
    for (const item of group.items) {
      const option = pickerOptionOf(item, words);
      if (option.row.billing) sharedAt(option.row.billing).options.push(option);
      else plain.push(option);
    }
    if (plain.length > 0) out.push({ ...(group.label ? { title: group.label } : {}), options: plain });
  }
  return out;
}
