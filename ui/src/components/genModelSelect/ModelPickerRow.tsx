import { useI18n } from "../../i18n";
import type { PickerOption } from "./modelPickerRows";
import { Badge } from "../ui";

/**
 * One row of the model or lane list. A row that states who pays has four slots, whichever section it is in: the name, a billing badge, one line that
 * says what it is worth choosing for, and one line for its price or its state, so a credit row is not larger than an account row (invariant I6).
 * `data-row-slot` marks the slots; the row-parity test counts them. A plain row (an effort level, a ComfyUI workflow) is its name and what is known.
 */
export function ModelPickerRow({ option }: { option: PickerOption }) {
  const { t } = useI18n();
  const { row, label } = option;
  if (row.billing === null) {
    return (
      <span className="model-row model-row--plain" data-row-billing="none" title={row.title}>
        <span className="model-row__name" data-row-slot="name">{label}</span>
        {row.plainLine ? <span className="model-row__price">{row.plainLine}</span> : null}
      </span>
    );
  }
  const badge = row.billing === "credits" ? t("capability.billing.credits") : t("capability.billing.subscription");
  return (
    <span className="model-row" data-row-billing={row.billing} data-row-closed={row.selectable ? undefined : ""} title={row.title}>
      <span className="model-row__head">
        <span className="model-row__name" data-row-slot="name">{label}</span>
        <span className="model-row__badge" data-row-slot="badge"><Badge variant="neutral" label={badge} /></span>
      </span>
      <span className="model-row__value" data-row-slot="value">{row.valueLine}</span>
      <span className="model-row__price" data-row-slot="price">{row.priceLine}</span>
    </span>
  );
}
