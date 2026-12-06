import type { CreditFactKey } from "../i18n/uiCreditState";
import { creditRowOf, type CreditHint, type CreditRowView, type CreditStatusInput, type LaneEntry } from "./accountStatus";

/**
 * What one row of the model list states, as data: the billing chip, whether it can be chosen, the words of its price line (the
 * category `creditRowOf` names), the one line that says what the row is worth, the price the server states for it, and the folded
 * line that says its limit. Both sections of the list (the user's own account, credits) are the same shape, so the rows of the two
 * have the same slots, and a screen that draws them cannot leave one of them without a price line.
 *
 * The state of a credit row comes from `creditRowOf` and nothing here decides it again. The words of `valueKey` and `limitKey` are in
 * i18n/uiCreditState.ts (`uiCreditFactText`); `labelKey` is a dictionary key. Pure: no React, no store, no request. Today the model list
 * reads only the label and `selectable` (the row's words and whether it is off); drawing the value and limit slots is the model picker's (B3a).
 */
export interface ModelRowFacts {
  /** `unknown`: a lane billed through neither the account nor credits (a development lane): its price line says the cost is not known. */
  readonly chip: CreditRowView["chip"];
  /** Only a credit row that cannot be asked at all is off (`creditRowOf`). */
  readonly selectable: boolean;
  readonly labelKey: string;
  readonly vars?: Record<string, number>;
  /** What the row is worth choosing for, in one line; null for a lane that has no line (a development lane). */
  readonly valueKey: CreditFactKey | null;
  /** The price the server states for the row (`firm`, or `provisional`: a start); null when it states none. */
  readonly hint: CreditHint | null;
  /** The folded line about the row's limit; null for a lane that has none. */
  readonly limitKey: CreditFactKey | null;
}

export function modelRowFactsOf(s: CreditStatusInput, lane: LaneEntry, hint: CreditHint | null, devUi: boolean): ModelRowFacts {
  const row = creditRowOf(s, lane, hint, devUi);
  const base = { chip: row.chip, selectable: row.selectable, labelKey: row.labelKey, ...(row.vars ? { vars: row.vars } : {}) };
  if (row.chip === "account") return { ...base, valueKey: "valueAccount", hint: null, limitKey: "limitAccount" };
  if (row.chip === "unknown") return { ...base, valueKey: null, hint: null, limitKey: null };
  // A price is stated only by a row that can show one: not by a closed or unanswered one (a hint then would be a price the row does not show).
  const priced = row.labelKey === "credit.row.ready" || row.labelKey === "credit.row.readyBeta" || row.labelKey === "credit.row.readyFrom" || row.labelKey === "credit.row.readyBetaFrom";
  return {
    ...base, valueKey: "valueCredits", hint: priced ? hint : null,
    limitKey: priced && hint?.basis === "provisional" ? "limitFrom" : "limitCredits",
  };
}
