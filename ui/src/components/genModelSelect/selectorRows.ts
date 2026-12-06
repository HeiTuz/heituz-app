import { imageOptionSupport } from "../../lib/imageOptionSupport";
import { getImageModelOptionsForProvider, resolveCoreModelValue } from "../../lib/imageModels";
import type { LaneCatalogSnapshot } from "../../lib/laneCatalog";
import {
  CORE_PREFIX,
  buildCoreLaneGroups,
  withChipText,
  type ListGroup,
} from "../../lib/laneRows";
import { billingRowFacts, catalogHintOf, creditRowNote, creditRowsNow, type CreditRows } from "../../lib/creditRow";
import { creditRowSelectable } from "../../lib/accountStatus";
import { isCreditLane, isDevLane } from "../../lib/modelRowChips";
import { subscriptionVideoShown } from "../../lib/productPolicy";
import {
  buildCoreModelGroups,
  comfyRowsOf,
  modelChipsFor,
} from "../../lib/modelRows";
import type { LaneConnection } from "../../lib/subscriptionConnection";
import type { useGenSelection } from "./useGenSelection";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export interface SelectorRowsInput {
  readonly t: Translate;
  readonly devUi: boolean;
  readonly selection: ReturnType<typeof useGenSelection>;
  readonly laneSnapshot: LaneCatalogSnapshot;
  readonly effortInMenu: boolean;
  /** The selected rows' chips are drawn beside the selects, so their words are left out of the closed controls. */
  readonly chipsBesideSelects: boolean;
  readonly connectionOf: (lane: string) => LaneConnection;
  /** The credit rows of the shared credit read: the rows of a credit lane say what that state is. Left out: the newest shared read. */
  readonly credit?: CreditRows;
}

/** Whether this lane does video is the catalog's answer. The Grok rows route through selectVideoModel, which normalizes to a Grok id. */
function showsVideoRows(provider: string, videoModel: string | false, laneSnapshot: LaneCatalogSnapshot, devUi: boolean): boolean {
  const laneVideoCount = laneSnapshot.catalog?.[provider]?.models.video.length ?? 0;
  return subscriptionVideoShown(devUi)
    && (Boolean(videoModel) || ((provider === "grok" || provider === "grok-api") && laneVideoCount > 0));
}

function coreRows(input: SelectorRowsInput, credit: CreditRows, coreModelValue: string, isGptFamily: boolean): ListGroup[] {
  const { t, devUi, selection, laneSnapshot } = input;
  const { provider, videoModel, capabilities } = selection;
  // This select is lane-scoped (onModelChange only sets the model): keep rows for this lane so sibling-lane rows that share a
  // model value (the Gemini agy/api entries) can't shadow the right label or duplicate the list.
  const coreModels = getImageModelOptionsForProvider(provider)
    .filter((option) => option.providerHint === undefined || option.providerHint === provider);
  const chipsFor = modelChipsFor(capabilities, provider, {
    devUi,
    devLane: isDevLane(provider, capabilities),
    connection: input.connectionOf(provider),
    laneReady: laneSnapshot.catalog?.[provider]?.status === "ready",
    listLoaded: capabilities != null,
    creditState: credit.state,
  });
  return buildCoreModelGroups({
    t, provider, videoModel, coreModels, chipsFor, isGptFamily, coreModelValue,
    comfy: comfyRowsOf(provider, laneSnapshot, t),
    showVideoRows: showsVideoRows(provider, videoModel, laneSnapshot, devUi),
    reasoningEffort: selection.reasoningEffort,
  });
}

/**
 * Every model row that makes a billing claim carries its facts (`billingRowFacts`): the picker draws the value and price lines from them. A model row
 * of a credit lane says what the credit state is, or its price, after its chips (`creditRowNote`).
 */
function withRowFacts(groups: ListGroup[], input: SelectorRowsInput, credit: CreditRows): ListGroup[] {
  const { laneSnapshot, selection } = input;
  const provider = selection.provider;
  const status = laneSnapshot.catalog?.[provider]?.status ?? "disconnected";
  const purpose = selection.videoModel ? "video" : "image";
  return groups.map((group) => ({
    ...group,
    items: group.items.map((item) => {
      const facts = billingRowFacts(credit, item.chips, { id: item.value, purpose, status }, credit.hintOf(provider, item.value));
      if (!facts) return item;
      const note = item.chips?.includes("credits") ? creditRowNote(facts) : undefined;
      return { ...item, facts, ...(note ? { note: [item.note, note].filter(Boolean).join(" · ") } : {}) };
    }),
  }));
}

/** Everything the two selects list, and the value each shows. */
export function selectorRowsOf(input: SelectorRowsInput) {
  const { t, devUi, selection, laneSnapshot, connectionOf } = input;
  const { provider, imageModel, videoModel, comfyWorkflow, comfyVideoWorkflow, capabilities } = selection;
  // Lane-gated: a value the current lane does not list would render the trigger with no label at all (Select falls back to ""),
  // which is what a leftover comfy video workflow used to do under GPT.
  const coreModelValue = resolveCoreModelValue({ provider, imageModel, videoModel, comfyWorkflow, comfyVideoWorkflow });
  // The create form keeps the effort among its details (`effortInMenu` off), so the model menu is only models.
  const isGptFamily = input.effortInMenu && imageOptionSupport(provider, imageModel).has("reasoningEffort") && !videoModel;
  const providerValue = `${CORE_PREFIX}${provider}`;
  const modelValue = coreModelValue;
  const hidden = (value: string) => (input.chipsBesideSelects ? value : null);
  const credit = input.credit ?? creditRowsNow(t, devUi, catalogHintOf(laneSnapshot.catalog));
  const laneGroups = buildCoreLaneGroups({
    t, devUi, capabilities, connectionOf,
    laneCatalog: laneSnapshot.catalog ?? {},
    selectedLane: provider, credit,
  });
  // The lanes that cannot run now close the list.
  const providerGroups = withChipText([...laneGroups.filter((group) => !group.trailing), ...laneGroups.filter((group) => group.trailing)], t, hidden(providerValue));
  const modelGroups = withChipText(withRowFacts(coreRows(input, credit, coreModelValue, isGptFamily), input, credit), t, hidden(modelValue));
  // Only a credit lane that cannot be asked at all (the credit state is `unavailable`) closes its model rows; every other state is chosen.
  if (isCreditLane(provider, capabilities) && !creditRowSelectable(credit.state, devUi, laneSnapshot.catalog?.[provider]?.status === "ready")) {
    for (const group of modelGroups) for (const item of group.items) {
      item.disabled = true;
      item.sub = t("model.soon");
    }
  }
  return { providerGroups, modelGroups, providerValue, modelValue, isGptFamily };
}

/** The chips of the selected model's row, or of the selected lane's row where the model row has none to give. */
export function selectedChipsOf(rows: ReturnType<typeof selectorRowsOf>) {
  const chipsAt = (groups: ListGroup[], value: string) => groups.flatMap((group) => group.items).find((item) => item.value === value)?.chips;
  return chipsAt(rows.modelGroups, rows.modelValue) ?? chipsAt(rows.providerGroups, rows.providerValue) ?? [];
}
