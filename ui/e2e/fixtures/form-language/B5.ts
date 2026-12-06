import { DESKTOP_VIEWPORT, PHONE_VIEWPORT, type FormLanguageProbe } from "./_probe";

/**
 * The form-language probes of the home and styles screens (plan v2 V1, V2, bundle B5). Home draws its four ways to start as astryx
 * ClickableCards (the card corner, 12px) and the account card's actions as astryx buttons (32px, the control corner 10px); a phone's account
 * chip sits in the home head and keeps its 44px press target; the styles screen's one button is an astryx large button (36px, 44px on a phone).
 * `ui-form-language.spec.ts` (F2) runs every bundle's shard.
 *
 * The offline preview this runs against cannot read the key list, so the home screen's account card is the "could not check" card and its one
 * action is "check again". The balance button of a connected account that holds credits needs a credit answer the preview does not give: it is
 * measured where the answer is faked (`studio-home.spec.ts`, "home leads with four cards...": 32px high, corner 10px).
 */
export const probes: readonly FormLanguageProbe[] = [
  { id: "B5.home-card", hash: "#home", viewport: DESKTOP_VIEWPORT, selector: '[data-testid="home-card-agent"]', radius: 12, astryx: true, note: "the four ways to start are astryx ClickableCards with the card corner" },
  { id: "B5.home-card-create", hash: "#home", viewport: DESKTOP_VIEWPORT, selector: '[data-testid="home-card-create"]', radius: 12, astryx: true, note: "Create runs the full width; its corner is the same card corner" },
  { id: "B5.home-account-action", hash: "#home", viewport: DESKTOP_VIEWPORT, selector: ".home-connect__action", height: 32, radius: 10, astryx: true, note: "the account card's action (check again here; connect on a server that answers)" },
  { id: "B5.phone-chip", hash: "#home", viewport: PHONE_VIEWPORT, selector: ".page-header .shell-chip__press", height: 44, note: "the phone's account chip in the home head keeps its 44px press target" },
  { id: "B5.phone-home-card", hash: "#home", viewport: PHONE_VIEWPORT, selector: '[data-testid="home-card-edit"]', radius: 12, astryx: true },
  { id: "B5.styles-button", hash: "#styles", viewport: DESKTOP_VIEWPORT, selector: ".styles-studio__primary", height: 36, radius: 10, astryx: true, note: "the screen's one button: add a photo here, put the style on once there is one" },
  { id: "B5.styles-button-phone", hash: "#styles", viewport: PHONE_VIEWPORT, selector: ".styles-studio__primary", height: 44, astryx: true, note: "44px on a phone" },
];
