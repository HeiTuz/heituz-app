import { DESKTOP_VIEWPORT, PHONE_VIEWPORT, type FormLanguageProbe } from "./_probe";

/**
 * The form-language probes of the create screen (plan v2 V1, V2, F12 shard of bundle B3b). The screen's head is the shell's page header; with no result
 * yet the stage is the astryx EmptyState and the form folds its other options into an astryx Collapsible; the generate button is the large control height
 * (36) with the control corner; on a phone the bar that opens the prompt sheet is 44px. `ui-form-language.spec.ts` (F2) runs every bundle's shard.
 * The sheet itself ("edit the prompt") and the two buttons of the head are checked by `flow-create-phone.spec.ts` and `ui-create-first-run.spec.ts`.
 */
export const probes: readonly FormLanguageProbe[] = [
  { id: "B3b.page-header", hash: "#create", viewport: DESKTOP_VIEWPORT, selector: ".create-workspace__header .page-header__title", astryx: true, note: "the head is the shell's PageHeader, named like the rail" },
  { id: "B3b.empty-state", hash: "#create", viewport: DESKTOP_VIEWPORT, selector: ".create-empty", astryx: true, note: "nothing made yet: the stage says what to do first" },
  { id: "B3b.more-fold", hash: "#create", viewport: DESKTOP_VIEWPORT, selector: ".create-workspace__more", astryx: true, note: "the first run folds everything but model, prompt, attach and generate" },
  { id: "B3b.generate-button", hash: "#create", viewport: DESKTOP_VIEWPORT, selector: ".create-workspace__submit .generate-btn", height: 36, radius: 10, note: "the large control height; the button itself stays the app's own markup" },
  { id: "B3b.prompt-bar", hash: "#create", viewport: PHONE_VIEWPORT, selector: ".create-bar__open", height: 44, astryx: true, note: "the phone's bar under the result opens the prompt sheet" },
];
