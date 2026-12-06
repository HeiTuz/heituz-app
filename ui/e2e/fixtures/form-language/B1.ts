import { DESKTOP_VIEWPORT, PHONE_VIEWPORT, type FormLanguageProbe } from "./_probe";

/**
 * The form-language probes of the shell (plan v2 V1, V2, F12 shard of bundle B1). The desktop rail is the astryx SideNav: an icon strip 48px wide
 * (56px at most) whose items are 32px squares with the control corner; the phone bar's tabs are 44px (the bar is the app's own, so no astryx
 * class). `ui-form-language.spec.ts` (F2) runs every bundle's shard.
 */
export const probes: readonly FormLanguageProbe[] = [
  { id: "B1.rail-strip", hash: "#home", viewport: DESKTOP_VIEWPORT, selector: ".nav-rail:not(.nav-rail--mobile)", width: 48, astryx: true, note: "the icon strip; 56px is the most the plan allows" },
  { id: "B1.rail-item", hash: "#home", viewport: DESKTOP_VIEWPORT, selector: ".nav-rail__item", count: "all", height: 32, width: 32, radius: 10, astryx: true },
  { id: "B1.phone-tab", hash: "#home", viewport: PHONE_VIEWPORT, selector: ".nav-rail--mobile .nav-rail__btn", height: 44, note: "the phone bar is the app's own markup, not astryx" },
];
