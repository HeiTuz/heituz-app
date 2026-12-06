import { useState } from "react";
import { GenProviderModelSelect } from "../GenProviderModelSelect";
import { Button } from "../ui";
import { chipsText } from "../../lib/modelRowChips";
import type { ListGroup } from "../../lib/laneRows";
import { selectedChipsOf } from "../genModelSelect/selectorRows";
import { useSelectorState } from "../genModelSelect/useSelectorState";
import { useStyleRun } from "./styleRunStore";

const itemAt = (groups: readonly ListGroup[], value: string) => groups.flatMap((group) => group.items).find((item) => item.value === value);

/**
 * Which lane and model a styles run uses and who pays for it, in one line under the button (A7): the screen shows no options,
 * but what a tap spends is never hidden. "Change" opens the app's own lane and model select in place, so the user stays here.
 */
export function StylesModelLine() {
  const state = useSelectorState({ effortInMenu: false, chipStrip: true });
  const { t, rows } = state;
  const [open, setOpen] = useState(false);
  const running = useStyleRun((store) => store.state.kind === "running");
  const lane = itemAt(rows.providerGroups, rows.providerValue);
  const name = [lane?.label, itemAt(rows.modelGroups, rows.modelValue)?.label].filter(Boolean).join(" · ");
  // Who pays (account, credits, connect first), or the lane's own state when it has no chip to say it with ("disconnected").
  const billing = chipsText(t, selectedChipsOf(rows)) || lane?.sub || lane?.note || "";
  return (
    <div className="styles-studio__model">
      <p className="styles-studio__model-line">
        <span>{t("styles.madeWith", { model: name || "—" })}{billing ? <span className="styles-studio__model-billing"> · {billing}</span> : null}</span>
        <Button variant="ghost" size="sm" className="styles-studio__text-btn" aria-expanded={open} aria-controls="styles-model-select" disabled={running} onClick={() => setOpen((value) => !value)}>
          {open ? t("styles.modelDone") : t("styles.modelChange")}
        </Button>
      </p>
      {open ? <div id="styles-model-select" className="styles-studio__model-select" inert={running}><GenProviderModelSelect effortInMenu={false} /></div> : null}
    </div>
  );
}
