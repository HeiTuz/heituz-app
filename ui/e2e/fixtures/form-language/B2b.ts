import type { Page } from "@playwright/test";
import { DESKTOP_VIEWPORT, PHONE_VIEWPORT, type FormLanguageProbe } from "./_probe";

/**
 * The form-language probes of the dialogs (plan v2 V1, V2, F12 shard of bundle B2b): a dialog's buttons 32px (44px on a phone), its fields 32px
 * with a 10px corner, its cards 12px. A dialog is not on a screen of its own, so a probe also says how it is brought up (`open`): the work
 * defaults from the settings, the image-settings restore from a dropped file. `ui-layer-stacking.spec.ts` runs these (the shared
 * `ui-form-language.spec.ts` opens a screen by its hash and has no way to open a dialog on it).
 */
export interface DialogProbe extends FormLanguageProbe {
  readonly open: "work-settings" | "metadata-restore";
}

export const probes: readonly DialogProbe[] = [
  { id: "B2b.dialog-button", open: "work-settings", hash: "#settings", viewport: DESKTOP_VIEWPORT, selector: '[role="dialog"] .ui-dialog__actions button', count: "all", height: 32, astryx: true },
  { id: "B2b.dialog-button-phone", open: "work-settings", hash: "#settings", viewport: PHONE_VIEWPORT, selector: '[role="dialog"] .ui-dialog__actions button', count: "all", height: 44, astryx: true },
  { id: "B2b.dialog-field", open: "work-settings", hash: "#settings", viewport: DESKTOP_VIEWPORT, selector: '[role="dialog"] .ui-select__control', count: "all", height: 32, radius: 10 },
  { id: "B2b.dialog-card", open: "metadata-restore", hash: "#create", viewport: DESKTOP_VIEWPORT, selector: ".metadata-restore__preview", radius: 12 },
];

const ONE_PIXEL_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** Goes to the probe's screen and brings its dialog up the way a person does. Nothing is generated: the one request the restore makes is answered here. */
export async function openDialog(page: Page, probe: DialogProbe): Promise<void> {
  if (probe.open === "metadata-restore") {
    await page.route("**/api/metadata/read", (route) => route.fulfill({ json: { source: "xmp", metadata: { userPrompt: "비 오는 밤의 좁은 골목", size: "1024x1024", quality: "high", model: "gpt-6-luna" } } }));
  }
  await page.goto(`/${probe.hash}`);
  if (probe.open === "work-settings") {
    await page.getByRole("button", { name: "작업 기본 설정 열기", exact: true }).click();
    await page.getByRole("dialog", { name: "작업 기본 설정" }).waitFor({ state: "visible" });
    return;
  }
  await page.locator('input[type="file"]').first().setInputFiles({ name: "metadata-fixture.png", mimeType: "image/png", buffer: ONE_PIXEL_PNG });
  await page.locator(".metadata-restore").waitFor({ state: "visible" });
}
