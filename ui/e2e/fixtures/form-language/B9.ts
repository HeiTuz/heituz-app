import { DESKTOP_VIEWPORT, PHONE_VIEWPORT, type FormLanguageProbe } from "./_probe";

/**
 * The form-language probes of the settings page (plan v2 V1, V2, F12 shard of bundle B9). Each probe names a control the page must draw with
 * the astryx wrappers and the size and corner the form language asks for: a row button 32px, a text field 32px with a 10px corner, a switch,
 * the tabs 32px (44px on a phone). `ui-form-language.spec.ts` (F2) runs every bundle's shard.
 */
export const probes: readonly FormLanguageProbe[] = [
  { id: "B9.settings-row-button", hash: "#settings", viewport: DESKTOP_VIEWPORT, selector: "#providers .settings-btn", height: 32, astryx: true },
  { id: "B9.settings-row-button-phone", hash: "#settings", viewport: PHONE_VIEWPORT, selector: "#providers .settings-btn", height: 44, astryx: true },
  { id: "B9.settings-tab", hash: "#settings", viewport: DESKTOP_VIEWPORT, selector: ".settings-tabbar [data-tab-value]", height: 32, astryx: true },
  { id: "B9.settings-tab-phone", hash: "#settings", viewport: PHONE_VIEWPORT, selector: ".settings-tabbar [data-tab-value]", height: 44, astryx: true },
  { id: "B9.settings-text-field", hash: "#settings", viewport: DESKTOP_VIEWPORT, desktopBridge: true, selector: ".desktop-settings__input", height: 32, radius: 10, astryx: true },
  { id: "B9.settings-switch", hash: "#settings", viewport: DESKTOP_VIEWPORT, desktopBridge: true, selector: "[data-ui-inline] [role=\"switch\"]", height: 24, astryx: true },
];
