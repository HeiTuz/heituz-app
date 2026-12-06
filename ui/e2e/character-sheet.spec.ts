import { test, expect, type Page } from "@playwright/test";
import { useStudioNodeHarness, serveNodeScreen, EMPTY_SESSION, choices } from "./_studioNodeHarness";
import { composeCharacterSheetPrompt } from "../src/lib/characterSheetPrompt";
import { solidPng } from "./libraryFixture";
import { startCharacterSheetApi } from "./characterSheetApi";
import type { CharacterSheet } from "../../shared/workflow/characterSheet";

useStudioNodeHarness();
let templateApi: Awaited<ReturnType<typeof startCharacterSheetApi>>;
test.beforeAll(async () => { templateApi = await startCharacterSheetApi(); });
test.afterAll(async () => { await templateApi.close(); });

async function openSheet(page: Page) {
  const submits = await serveNodeScreen(page, [EMPTY_SESSION]);
  // The preview excludes template routes; forward them to a second, test-owned local server with the real handlers.
  await page.route("**/api/node-templates**", async route => {
    const url = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: `${templateApi.origin}${url.pathname}${url.search}` }) });
  });
  await page.unroute("**/api/sessions**");
  await page.route("**/api/history/import-local", route => route.continue());
  await page.goto("/#node");
  await choices(page).nth(1).click();
  const picker = page.getByRole("dialog", { name: "템플릿", exact: true });
  const card = picker.locator(".node-template-picker__card").filter({ hasText: "캐릭터 시트 (구독)" });
  await expect(card).toHaveCount(1);
  await expect(card.locator(".node-template-picker__badge")).toHaveCount(0);
  await card.locator(".node-template-picker__card-main").dblclick();
  await expect(picker).toBeHidden();
  await expect(page.locator(".react-flow__node")).toHaveCount(5);
  // With no node selected the right panel is closed (F14), so there is nothing to hide before fitting the view.
  await expect(page.getByRole("button", { name: "패널 보기", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Fit View", exact: true }).click();
  return submits;
}

async function connectOutfit(page: Page) {
  const source = page.locator(".element-reference-node").nth(1).locator('[data-handleid="refs"]');
  const target = page.locator('.image-node [data-handleid="img2"]');
  await source.dragTo(target);
  await expect(page.locator(".react-flow__edge")).toHaveCount(4);
}

async function expectStoredPrompt(page: Page, sessionId: string | null, sheet: CharacterSheet) {
  const response = await page.request.get(`/api/sessions/${sessionId}`);
  expect(response.ok()).toBe(true);
  const { session } = await response.json();
  const text = session.nodes.find((node: { data?: Record<string, unknown> }) => node.data?.nodeType === "text-input");
  expect(text.data.characterSheet).toEqual(sheet);
  expect(text.data.prompt).toBe(composeCharacterSheetPrompt(sheet, true));
}

test("subscription character sheet opens editable form, attaches references and reloads without generating", async ({ page }) => {
  const submits = await openSheet(page);
  const form = page.locator(".character-sheet-form");
  // The portrait always faces the camera (owner decision 2026-11-03): the angle select is gone and the stored angle stays at its default.
  await expect(form.locator("select")).toHaveCount(5);
  await expect(page.getByRole("region", { name: "캐릭터 시트", exact: true })).toHaveCount(1);
  await expect(form.getByLabel("클로즈업 상체 각도", { exact: true })).toHaveCount(0);
  await expect(form.getByLabel("사진 스타일", { exact: true })).toHaveValue("realistic photo");
  await expect(form.getByLabel("클로즈업 표정", { exact: true })).toHaveValue("neutral");
  const sample = { height: "170 cm", bodyType: "균형 잡힌 체형", photoStyle: "스튜디오 사진", hairColor: "검은색",
    upperBodyAngle: "front", emotion: "차분한 미소", extra: "신발까지 전신을 보여 주세요." };
  const fields = [["키", sample.height], ["체형", sample.bodyType], ["사진 스타일", sample.photoStyle], ["머리 색", sample.hairColor], ["클로즈업 표정", sample.emotion]] as const;
  for (const [label, value] of fields) {
    await form.getByLabel(label, { exact: true }).selectOption("__custom");
    await form.getByLabel(`${label} 직접 입력`, { exact: true }).fill(value);
  }
  await form.getByLabel("추가 요청", { exact: true }).fill(sample.extra);
  await expect(form.getByLabel("합성 프롬프트 미리보기")).toHaveValue(composeCharacterSheetPrompt(sample));
  await expect(form.getByLabel("합성 프롬프트 미리보기")).toHaveAttribute("readonly", "");
  await page.screenshot({ path: "/tmp/imggen2-charsheet-before.png", fullPage: true });
  const refs = page.locator(".element-reference-node");
  await expect(refs).toHaveCount(2);
  const png = solidPng(64, 80, [120, 160, 200]);
  for (const [index, name] of ["face.png", "outfit.png"].entries()) {
    await refs.nth(index).locator('input[type="file"]').setInputFiles({ name, mimeType: "image/png", buffer: png });
    await expect(refs.nth(index)).not.toHaveClass(/is-missing/);
  }
  await connectOutfit(page);
  await expect(form.getByLabel("합성 프롬프트 미리보기")).toHaveValue(composeCharacterSheetPrompt(sample, true));
  await expect(page.locator(".template-setup-panel")).not.toContainText("참조 이미지를");
  const saved = page.waitForResponse(response => {
    if (response.request().method() !== "PUT" || !response.url().includes("/graph")) return false;
    return response.request().postDataJSON().nodes.some((node: { data?: { characterSheet?: CharacterSheet } }) => node.data?.characterSheet?.height === "171 cm");
  });
  await form.getByLabel("키 직접 입력", { exact: true }).fill("171 cm");
  expect((await saved).ok()).toBe(true);
  const sessionId = await page.evaluate(() => localStorage.getItem("imggen2.activeSessionId"));
  await expectStoredPrompt(page, sessionId, { ...sample, height: "171 cm" });
  await page.addInitScript(id => { if (id) localStorage.setItem("imggen2.activeSessionId", id); }, sessionId);
  await page.reload();
  await expect(form.getByLabel("키 직접 입력", { exact: true })).toHaveValue("171 cm");
  await expect(form.getByLabel("합성 프롬프트 미리보기")).toHaveValue(composeCharacterSheetPrompt({ ...sample, height: "171 cm" }, true));
  await page.getByRole("button", { name: "Fit View", exact: true }).click();
  await page.screenshot({ path: "/tmp/imggen2-charsheet.png", fullPage: true });
  expect(submits).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "/tmp/imggen2-charsheet-mobile.png", fullPage: true });
});
