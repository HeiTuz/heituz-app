import type { FormLanguageProbe } from "./_probe";

/**
 * Form-language probe shard of bundle B0 (shared controls): the shared controls as they appear on a screen today (plan v2 2.1 and 1.3 V2: height
 * 28/32/36, control radius 10, 1px edge), measured by `ui-form-language.spec.ts` (F2). A control no screen draws yet cannot be probed on a screen;
 * those are in `B0_DEFERRED` with where they are checked meanwhile.
 */
export const probes: readonly FormLanguageProbe[] = [
  {
    id: "B0.select-field",
    // Not #create: with no result yet the create form folds its options under "More" (B3b), so its selects are not on the screen to measure.
    // The library's filter and sort selects are the field-shaped native selects that are always on the screen.
    hash: "#library",
    // The native select of controls/Select in the field's shape. The provider and model selects of the sidebar (.gen-provider-model) carry their
    // own radius and edge in canvas-accordion.css, which moves with the bundle that owns it, so they are not part of this probe.
    selector: ".ctl-select__trigger:not(.gen-provider-model *)",
    count: "all",
    height: 32, radius: 10, borderWidth: 1,
  },
  {
    id: "B0.switch-track",
    hash: "#settings",
    selector: ".astryx-switch",
    count: "all",
    // The astryx switch's own track (md). astryx draws it 40x24; the app has no `sm` switch on a screen (a Toggle has no size).
    height: 24, width: 40,
    astryx: true,
  },
  { id: "B0.segmented-control", hash: "#settings", selector: ".astryx-segmented-control", count: "all", height: 32, radius: 10, astryx: true },
  { id: "B0.segmented-item", hash: "#settings", selector: ".astryx-segmented-control-item", count: "all", height: 24, radius: 6, astryx: true },
  {
    id: "B0.control-lg",
    hash: "#asset-gen",
    // The large step of the control height (--control-h-lg). The asset generator's main button is the screen's one control that uses it.
    selector: ".assetgen-generate",
    height: 36,
  },
];

/** Shared controls with no screen that draws them today, and where each is checked until one does. */
export const B0_DEFERRED: readonly { readonly control: string; readonly checkedIn: string }[] = [
  { control: "ToggleButton / controls/Chip (md 32, sm 28)", checkedIn: "tests/ui-primitives-form.test.ts (markup); no screen renders a Chip yet" },
  { control: "Switch sm (28)", checkedIn: "not used: controls/Toggle has no size, and astryx draws the sm track 32x20" },
];
