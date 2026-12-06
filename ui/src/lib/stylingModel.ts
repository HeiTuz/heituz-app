import {
  STYLING_GROUP_FIELDS, STYLING_SLOTS, UPPER_POSE, composeStylingPrompt, stylingChoicesOf, stylingOf,
  type StylingGroup, type StylingSlot, type StylingSlots, type StylingSlotsData,
} from "../../../shared/workflow/styling";

/** What a styling node starts with: every option unspecified, no photos, and the prompt those two make. */
export function stylingNodeData() {
  const styling = stylingOf({});
  return { nodeType: "text-input" as const, styling, slots: {} as StylingSlotsData, prompt: composeStylingPrompt(styling, {}) };
}

/** The slots as the node stores them: the filled ones only, each as `{ referencePaths }`, in the fixed slot order. */
export const stylingSlotsData = (slots: StylingSlots): StylingSlotsData =>
  Object.fromEntries(STYLING_SLOTS.flatMap((slot) => { const paths = slots[slot]; return paths ? [[slot, { referencePaths: [...paths] }]] : []; }));

export const stylingPhotoTotal = (slots: StylingSlots): number => STYLING_SLOTS.reduce((sum, slot) => sum + (slots[slot]?.length ?? 0), 0);

/** The count the panel offers (a styling run makes up to four looks at once). */
export const STYLING_COUNTS = [1, 2, 3, 4] as const;

/** Which options a slot shows, in order; the model's free "extra" text is a textarea of its own and is not listed. */
const SLOT_GROUP: Readonly<Partial<Record<StylingSlot, StylingGroup>>> = {
  person: "person", outer: "outer", top: "top", dress: "dress", bottom: "bottom", shoes: "shoes", bag: "bag",
};

export interface StylingOptionField {
  readonly group: StylingGroup;
  readonly field: string;
  /** Every value of this option is unmeasured: only such an option is folded under the trial group. */
  readonly trial: boolean;
  /** The unmeasured values of a partly measured option: the box stays in view and these values carry the trial mark. */
  readonly trialValues: readonly string[];
  readonly values: readonly string[];
}

const fieldOf = (group: StylingGroup, field: string): StylingOptionField => {
  const choices = stylingChoicesOf(`${group}.${field}`);
  // "" is "unspecified" unless the table gives it a sentence of its own (the measured default of shoes, pose and background).
  const values = choices.some((choice) => choice.value === "") ? choices.map((choice) => choice.value) : ["", ...choices.map((choice) => choice.value)];
  const trialValues = choices.filter((choice) => choice.measure === "trial").map((choice) => choice.value);
  return { group, field, trial: choices.length > 0 && trialValues.length === choices.length, trialValues, values };
};

/** The option fields of one slot (empty for the backdrop slot, which only holds photos). */
export function slotOptionFields(slot: StylingSlot): StylingOptionField[] {
  const group = SLOT_GROUP[slot];
  return group ? STYLING_GROUP_FIELDS[group].filter((field) => !(group === "person" && field === "extra")).map((field) => fieldOf(group, field)) : [];
}

/** The whole-image options: pose and background. */
export const sceneOptionFields = (): StylingOptionField[] => STYLING_GROUP_FIELDS.scene.map((field) => fieldOf("scene", field));

/** Slots whose role sentence has not been measured: their tile carries the trial mark. */
export const STYLING_TRIAL_SLOTS: readonly StylingSlot[] = ["dress", "shoes", "bag", "backdrop"];

export interface SlotOptionGroups {
  /** The default garment worn only while the slot has no photo (default bottom, default shoes). */
  readonly fallback: readonly StylingOptionField[];
  readonly state: readonly StylingOptionField[];
  readonly fit: readonly StylingOptionField[];
  /** Options with no measured value at all. */
  readonly trial: readonly StylingOptionField[];
}

/** Which box each option goes in: the fully unmeasured ones fold away, the rest are split by what they do. */
export function groupSlotOptions(fields: readonly StylingOptionField[]): SlotOptionGroups {
  const shown = fields.filter((field) => !field.trial);
  return {
    fallback: shown.filter((field) => field.field === "fallback"),
    state: shown.filter((field) => field.field !== "fallback" && field.field !== "fit"),
    fit: shown.filter((field) => field.field === "fit"),
    trial: fields.filter((field) => field.trial),
  };
}

/** Whether an option is in effect: a default garment only while its slot has no photo (a dress also covers the bottom), every other option only with a photo. */
export function optionApplies(slot: StylingSlot, field: StylingOptionField, slots: StylingSlots, pose = ""): boolean {
  if (field.field !== "fallback") return (slots[slot]?.length ?? 0) > 0;
  // The assembled sentence leaves the default shoes out of an upper-body shot (composeStylingPrompt).
  return slot === "shoes" ? !slots.shoes?.length && pose !== UPPER_POSE : !(slots.bottom?.length || slots.dress?.length);
}

/** "Add a photo and it applies" is true of an option that needs the photo; the default garments need its absence. */
export const hasPhotoOnlyOptions = (fields: readonly StylingOptionField[]): boolean => fields.some((field) => field.field !== "fallback");
