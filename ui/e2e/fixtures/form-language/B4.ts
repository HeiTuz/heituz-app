import { DESKTOP_VIEWPORT, PHONE_VIEWPORT, type FormLanguageProbe } from "./_probe";

/**
 * The form-language probes of the library and its results (plan v2 V1, V2, F12 shard of bundle B4). The library's two tabs are the kit's tab row
 * (32px, 44px on a phone), and the empty library's one action is the kit's button with the control corner. `ui-form-language.spec.ts` (F2) runs
 * every bundle's shard.
 *
 * The result row (vary, edit, save and the "more" trigger) is drawn only under a result, and the offline preview this spec opens holds none, so a hash
 * route cannot show it: its size (32px, 10px corner, the kit's button, 44px on a phone) is measured where a result is served, in
 * `flow-result-loop.spec.ts` ("the result row is the kit's").
 */
export const probes: readonly FormLanguageProbe[] = [
  { id: "B4.library-tab", hash: "#library", viewport: DESKTOP_VIEWPORT, selector: ".library-tabs [data-tab-value]", count: "all", height: 32, astryx: true },
  { id: "B4.library-tab-phone", hash: "#library", viewport: PHONE_VIEWPORT, selector: ".library-tabs [data-tab-value]", count: "all", height: 44, astryx: true },
  { id: "B4.library-empty-action", hash: "#library", viewport: DESKTOP_VIEWPORT, selector: ".library-empty button", height: 32, radius: 10, astryx: true, note: "the empty library's way to the create screen" },
];

export const deferred: readonly { readonly control: string; readonly checkedIn: string }[] = [
  { control: "the result row's buttons and its more trigger", checkedIn: "ui/e2e/flow-result-loop.spec.ts (a result has to be on the screen)" },
  { control: "the selection bar's bulk buttons", checkedIn: "ui/e2e/flow-library-compare.spec.ts (the selection mode needs results)" },
];
