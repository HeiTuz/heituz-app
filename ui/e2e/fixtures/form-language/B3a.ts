import { DESKTOP_VIEWPORT, type FormLanguageProbe } from "./_probe";

/**
 * The form-language probes of the model picker and the option chips (plan v2 V1, V2, F12 shard of bundle B3a). The lane and model selects of the create
 * form are the astryx Selector: the control box is 32px high with the control corner (10), and on a phone it is a 44px target. The chips under the model
 * are astryx toggle buttons (small, 28px; 44px on a phone), and the items of the footer summary are plain buttons that are 44px on a phone.
 * `ui-form-language.spec.ts` (F2) runs every bundle's shard.
 */
export const probes: readonly FormLanguageProbe[] = [
  { id: "B3a.selector", hash: "#create", viewport: DESKTOP_VIEWPORT, selector: ".gen-provider-model .model-picker__control", count: "all", height: 32, radius: 10, astryx: true },
];

/**
 * The create screen before a first result shows the model, the prompt, attach and generate and folds the rest (B3b), and on a phone the form is the sheet the
 * bar opens: a hash alone does not reach the chips, the footer summary or the phone selector. They are measured where a result and the sheet exist, in
 * `ui-model-picker.spec.ts` ("the sizes of what the form draws"; the chip's 28px desktop height is read by `ui-model-picker` too).
 */
export const deferred: readonly { readonly control: string; readonly checkedIn: string }[] = [
  { control: "the option chips (28px, 44px on a phone), the footer summary items and the selector box on a phone (44px)", checkedIn: "ui/e2e/ui-model-picker.spec.ts (a result has to exist, the phone's form is a sheet)" },
];
