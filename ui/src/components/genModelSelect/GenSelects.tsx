import { useI18n } from "../../i18n";
import { uiCreditFactText } from "../../i18n/uiCreditState";
import { uiModelPickerText } from "../../i18n/uiModelPicker";
import { pickerSectionsOf, type PickerOption, type PickerSection, type PickerWords } from "./modelPickerRows";
import { Selector, type SelectorOption } from "../ui";
import { ModelPickerRow } from "./ModelPickerRow";
import type { useSelectorState } from "./useSelectorState";

type State = ReturnType<typeof useSelectorState>;

const renderRow = (option: SelectorOption) => <ModelPickerRow option={option as PickerOption} />;

/** The sections the lane list and the model list show: "my account" and "credit models", and what is not a billing claim under its own header. */
export function useModelPickerSections(state: State): { providers: PickerSection[]; models: PickerSection[] } {
  const { t, locale } = useI18n();
  const words: PickerWords = {
    account: uiModelPickerText(locale, "sectionAccount"),
    credits: uiModelPickerText(locale, "sectionCredits"),
    accountPrice: uiModelPickerText(locale, "accountPrice"),
    needsConnect: t("model.needsConnect"),
    value: (key) => uiCreditFactText(locale, key),
  };
  return { providers: pickerSectionsOf(state.rows.providerGroups, words), models: pickerSectionsOf(state.rows.modelGroups, words) };
}

/**
 * The lane select and the model select, on the astryx Selector (decision E13): `id` and the test id are on the trigger, a click opens the list (a
 * popover; the bottom sheet on a compact touch screen), a row is a `role="option"`. The closed control names the selected row and, after it, what the
 * old select said there (the chips as words, or the reasoning level); the open list says who pays, what it is worth and what it costs on each row.
 */
export function GenSelects({ state }: { state: State }) {
  const { t, provider, rows, handlers, currentEffort } = state;
  const sections = useModelPickerSections(state);
  const closedSub = (option: SelectorOption, effort: string | undefined) => {
    const sub = effort ?? (option as PickerOption).row.sub;
    return sub ? <span className="model-trigger__sub">· {sub}</span> : null;
  };
  return (
    <>
      <Selector
        id="sidebar-generation-provider"
        data-testid="sidebar-generation-provider"
        className="gen-provider-model__select gen-provider-model__select--provider"
        controlClassName="model-picker__control"
        label={t("model.providerLabel")}
        isLabelHidden
        sections={sections.providers}
        value={rows.providerValue}
        onChange={handlers.onProviderChange}
        renderOption={renderRow}
        renderValue={(option) => <span className="model-trigger"><span className="model-trigger__label">{option.label}</span></span>}
      />
      <Selector
        id="sidebar-generation-model"
        data-testid="sidebar-generation-model"
        className="gen-provider-model__select gen-provider-model__select--model"
        controlClassName="model-picker__control"
        label={t("model.modelLabel")}
        isLabelHidden
        sections={sections.models}
        value={rows.modelValue}
        onChange={handlers.onModelChange}
        placeholder={provider === "comfy" ? t("model.chooseModel") : undefined}
        renderOption={renderRow}
        renderValue={(option) => <span className="model-trigger"><span className="model-trigger__label">{option.label}</span>{closedSub(option, rows.isGptFamily && currentEffort ? currentEffort.shortLabel : undefined)}</span>}
      />
    </>
  );
}
