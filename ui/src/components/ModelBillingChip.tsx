import { useI18n } from "../i18n";
import { chipLabel, type ModelChipKind } from "../lib/modelRowChips";

/** One billing chip of a model-list row (account, credits, connect needed, coming soon, not verified). */
export function ModelBillingChip({ kind }: { kind: ModelChipKind }) {
  const { t } = useI18n();
  return <li className="capability-chip" data-chip={kind}>{chipLabel(t, kind)}</li>;
}

/**
 * The chips of the selected row, drawn under the selects. A native option can only carry text, so the list says the same
 * words in each row; this strip is where they show as chips for the row in use.
 */
export function ModelBillingChips({ chips }: { chips: readonly ModelChipKind[] }) {
  const { t } = useI18n();
  if (chips.length === 0) return null;
  return (
    <ul className="capability-facts__chips model-chips" aria-label={t("capability.chipsAria")}>
      {chips.map((kind) => <ModelBillingChip key={kind} kind={kind} />)}
    </ul>
  );
}
