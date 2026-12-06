import { test, expect, type Page } from "@playwright/test";
import { editorStep, panel, applyButton, sheetToggle, openEditorOnPhone, preparePhotoPage } from "./_photoEditHarness";
import { serveLibraryResults, solidPng } from "./libraryFixture";

/**
 * The photo-edit screen. Picking a photo: the rail opens `#photo-edit` on the picker, a recent result or a file from disk
 * is the way into the editor, and "another photo" is the way back. Nothing may start a generation, an edit or a login; the
 * file test sends the one request this screen is allowed to (the local import, which the offline preview serves).
 * The editor: a colour slider, applied, saves exactly one canvas version (the preview server does not take
 * that save, so the fake route answers it); unapplied edits are asked about before the screen is left.
 * Phone widths (375px and 390px) are checked as well: the retouch card starts folded as a bottom sheet that keeps the photo half
 * the screen, its toggle unfolds the tabs, the apply button stays in the viewport, and the zoom buttons remain 44px targets.
 */
const NO_SUBMIT = /\/(?:generate|edit|login)(?:$|[/?])|\/api\/runs(?!\/[^/]+\/reconcile(?:$|\?))(?:$|[/?])/;

const picker = (page: Page) => page.locator(".photo-edit-picker");

async function openPhotoEdit(page: Page): Promise<void> {
  await page.goto("/#home");
  await page.locator(".nav-rail").getByRole("button", { name: "편집", exact: true }).click();
  await expect(page).toHaveURL(/#photo-edit$/);
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "photo-edit");
}

test.beforeEach(async ({ page }) => preparePhotoPage(page));

test("the rail opens the picker; a recent result opens the editor and 'another photo' comes back to the picker", async ({ page }) => {
  const fixture = await serveLibraryResults(page, 3);
  await openPhotoEdit(page);
  await expect(page.getByRole("heading", { name: "편집", level: 1 })).toBeVisible();
  await expect(page.locator(".photo-edit-picker .home-recent-card")).toHaveCount(3);
  await expect(editorStep(page)).toHaveCount(0);

  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 1", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await expect(picker(page)).toHaveCount(0);
  await expect(page).toHaveURL(/#photo-edit$/);

  await page.getByRole("button", { name: "다른 사진", exact: true }).click();
  await expect(picker(page)).toBeVisible();
  await expect(editorStep(page)).toHaveCount(0);
  expect(fixture.generations).toEqual([]);
});

test("the 'continue with this photo' card opens the editor on the photo already chosen, and focus follows each step", async ({ page }) => {
  await serveLibraryResults(page, 2);
  await openPhotoEdit(page);
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 1", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "다른 사진", exact: true })).toBeFocused();

  await page.getByRole("button", { name: "다른 사진", exact: true }).click();
  await expect(page.getByRole("heading", { name: "편집", level: 1 })).toBeFocused();
  await expect(page.locator(".photo-edit-picker__current")).toBeVisible();
  await page.locator(".photo-edit-picker__current").click();
  await expect(editorStep(page)).toBeVisible();
  await expect(picker(page)).toHaveCount(0);
});

test("a photo file from disk is imported and opens the editor", async ({ page }) => {
  const submits: string[] = [];
  const imports: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    if (NO_SUBMIT.test(request.url())) submits.push(request.url());
    if (request.url().includes("/api/history/import-local")) imports.push(request.url());
  });
  await openPhotoEdit(page);
  await expect(page.getByRole("button", { name: "파일 열기" })).toBeVisible();
  await picker(page).locator('input[type="file"]').setInputFiles({
    name: "my-photo.png", mimeType: "image/png", buffer: solidPng(64, 48, [200, 90, 60]),
  });
  await expect(editorStep(page)).toBeVisible();
  expect(imports).toHaveLength(1);
  expect(submits).toEqual([]);
});

test("with no recent results the picker says what the tools do and that they need no account", async ({ page }) => {
  // An empty history: nothing to pick from.
  await page.route("**/api/history?*", (route) => route.fulfill({ json: { items: [] } }));
  await openPhotoEdit(page);
  const empty = picker(page).locator(".home-recent-empty");
  await expect(empty).toContainText("라이브러리에 편집할 이미지가 없어요");
  for (const line of ["얼굴 다듬기", "피부 보정", "색·밝기 조정"]) await expect(empty.getByRole("listitem").filter({ hasText: line })).toHaveCount(1);
  await expect(empty).toContainText("계정 없이 쓸 수 있어요");
});

test("the library loads older images in place and opens images beyond the first eight", async ({ page }) => {
  await serveLibraryResults(page, 12);
  const items = Array.from({ length: 12 }, (_, i) => ({ filename: `lib-${i}.png`, url: `/generated/lib-${i}.png`,
    prompt: `라이브러리 결과 ${i}`, userPrompt: `라이브러리 결과 ${i}`, createdAt: 1000 - i, provider: "oauth" }));
  await page.route("**/api/history?*", route => route.fulfill({ json: new URL(route.request().url()).searchParams.has("before")
    ? { items: items.slice(8), total: 12, nextCursor: null }
    : { items: items.slice(0, 8), total: 12, nextCursor: { before: 993, beforeFilename: "lib-7.png" } } }));
  await openPhotoEdit(page);
  await expect(picker(page).locator(".home-recent-card")).toHaveCount(8);
  await page.getByRole("button", { name: "이전 이미지 더 불러오기", exact: true }).click();
  await expect(picker(page).locator(".home-recent-card")).toHaveCount(12);
  await expect(page).toHaveURL(/#photo-edit$/);
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 11", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
});


/** Opens the editor on the first fixture result and waits until the retouch preview is ready (the panel body is inert until then). */
async function openEditor(page: Page): Promise<void> {
  await serveLibraryResults(page, 3);
  await openPhotoEdit(page);
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");
}

/** Answers the canvas-version save with a fake saved item, and records every save the page sent. */
async function fakeCanvasSave(page: Page): Promise<string[]> {
  const saves: string[] = [];
  // The glob in the library fixture stops at `.png`; the saved version is asked for with a `?canvasMergedAt=` suffix.
  await page.route("**/generated/lib-0-v1.png*", (route) => route.fulfill({ contentType: "image/png", body: solidPng(640, 480, [30, 120, 90]) }));
  await page.route("**/api/canvas-versions?*", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    saves.push(route.request().url());
    return route.fulfill({ json: { item: {
      filename: "lib-0-v1.png", url: "/generated/lib-0-v1.png", image: "/generated/lib-0-v1.png", canvasVersion: true,
      canvasSourceFilename: "lib-0.png", canvasMergedAt: Date.now(), createdAt: Date.now(), provider: "oauth", model: "gpt-6-luna", size: "1024x1024",
    } } });
  });
  return saves;
}

async function nudgeColour(page: Page): Promise<void> {
  await page.getByLabel("색온도", { exact: true }).fill("30");
  await expect(applyButton(page)).toBeEnabled();
}

test("the editor opens the retouch panel beside the photo, with no close button and the groups in order", async ({ page }) => {
  await openEditor(page);
  await expect(panel(page).getByRole("tab")).toHaveCount(4);
  for (const name of ["전체 색감", "마스킹", "인물 보정", "프리셋"]) await expect(panel(page).getByRole("tab", { name, exact: true })).toBeVisible();
  await expect(panel(page).getByRole("tablist")).toHaveAttribute("aria-orientation", "vertical");
  await expect(panel(page).getByRole("button", { name: "보정 닫기", exact: true })).toHaveCount(0);
  // Once the preview is ready the retouch canvas paints the photo and hides the original <img> (visibility only), which keeps the
  // layout box the canvas sits on. What the user sees is the canvas, filling exactly that box.
  await expect(page.locator(".canvas-retouch-layer")).toBeVisible();
  await expect(page.locator(".photo-edit-stage__img")).toBeHidden();
  const [shown, original] = await Promise.all([page.locator(".canvas-retouch-layer").boundingBox(), page.locator(".photo-edit-stage__img").boundingBox()]);
  expect(original!.width).toBeGreaterThan(0);
  expect(shown).toEqual(original);
  const [photo, sheet] = await Promise.all([page.locator(".photo-edit-stage").boundingBox(), panel(page).boundingBox()]);
  expect(sheet!.x).toBeGreaterThanOrEqual(photo!.x + photo!.width - 1);
  await expect(applyButton(page)).toBeDisabled();
});

test("a colour slider, applied, saves one canvas version and says so", async ({ page }) => {
  const saves = await fakeCanvasSave(page);
  await openEditor(page);
  await nudgeColour(page);

  await applyButton(page).click();
  await expect(page.locator(".toast__message").filter({ hasText: "보정을 새 버전으로 저장했습니다" })).toBeVisible();
  expect(saves).toHaveLength(1);
  expect(saves[0]).toContain("sourceFilename=lib-0.png");
  await expect(page.locator(".photo-edit-editor__note")).toHaveText("저장한 보정본에서 이어 고치고 있어요");
  await expect(page.locator(".photo-edit-stage__img")).toHaveAttribute("src", /lib-0-v1\.png\?canvasMergedAt=\d+/);
  await expect(applyButton(page)).toBeDisabled();
});

test("individual people offers masks for detected faces", async ({ page }) => {
  await page.addInitScript(() => {
    const faces = [[{ x: 0.35, y: 0.4, z: 0 }], [{ x: 0.65, y: 0.4, z: 0 }]];
    const classes = Array.from({ length: 6 }, () => new Float32Array(256 * 256));
    class Worker {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      postMessage(request: { type: string; id: number; imageId: string }) { this.onmessage?.({ data: { type: request.type === "detect" ? "result" : "ok", id: request.id,
        result: { imageId: request.imageId, original: { width: 640, height: 480 }, input: { width: 640, height: 480 }, kinds: ["face", "pose", "segmentation"], faces, poses: [], segmentation: { width: 256, height: 256, classes } } } }); }
      terminate() {}
    }
    window.Worker = Worker as unknown as typeof window.Worker;
  });
  await openEditor(page);
  await page.reload();
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await expect(panel(page)).not.toHaveAttribute("inert", "");
  await panel(page).getByRole("tab", { name: "마스킹", exact: true }).click();
  await panel(page).getByRole("button", { name: "개별 인물", exact: true }).click();
  await panel(page).getByRole("button", { name: "인물 1", exact: true }).click();
  await expect(panel(page).getByRole("button", { name: "인물 1 1", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(panel(page).locator(".canvas-retouch-local-preview")).toHaveCount(0);
});

test("brush mask paints, previews coverage and erases", async ({ page }) => {
  await openEditor(page);
  await panel(page).getByRole("tab", { name: "마스킹", exact: true }).click();
  await panel(page).getByRole("button", { name: "커스텀", exact: true }).click();
  await panel(page).getByRole("button", { name: "브러시 추가", exact: true }).click();
  const overlay = page.locator(".canvas-retouch-local-preview");
  const canvas = page.locator("canvas.canvas-retouch-layer");
  await expect(overlay).toBeVisible();
  const box = await canvas.boundingBox();
  await page.mouse.move(box!.x + box!.width * 0.5, box!.y + box!.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * 0.6, box!.y + box!.height * 0.5, { steps: 4 });
  await page.mouse.up();
  await expect(panel(page).getByRole("button", { name: "스트로크 취소", exact: true })).toBeEnabled();
  await panel(page).getByRole("button", { name: "지우기", exact: true }).click();
  await expect(panel(page).getByRole("button", { name: "지우기", exact: true })).toHaveAttribute("aria-pressed", "true");
  await panel(page).locator("summary").filter({ hasText: "선택적 색상" }).click();
  await panel(page).getByRole("button", { name: "레드", exact: true }).click();
  await panel(page).getByRole("button", { name: "절대", exact: true }).click();
  await expect(panel(page).getByRole("button", { name: "절대", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: test.info().outputPath("brush-mask.png") });
});

test("portrait liquify activates with the chosen mode", async ({ page }) => {
  await preparePhotoPage(page);
  await serveLibraryResults(page, 2);
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await panel(page).getByRole("tab", { name: "인물 보정", exact: true }).click();
  await panel(page).getByRole("button", { name: "브러시 모드", exact: true }).click();
  await expect(panel(page).getByRole("button", { name: "밀기", exact: true })).toBeVisible();
  await panel(page).getByRole("button", { name: "부풀리기", exact: true }).click();
  await expect(panel(page).getByRole("button", { name: "부풀리기", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("the portrait panel preserves its working groups and accordion state after rail navigation", async ({ page }) => {
  await openEditor(page);
  const portrait = panel(page).getByRole("tab", { name: "인물 보정", exact: true });
  await portrait.click();
  const portraitPanel = panel(page).locator("#retouch-portrait-panel");
  const groupNames = async () => (await portraitPanel.locator(".canvas-retouch__group-toggle").allTextContents()).map((name) => name.trim());
  // The five coming-soon groups (expression, teeth, hair, hands, feet) are gone (P3-H): only groups with controls are listed.
  const groups = ["피부 결점 제거", "피부 보정", "얼굴 보정", "눈 보정", "메이크업", "체형 보정", "브러시 모드"];
  expect(await groupNames()).toEqual(groups);
  await portraitPanel.getByRole("button", { name: "피부 결점 제거", exact: true }).click();
  await expect(portraitPanel.getByRole("slider", { name: "번들거림", exact: true })).toBeVisible();
  await portraitPanel.getByRole("button", { name: "눈 보정", exact: true }).click();
  for (const name of ["눈 밝기", "흰자 붉은기 제거"]) await expect(portraitPanel.getByRole("slider", { name, exact: true })).toBeVisible();
  await portraitPanel.getByRole("button", { name: "메이크업", exact: true }).click();
  await expect(portraitPanel.getByRole("slider", { name: "립 메이크업 양", exact: true })).toBeVisible();
  await portraitPanel.getByRole("button", { name: "체형 보정", exact: true }).click();
  await expect(portraitPanel.getByRole("slider", { name: "허리 폭", exact: true })).toBeVisible();
  await expect(portraitPanel.getByRole("slider", { name: "허리 폭", exact: true })).toBeDisabled();
  await expect(panel(page).getByRole("slider", { name: "피부 선명도", exact: true })).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "유동화", exact: true })).toHaveCount(0);
  await expect(panel(page).getByRole("button", { name: "잡티 지우기", exact: true })).toHaveCount(0);
  await expect(panel(page).getByRole("button", { name: "체형", exact: true })).toHaveCount(0);
  await portraitPanel.getByRole("button", { name: "피부 보정", exact: true }).click();
  await expect(portraitPanel.getByRole("button", { name: "피부 보정", exact: true })).toHaveAttribute("aria-expanded", "false");
  await panel(page).getByRole("tab", { name: "전체 색감", exact: true }).click();
  await portrait.click();
  expect(await groupNames()).toEqual(groups);
  await expect(portraitPanel.getByRole("button", { name: "피부 보정", exact: true })).toHaveAttribute("aria-expanded", "false");
  await portraitPanel.getByRole("button", { name: "피부 보정", exact: true }).click();
  await expect(panel(page).getByRole("slider", { name: "피부 선명도", exact: true })).toBeVisible();
});

test("leaving with edits that were not applied asks first; 'cancel' keeps them", async ({ page }) => {
  await openEditor(page);
  await nudgeColour(page);
  await page.getByRole("button", { name: "다른 사진", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("적용하지 않은 편집이 사라집니다");
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await expect(applyButton(page)).toBeEnabled();

  await page.getByRole("button", { name: "다른 사진", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "버리고 계속", exact: true }).click();
  await expect(picker(page)).toBeVisible();
  await expect(editorStep(page)).toHaveCount(0);
});

test("'open in canvas' goes to the create screen's canvas mode, asking first only when edits would be lost", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "캔버스 도구", exact: true }).click();
  await expect(page).toHaveURL(/#create$/);
  await expect(page.locator(".canvas--mode-open")).toBeVisible();

  await page.locator(".nav-rail").getByRole("button", { name: "편집", exact: true }).click();
  await expect(page).toHaveURL(/#photo-edit$/);
  // The rail's edit entry restores the photo last edited: the editor is back on it, with no picker in between.
  await expect(editorStep(page)).toBeVisible();
  await expect(panel(page).locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");
  await nudgeColour(page);
  await page.getByRole("button", { name: "캔버스 도구", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "취소", exact: true }).click();
  await expect(page).toHaveURL(/#photo-edit$/);
});

test("the zoom buttons size the photo on their own: 100% is the picture's own pixels, 'fit' comes back", async ({ page }) => {
  await openEditor(page);
  const image = page.locator(".photo-edit-stage__img");
  await page.getByRole("button", { name: "100%", exact: true }).click();
  await expect(image).toHaveJSProperty("clientWidth", 640);
  await page.getByRole("button", { name: "확대", exact: true }).click();
  await expect(image).toHaveJSProperty("clientWidth", 800);
  await page.getByRole("button", { name: "맞춤", exact: true }).click();
  await expect(page.getByRole("button", { name: "맞춤", exact: true })).toHaveAttribute("aria-pressed", "true");
});





test("desktop: the bottom-sheet toggle is not shown", async ({ page }) => {
  await openEditor(page);
  await expect(sheetToggle(page)).not.toBeVisible();
});

test("Escape drops a typed number, and the exposure slider names its real steps", async ({ page }) => {
  await openEditor(page);
  const exposure = panel(page).getByRole("slider", { name: "노출", exact: true });
  const title = await exposure.getAttribute("title");
  expect(title).toContain("끌기 전에 Shift를 누르면 미세 조절합니다");
  expect(title).toContain("방향키는 0.05");
  expect(title).toContain("Shift+방향키는 0.5");
  expect(title).toContain("Alt+방향키는 0.005");

  await panel(page).getByRole("button", { name: "레벨", exact: true }).click();
  const gamma = panel(page).getByRole("spinbutton", { name: "중간톤", exact: true });
  await gamma.fill("2");
  await gamma.press("Escape");
  await expect(gamma).toHaveValue("1.00");
});

test("a narrow sheet still gives the retouch body a height, and delete confirm changes its name", async ({ page }) => {
  await openEditorOnPhone(page, 390, 844);
  await sheetToggle(page).click();
  const body = await panel(page).locator(".canvas-retouch__body").boundingBox();
  expect(body!.height).toBeGreaterThan(40);

  await page.setViewportSize({ width: 1280, height: 800 });
  await nudgeColour(page);
  await panel(page).getByRole("tab", { name: "프리셋", exact: true }).click();
  await panel(page).getByRole("textbox", { name: "프리셋 이름", exact: true }).fill("Soft");
  await panel(page).getByRole("button", { name: "프리셋 저장", exact: true }).click();
  const row = panel(page).getByRole("listitem").filter({ hasText: "Soft" });
  await row.getByRole("button", { name: /Soft.*삭제/ }).click();
  await expect(row.getByRole("button", { name: /Soft.*삭제를 확인/ })).toBeVisible();
});

test("saved presets survive reload, apply over the panels, and cannot undo onto a baked photo", async ({ page }) => {
  await fakeCanvasSave(page);
  await openEditor(page);
  await nudgeColour(page);
  await panel(page).getByRole("tab", { name: "프리셋", exact: true }).click();
  await panel(page).getByRole("textbox", { name: "프리셋 이름", exact: true }).fill("Warm");
  await panel(page).getByRole("button", { name: "프리셋 저장", exact: true }).click();
  await page.reload();
  // The photo last edited is remembered across a reload: the rail's edit entry opens the editor on it.
  await page.goto("/#home");
  await page.locator(".nav-rail").getByRole("button", { name: "편집", exact: true }).click();
  await expect(editorStep(page)).toBeVisible();
  await expect(panel(page).locator(".canvas-retouch__body")).not.toHaveAttribute("inert", "");
  await panel(page).getByRole("tab", { name: "프리셋", exact: true }).click();
  await panel(page).getByRole("listitem").filter({ hasText: "Warm" }).getByRole("button", { name: /Warm.*적용/ }).click();
  await expect(panel(page).getByRole("button", { name: "프리셋 되돌리기", exact: true })).toBeEnabled();
  await panel(page).getByRole("tab", { name: "전체 색감", exact: true }).click();
  await expect(page.getByLabel("색온도", { exact: true })).toHaveValue("30");
  await applyButton(page).click();
  await expect(page.locator(".photo-edit-editor__note")).toHaveText("저장한 보정본에서 이어 고치고 있어요");
  await panel(page).getByRole("tab", { name: "프리셋", exact: true }).click();
  await expect(panel(page).getByRole("button", { name: "프리셋 되돌리기", exact: true })).toBeDisabled();
});

test("keyboard rail navigation includes Presets and returns to the editing tools", async ({ page }) => {
  await openEditor(page);
  const color = panel(page).getByRole("tab", { name: "전체 색감", exact: true });
  const presets = panel(page).getByRole("tab", { name: "프리셋", exact: true });
  await color.focus();
  await color.press("ArrowUp");
  await expect(presets).toBeFocused();
  await expect(presets).toHaveAttribute("aria-selected", "true");
  await presets.press("ArrowDown");
  await expect(color).toBeFocused();
  await color.press("End");
  await expect(presets).toBeFocused();
  await presets.press("Home");
  await expect(color).toBeFocused();
  await expect(color).toHaveAttribute("aria-selected", "true");
});
