import { expect, test, type Page } from "@playwright/test";
import { prepareFlowPage, serveImageAccounts } from "./fixtures/flow";
import { serveLibraryResults, shot } from "./libraryFixture";
import { applyButton, editorStep, panel } from "./_photoEditHarness";

/**
 * The retouch history (P3-H), driven with the keyboard the way a user does.
 *   While the retouch panel is open, Cmd/Ctrl+Z takes back only retouch steps: one slider drag is one step, Shift+Cmd/Ctrl+Z does it
 *   again, and with nothing left to take back the key does nothing; it does not reach the canvas drawing behind the panel. Once the
 *   panel is closed, Cmd/Ctrl+Z is the canvas's own undo again. The photo editor has no drawing: there Cmd/Ctrl+Z takes the retouch back.
 * Nothing leaves the offline preview server: the library fixture refuses every generation, edit and run.
 */

const UNDO = "ControlOrMeta+z";
const REDO = "ControlOrMeta+Shift+z";
const temperature = (page: Page) => page.getByLabel("색온도", { exact: true });
const canvasUndo = (page: Page) => page.getByRole("button", { name: "실행 취소", exact: true });

/** Drags the colour temperature slider from a quarter to three quarters of its track, in steps, and returns where it ended. */
async function dragTemperature(page: Page): Promise<string> {
  const slider = temperature(page);
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, y, { steps: 6 });
  await page.mouse.move(box.x + box.width * 0.75, y, { steps: 6 });
  await page.mouse.up();
  const value = await slider.inputValue();
  expect(value).not.toBe("0");
  return value;
}

test.beforeEach(async ({ page }) => {
  await prepareFlowPage(page);
  await serveImageAccounts(page, "chatgpt");
  // The drawing's draft save is not what this checks; keep it quiet.
  await page.route("**/api/annotations/*", (route) => (route.request().method() === "GET"
    ? route.fulfill({ json: { annotations: null } }) : route.fulfill({ json: { ok: true } })));
});

test("canvas tool: a slider drag is one retouch step, undo and redo stay in the panel, and the drawing is untouched until it closes", async ({ page }) => {
  await serveLibraryResults(page, 3);
  // The canvas opens where it always did: a double click on the picture of the create screen (a library tile's "edit" is the photo editor now).
  await page.goto("/#create");
  await page.getByRole("button", { name: "최근 결과 열기: 라이브러리 결과 0", exact: true }).click();
  await page.locator(".result-preview-frame .result-img").dblclick();
  await expect(page.locator(".canvas--mode-open")).toBeVisible();

  // One drawing on the canvas, so there is something the canvas undo could take back.
  await page.locator(".canvas-tool-picker__trigger").click();
  await page.getByRole("menuitem", { name: /펜/ }).click();
  const bounds = (await page.locator(".canvas-annotation-frame").first().boundingBox())!;
  await page.mouse.move(bounds.x + 80, bounds.y + 80);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 160, bounds.y + 110, { steps: 4 });
  await page.mouse.up();
  await expect(canvasUndo(page)).toBeEnabled();

  await page.getByRole("button", { name: "보정", exact: true }).first().click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");

  const dragged = await dragTemperature(page);
  await page.keyboard.press(UNDO);
  await expect(temperature(page)).toHaveValue("0");
  await expect(canvasUndo(page), "the drawing stays while the retouch is taken back").toBeEnabled();
  await page.keyboard.press(UNDO);
  await expect(canvasUndo(page), "nothing left to take back: the key does nothing, it does not undo the drawing").toBeEnabled();
  await page.keyboard.press(REDO);
  await expect(temperature(page)).toHaveValue(dragged);

  await page.keyboard.press(UNDO);
  await expect(temperature(page)).toHaveValue("0");
  await panel(page).getByRole("button", { name: "보정 닫기", exact: true }).click();
  await expect(panel(page)).toHaveCount(0);

  // The panel is closed: the key is the canvas's again.
  await page.keyboard.press(UNDO);
  await expect(canvasUndo(page)).toBeDisabled();
});

test("photo editor: Cmd/Ctrl+Z takes the retouch back and Shift+Cmd/Ctrl+Z does it again", async ({ page }) => {
  await serveLibraryResults(page, 3);
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await expect(panel(page).locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");

  const dragged = await dragTemperature(page);
  await page.keyboard.press(UNDO);
  await expect(temperature(page)).toHaveValue("0");
  await page.keyboard.press(REDO);
  await expect(temperature(page)).toHaveValue(dragged);
});

test("photo editor: the compare button pins the original on an assistive click (no press), and the portrait panel lists only groups with controls", async ({ page }) => {
  await serveLibraryResults(page, 3);
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await expect(panel(page).locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");
  await temperature(page).fill("30");

  const compare = panel(page).getByRole("button", { name: "원본 보기", exact: true });
  await expect(compare).toHaveAttribute("aria-pressed", "false");
  // An assistive technology activates the button with a click and no press: the pin is the same, and no 300 ms threshold decides it.
  await compare.dispatchEvent("click");
  await expect(compare).toHaveAttribute("aria-pressed", "true");
  await expect(applyButton(page), "applying while the original is shown would save the wrong picture").toBeDisabled();
  await compare.dispatchEvent("click");
  await expect(compare).toHaveAttribute("aria-pressed", "false");
  await expect(applyButton(page)).toBeEnabled();

  await panel(page).getByRole("tab", { name: "인물 보정", exact: true }).click();
  await expect(panel(page).locator("#retouch-portrait-panel .canvas-retouch__group-toggle")).toHaveCount(7);
  await shot(page, "p3h-portrait-panel.png");
});
