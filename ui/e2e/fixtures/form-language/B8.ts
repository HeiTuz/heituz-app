import { expect, type Page } from "@playwright/test";
import { serveLibraryResults } from "../../libraryFixture";
import { DESKTOP_VIEWPORT, PHONE_VIEWPORT, type FormLanguageProbe } from "./_probe";

/**
 * The form-language probes of the edit screens (plan v2 V1, V2, F12 shard of bundle B8): the tool rows are astryx buttons of the toolbar's size, 28px
 * (44px on a phone) with the control corner, 10px. The photo editor and the canvas tool are not on a screen of their own (a photo has to be chosen,
 * or a result opened), so a probe also says how it is brought up (`open`), like the dialogs' shard (B2b). `flow-edit-session.spec.ts` runs these;
 * the shared `ui-form-language.spec.ts` opens a screen by its hash and cannot reach them.
 */
export interface EditProbe extends FormLanguageProbe {
  readonly open: "photo-editor" | "canvas-tool";
}

export const probes: readonly EditProbe[] = [
  { id: "B8.editor-tool", open: "photo-editor", hash: "#photo-edit", viewport: DESKTOP_VIEWPORT, selector: ".photo-edit-editor__head [role=\"toolbar\"] button", count: "all", height: 28, radius: 10, astryx: true },
  { id: "B8.editor-tool-phone", open: "photo-editor", hash: "#photo-edit", viewport: PHONE_VIEWPORT, selector: ".photo-edit-editor__head [role=\"toolbar\"] button", count: "all", height: 44, astryx: true },
  { id: "B8.canvas-bar", open: "canvas-tool", hash: "#create", viewport: DESKTOP_VIEWPORT, selector: ".canvas-mode-topbar :is(.canvas-toolbar__zoom-button, .canvas-toolbar__zoom-value, .canvas-mode-blank, .canvas-mode-close)", count: "all", height: 28, radius: 10, astryx: true, note: "the keyboard hint's (i) is the shared InfoTip, a 24px control of its own" },
  { id: "B8.canvas-dock", open: "canvas-tool", hash: "#create", viewport: DESKTOP_VIEWPORT, selector: ".canvas-toolbar [role=\"toolbar\"] > div > button", count: "all", height: 28, radius: 10, astryx: true },
  { id: "B8.canvas-dock-phone", open: "canvas-tool", hash: "#create", viewport: PHONE_VIEWPORT, selector: ".canvas-toolbar [role=\"toolbar\"] > div > button", count: "all", height: 44, astryx: true },
];

/** Goes to the probe's screen and brings the editor or the canvas tool up the way a person does. Nothing is generated: the library fixture refuses every request. */
export async function openEditScreen(page: Page, probe: EditProbe): Promise<void> {
  await serveLibraryResults(page, 3);
  await page.goto(`/${probe.hash}`);
  if (probe.open === "photo-editor") {
    await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
    await expect(page.locator('[data-photo-edit-step="editor"]')).toBeVisible();
    return;
  }
  await page.getByRole("button", { name: "최근 결과 열기: 라이브러리 결과 0", exact: true }).click();
  await page.locator(".result-preview-frame .result-img").dblclick();
  await expect(page.locator(".canvas--mode-open")).toBeVisible();
}
