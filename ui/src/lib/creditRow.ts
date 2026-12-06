import type { CreditHint, CreditRowView, LaneEntry } from "./accountStatus";
import type { LaneCatalog } from "./api-comfy";
import { activeCapabilityOf, type CapabilitySelectionState } from "./capabilityFacts";
import { creditRunStateNow, surfaceStateOfRun, type CreditSurfaceState } from "./creditPlanModel";
import type { ModelChipKind } from "./modelRowChips";
import { modelRowFactsOf, type ModelRowFacts } from "./modelRowFacts";

/**
 * A credit model whose run is guarded before anything is planned (`creditEntryStop`). In a product build that is any credit row: it can
 * only be asked while the credit state is not `unavailable` and its lane is ready (`creditRowSelectable`, `costLineStopsRun`). Every other
 * credit state (loading, signed out, not registered for the beta, a failed read) goes on to the plan dialog, which says what is missing
 * and offers the way out; nothing here sends or skips that dialog. A development build is guarded only where no plan dialog follows
 * (a classic credit lane such as KIE) and the account is not registered for the beta; otherwise it has the development price table, and
 * its own rule (the lane has to be ready) is the cost line's.
 */
export function productCreditRow(state: CapabilitySelectionState, devUi: boolean): boolean {
  const credits = state.provider === "fal" || activeCapabilityOf(state)?.billing === "credits";
  if (!devUi) return credits;
  return credits && state.provider !== "fal" && creditRunStateNow() === "betaRequired";
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/**
 * The words of a row, one literal key per case (the dictionary contract reads every `t(...)` literal; a computed key would need a
 * signature of its own). `creditRowOf` only ever answers these keys.
 */
export function creditRowText(t: Translate, row: CreditRowView): string {
  const { vars } = row;
  switch (row.labelKey) {
    case "credit.row.loading": return t("credit.row.loading");
    case "credit.row.signedOut": return t("credit.row.signedOut");
    case "credit.row.betaRequired": return t("credit.row.betaRequired");
    case "credit.row.readyBeta": return t("credit.row.readyBeta", vars);
    case "credit.row.ready": return t("credit.row.ready", vars);
    case "credit.row.error": return t("credit.row.error");
    case "credit.row.unavailable": return t("credit.row.unavailable");
    case "credit.row.readyFrom": return t("credit.row.readyFrom", vars);
    case "credit.row.readyBetaFrom": return t("credit.row.readyBetaFrom", vars);
    case "credit.row.readyNoPrice": return t("credit.row.readyNoPrice");
    case "credit.row.readyBetaNoPrice": return t("credit.row.readyBetaNoPrice");
    case "credit.cost.account": return t("credit.cost.account");
    default: return t("cost.line.unknown");
  }
}

/**
 * How the lists read a credit row: the credit state, and the row (its facts and the words of its price line) of one lane or model in
 * it. The lists only ask, so every credit row says what the one decision (`creditRowOf`, through `modelRowFactsOf`) says.
 */
export interface CreditRows {
  /** The credit state of the shared read (`AccountStatus.credits.state`). */
  readonly state: CreditSurfaceState;
  /** The row of a lane or a model of it, with the price the server states for it (null: none yet). */
  readonly rowOf: (lane: LaneEntry, hint: CreditHint | null) => ModelRowFacts & { readonly label: string };
  /** The price hint of a model of a lane (`modelId` null: of the lane itself, which has none). */
  readonly hintOf: (laneId: string, modelId: string | null) => CreditHint | null;
}

export function creditRowsOf(state: CreditSurfaceState, t: Translate, devUi: boolean, hintOf: CreditRows["hintOf"] = () => null): CreditRows {
  return {
    state, hintOf,
    rowOf: (lane, hint) => {
      const row = modelRowFactsOf({ credits: { state, balance: null } }, lane, hint, devUi);
      return { ...row, label: creditRowText(t, row) };
    },
  };
}

/** What a row of the picker states: its facts (`modelRowFactsOf`) and the words of its price line. */
export type RowFacts = ModelRowFacts & { readonly label: string };

/**
 * The facts of a row by the chips it carries: a credit row (`credits`, with or without `soon`) says what the credit state is or its price; a row on the
 * user's own account (`account`, or `needsConnect`, an account row whose account is not connected) says it uses no credits. A row with neither chip makes
 * no billing claim (a video or ComfyUI row no capability backs, a development lane): no facts. Both billings are one shape, so the two sections of the
 * picker have the same slots.
 */
export function billingRowFacts(
  credit: CreditRows, chips: readonly ModelChipKind[] | undefined, lane: { readonly id: string; readonly purpose: "image" | "video"; readonly status: LaneEntry["status"] }, hint: CreditHint | null,
): RowFacts | undefined {
  if (!chips) return undefined;
  if (chips.includes("credits")) return credit.rowOf({ ...lane, billing: "credits" }, hint);
  if (chips.includes("account") || chips.includes("needsConnect")) return credit.rowOf({ ...lane, billing: "subscription" }, null);
  return undefined;
}

/** The credit rows of the newest shared read of the credit plan (`useCreditPlan` keeps it current; a list that follows the plan re-renders with it). */
export const creditRowsNow = (t: Translate, devUi: boolean, hintOf?: CreditRows["hintOf"]): CreditRows =>
  creditRowsOf(surfaceStateOfRun(creditRunStateNow()), t, devUi, hintOf);

/**
 * The price hints the lane catalog carries (`LaneCatalogEntry.creditHints`, by model id): what a credit row states as its price. A lane
 * or a model with no entry has none, and its row says only that it uses credits.
 */
export const catalogHintOf = (catalog: LaneCatalog | null | undefined): CreditRows["hintOf"] =>
  (laneId, modelId) => (modelId === null ? null : catalog?.[laneId]?.creditHints?.[modelId] ?? null);

const PLAIN_ROW_KEYS: ReadonlySet<string> = new Set(["credit.row.readyNoPrice", "credit.row.readyBetaNoPrice", "credit.row.unavailable"]);

/**
 * The words a credit row adds after its chips: what its credit state is, or its price. Nothing where there is nothing more to say: a
 * ready row with no price is the "credits" chip, and a row that cannot be asked is the "coming soon" chip.
 */
export function creditRowNote(row: CreditRowView & { readonly label: string }): string | undefined {
  return PLAIN_ROW_KEYS.has(row.labelKey) ? undefined : row.label;
}
