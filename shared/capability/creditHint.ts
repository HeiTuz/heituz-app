/**
 * What the server says one image costs on a model row, before any run is planned: `firm` is a price, `provisional` is a start
 * (a token-priced model can cost more with a long prompt or reference images). Keys are model ids, the id of the picker row.
 * A model the server cannot price has no entry; an amount is never 0 for "unknown".
 */
export interface CreditHint {
  readonly amount: number;
  readonly basis: "firm" | "provisional";
}

/** Hints by model id. */
export type CreditHints = Readonly<Record<string, CreditHint>>;
