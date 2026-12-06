import { DESKTOP_VIEWPORT, PHONE_VIEWPORT, type FormLanguageProbe } from "./_probe";

/**
 * The form-language probes of the workflow screen (plan v2 V1, V2, F12 shard of bundle B7a): the run bar's buttons and selects are the field height
 * (32px, 44px on a phone) with the control corner (10px), the buttons drawn by astryx; the sidebar's tabs are a touch target on a phone. The bar is
 * on the screen from the first frame, so the shared `ui-form-language.spec.ts` finds it by the hash alone.
 */
export const probes: readonly FormLanguageProbe[] = [
  { id: "B7a.run-button", hash: "#node", viewport: DESKTOP_VIEWPORT, selector: ".node-run-bar .node-run-bar__row button", count: "all", height: 32, radius: 10, astryx: true },
  { id: "B7a.run-select", hash: "#node", viewport: DESKTOP_VIEWPORT, selector: ".node-run-bar .ui-select__control", count: "all", height: 32, radius: 10 },
  { id: "B7a.run-button-phone", hash: "#node", viewport: PHONE_VIEWPORT, selector: ".node-run-bar .node-run-bar__row button", count: "all", height: 44, astryx: true },
  { id: "B7a.run-select-phone", hash: "#node", viewport: PHONE_VIEWPORT, selector: ".node-run-bar .ui-select__control", count: "all", height: 44, radius: 10 },
  { id: "B7a.sidebar-tab-phone", hash: "#node", viewport: PHONE_VIEWPORT, selector: ".node-studio-sidebar__tab", count: "all", height: 44 },
];
