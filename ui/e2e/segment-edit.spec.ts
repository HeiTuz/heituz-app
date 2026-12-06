import { test, expect } from "@playwright/test";
import { shot } from "./libraryFixture";
import { SHAPES, editAnswer, expectDialogFocused, oldView, openDialog, openResultScreen, placedView, pointOn, preparePartialEdit } from "./segmentEditFixture";

// Where the shapes sit on the 640x480 picture, as fractions (the woman is the big ellipse in the middle, the nose is inside her).
const NOSE = { u: 320 / 640, v: 208 / 480 };
const WOMAN_BODY = { u: 320 / 640, v: 380 / 480 };
const TREE = { u: 79 / 640, v: 305 / 480 };
const CORNER = { u: 0.04, v: 0.04 };

for (const width of [1440, 390]) for (const theme of ["dark", "light"]) {
  test(`pick on the picture, widen, invert and send a selection at ${width}px in ${theme}`, async ({ page }) => {
    const calls = await preparePartialEdit(page, width, theme);
    const { dialog, stage } = await openDialog(page, width);
    const tag = `${width}-${theme}`;
    expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
    await shot(page, `segment-edit-${tag}-1-open.png`);

    // The list: grouped by name, a speck left out, a piece without a place disabled.
    await expect(dialog.getByRole("checkbox", { name: /woman/ })).toBeEnabled();
    await expect(dialog.getByRole("checkbox", { name: /ears 1/ })).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: /ears 2/ })).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: /speck/ })).toHaveCount(0);
    await expect(dialog.getByRole("checkbox", { name: /bird/ })).toBeDisabled();
    await expect(dialog.getByText("위치를 찾지 못함")).toBeVisible();

    // Hover (a mouse) tints the piece under it; a press picks the smallest piece there: the nose, not the woman who holds it.
    const nose = await pointOn(stage, NOSE.u, NOSE.v);
    await page.mouse.move(nose.x, nose.y, { steps: 4 }); // a single jump from the corner is not a hover the browser reports
    await expect(stage.locator(".segment-edit__hover")).toBeVisible();
    await page.mouse.click(nose.x, nose.y);
    await expect(dialog.getByRole("checkbox", { name: /nose/ })).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: /woman/ })).not.toBeChecked();
    await expect(dialog.locator(".segment-edit__pick")).toContainText("nose 선택됨");
    // The marks are two-tone with an outline, so they show on a picture of any tone (see the screenshots).
    await expect(stage.locator(".segment-edit__layer").first()).toHaveCSS("filter", /drop-shadow/);
    await shot(page, `segment-edit-${tag}-2-nose.png`);

    // "Widen" gives the nose up for the woman. The same press again takes the woman away, as the hint says it unselects (it used to add the nose back next to her).
    await dialog.getByRole("button", { name: "넓히기: woman" }).click();
    await expect(dialog.getByRole("checkbox", { name: /woman/ })).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: /nose/ })).not.toBeChecked();
    await expect(dialog.getByRole("button", { name: /넓히기/ })).toHaveCount(0);
    await page.mouse.click(nose.x, nose.y);
    await expect(dialog.getByRole("checkbox", { name: /woman/ })).not.toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: /nose/ })).not.toBeChecked();
    await expect(dialog.getByText("아직 고른 조각이 없어요")).toBeVisible();
    await page.mouse.click(nose.x, nose.y);
    await dialog.getByRole("button", { name: "넓히기: woman" }).click();
    await expect(dialog.getByRole("checkbox", { name: /woman/ })).toBeChecked();

    // A press on the tree adds it; pressing it again takes it away.
    const tree = await pointOn(stage, TREE.u, TREE.v);
    await page.mouse.click(tree.x, tree.y);
    await expect(dialog.getByRole("checkbox", { name: /tree/ })).toBeChecked();
    await page.mouse.click(tree.x, tree.y);
    await expect(dialog.getByRole("checkbox", { name: /tree/ })).not.toBeChecked();
    // The background has a hole where the woman is: pressing in the corner picks it, pressing on her does not pick it.
    const corner = await pointOn(stage, CORNER.u, CORNER.v);
    await page.mouse.click(corner.x, corner.y);
    await expect(dialog.getByRole("checkbox", { name: /background/ })).toBeChecked();
    await dialog.getByRole("checkbox", { name: /background/ }).uncheck();

    // Outside switch, edge, the line that says what will happen, and the exact text that is sent.
    await dialog.getByRole("checkbox", { name: "선택 밖을 고치기" }).check();
    await dialog.getByRole("radio", { name: "넓게" }).check();
    await stage.scrollIntoViewIfNeeded();
    await shot(page, `segment-edit-${tag}-3-invert.png`);
    await expect(dialog.locator(".segment-edit__confirm")).toHaveText(/^이미지의 약 7[56]%를 고칩니다 · 내 ChatGPT 계정$/); // the woman covers a quarter of the picture; the rest is measured from her shape
    await dialog.getByRole("textbox", { name: "어떻게 고칠까요?" }).fill("배경을 노을빛으로 바꿔 주세요");
    await dialog.locator("summary", { hasText: "보내는 요청" }).click();
    await expect(dialog.locator(".segment-edit__request pre")).toHaveText(
      "배경을 노을빛으로 바꿔 주세요\n\nApply the change everywhere except the marked regions (woman), which stay as they are.");
    await dialog.locator(".segment-edit__request pre").scrollIntoViewIfNeeded();
    await shot(page, `segment-edit-${tag}-3b-request.png`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await dialog.getByRole("button", { name: "수정하기" }).click();
    await expect(dialog).toBeHidden();
    expect(calls.bodies).toHaveLength(1);
    const body = calls.bodies[0]!;
    expect(body).not.toHaveProperty("image");
    expect(body).not.toHaveProperty("mask");
    expect(body).not.toHaveProperty("size");
    expect(body.selection).toEqual({ source: "lib-0.png", indexes: [1], invert: true, edge: "wide" });
    expect(body.provider).toBe("oauth");
    expect(body.n).toBe(1);
    expect(String(body.prompt)).toBe("배경을 노을빛으로 바꿔 주세요\n\nApply the change everywhere except the marked regions (woman), which stay as they are.");
    expect(String(body.requestId)).toMatch(/^edit_/);
    await expect(page.locator(".canvas img").first()).toHaveAttribute("src", /lib-9\.png/);
    await shot(page, `segment-edit-${tag}-4-result.png`);
  });
}

test("the whole dialog works from the keyboard: checkboxes, Enter to send, Escape to close, focus kept inside and given back", async ({ page }) => {
  const calls = await preparePartialEdit(page, 1440, "dark");
  const { open, dialog } = await openDialog(page, 1440);
  // The dialog's own React root carries astryx context but no root Theme: closing it must leave the app's theme markers on <html> as they were.
  const markers = () => page.locator("html").evaluate(element => [element.getAttribute("data-theme"), element.getAttribute("data-astryx-theme")]);
  const markersOpen = await markers();
  expect(markersOpen[0]).toBe("dark");
  expect(markersOpen[1]).toBeTruthy();
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  await expect(dialog).toHaveAttribute("aria-labelledby", "segment-edit-title");
  // Tab never leaves the dialog, however often it is pressed.
  for (let step = 0; step < 40; step += 1) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
  }
  const woman = dialog.getByRole("checkbox", { name: /woman/ });
  await woman.focus();
  await page.keyboard.press("Space");
  await expect(woman).toBeChecked();
  await expect(dialog.locator(".segment-edit__confirm")).toContainText(/이미지의 약 2[45]%를 고칩니다/);
  const text = dialog.getByRole("textbox", { name: "어떻게 고칠까요?" });
  await text.focus();
  await page.keyboard.type("머리색을 바꿔 주세요");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("자연스럽게");
  expect(calls.bodies).toHaveLength(0);
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  expect(calls.bodies).toHaveLength(1);
  expect(String(calls.bodies[0]!.prompt)).toMatch(/^머리색을 바꿔 주세요\n자연스럽게\n\nApply the change only inside the marked regions \(woman\)/);
  // The result screen now shows the new picture with a panel of its own, so the button that opened the dialog is gone and has no focus to take back.
  await expect(page.locator(".canvas img").first()).toHaveAttribute("src", /lib-9\.png/);
  // Escape closes it too and gives the focus back to the button that opened it.
  await open.click();
  await expect(dialog).toBeVisible();
  await expectDialogFocused(dialog);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  expect(await markers()).toEqual(markersOpen);
});

test("an answer made before positions were recorded is located once, locally, before anything can be picked", async ({ page }) => {
  const calls = await preparePartialEdit(page, 1440, "dark", { view: oldView, locate: placedView });
  const { dialog } = await openDialog(page, 1440);
  expect(calls.locates).toBe(1);
  await expect(dialog.getByRole("checkbox", { name: /woman/ })).toBeEnabled();
  expect(calls.bodies).toEqual([]);
});

test("a picture whose pieces could not be placed says so and offers no selection", async ({ page }) => {
  await preparePartialEdit(page, 1440, "dark", { view: () => placedView(SHAPES.map(shape => ({ ...shape, placed: false }))) });
  const panel = await openResultScreen(page, 1440);
  await panel.getByRole("button", { name: "부분 수정", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "부분 수정" });
  await expect(dialog.getByText("이 사진은 조각 위치를 찾지 못했어요.", { exact: false })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "수정하기" })).toBeDisabled();
  await shot(page, "segment-edit-1440-dark-unplaced.png");
});

test("a refusal stays in the dialog as one sentence, and sends nothing twice", async ({ page }) => {
  const calls = await preparePartialEdit(page, 1440, "dark", {
    edit: () => ({ status: 409, json: { error: "not placed", code: "SEGMENT_NOT_PLACED" } }),
  });
  const { dialog } = await openDialog(page, 1440);
  await dialog.getByRole("checkbox", { name: /woman/ }).check();
  await dialog.getByRole("textbox", { name: "어떻게 고칠까요?" }).fill("바꿔 주세요");
  await dialog.getByRole("button", { name: "수정하기" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("고른 조각의 위치를 찾지 못했어요. 다른 조각을 골라 주세요.");
  await expect(dialog).toBeVisible();
  expect(calls.bodies).toHaveLength(1);
  await shot(page, "segment-edit-1440-dark-refused.png");
});

test("stopping a running edit cancels that request and leaves the dialog open", async ({ page }) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>(resolve => { release = resolve; });
  const calls = await preparePartialEdit(page, 1440, "dark", {
    edit: async () => { await held; return { status: 499, json: { error: "canceled", code: "CANCELED" } }; },
  });
  const { dialog, stage } = await openDialog(page, 1440);
  const nose = await pointOn(stage, NOSE.u, NOSE.v);
  await page.mouse.click(nose.x, nose.y);
  await expect(dialog.getByRole("button", { name: "넓히기: woman" })).toBeEnabled();
  const text = dialog.getByRole("textbox", { name: "어떻게 고칠까요?" });
  await text.fill("바꿔 주세요");
  await text.focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("button", { name: "고치는 중이에요…" })).toBeDisabled();
  await expect(dialog.getByRole("checkbox", { name: /woman/ })).toBeDisabled();
  // The field and the button that had the focus are disabled now; the focus goes to the stop button, and Tab stays inside the dialog.
  await expect(dialog.getByRole("button", { name: "중단", exact: true })).toBeFocused();
  for (let step = 0; step < 12; step += 1) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
  }
  // What was picked cannot change while it runs, the widen chip included: the screen would stop saying what was sent.
  await expect(dialog.getByRole("button", { name: "넓히기: woman" })).toBeDisabled();
  await shot(page, "segment-edit-1440-dark-working.png");
  // Escape does not close it while it runs.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "중단", exact: true }).click();
  // Stopping keeps the button (and the focus on it) while it says so.
  await expect(dialog.getByRole("button", { name: "중단하는 중이에요…" })).toBeFocused();
  await expect.poll(() => calls.cancels.length).toBe(1);
  expect(calls.cancels[0]).toBe(String(calls.bodies[0]!.requestId));
  release();
  await expect(dialog.getByRole("button", { name: "수정하기" })).toBeEnabled();
  await expect(text).toBeFocused(); // the edit ended without closing the dialog: the field has the keyboard again
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(editAnswer({ provider: "oauth", selection: { indexes: [1] } }).filename).toBe("lib-9.png");
});

test("the photo edit screen offers the same button and asks for nothing until it is pressed", async ({ page }) => {
  const calls = await preparePartialEdit(page, 1440, "dark");
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  const section = page.locator(".segments-panel--photo");
  await section.getByRole("button", { name: "부분 수정", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "부분 수정" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "닫기" }).click();
  await expect(dialog).toBeHidden();
  expect(calls.bodies).toEqual([]);
});

test("the dialog lives on when the panel that opened it is rebuilt, and a draft comes back when it is opened again", async ({ page }) => {
  const calls = await preparePartialEdit(page, 1440, "dark");
  const { dialog, stage } = await openDialog(page, 1440);
  await dialog.getByRole("checkbox", { name: /tree/ }).check();
  await dialog.getByRole("checkbox", { name: "선택 밖을 고치기" }).check();
  await dialog.getByRole("radio", { name: "좁게" }).check();
  const text = dialog.getByRole("textbox", { name: "어떻게 고칠까요?" });
  await text.fill("나무를 지워 주세요");
  // Another screen replaces the one that holds the panel (a background generation selecting its result does the same to the panel): the dialog stays.
  await page.evaluate(() => { location.hash = "#home"; });
  await expect(page.locator(".segments-panel")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: /tree/ })).toBeChecked();
  expect(await stage.count()).toBe(1);
  // A sentence that cancels an input-method composition is not an Escape for the dialog.
  await text.focus();
  await text.evaluate(element => element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true })));
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  // Opened again for the same picture: what was picked and typed is there.
  const panel = await openResultScreen(page, 1440);
  await panel.getByRole("button", { name: "부분 수정", exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: /tree/ })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "선택 밖을 고치기" })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: "좁게" })).toBeChecked();
  await expect(text).toHaveValue("나무를 지워 주세요");
  expect(calls.bodies).toEqual([]);
  // Saved, it is gone: the next dialog starts empty.
  await dialog.getByRole("button", { name: "수정하기" }).click();
  await expect(dialog).toBeHidden();
  const again = await openResultScreen(page, 1440);
  await again.getByRole("button", { name: "부분 수정", exact: true }).click();
  await expect(dialog.getByRole("checkbox", { name: /tree/ })).not.toBeChecked();
  await expect(text).toHaveValue("");
});

test("pieces that hold each other do not block editing the outside: woman, nose and ears picked and the outside asked for still sends", async ({ page }) => {
  const calls = await preparePartialEdit(page, 1440, "dark");
  const { dialog } = await openDialog(page, 1440);
  for (const name of [/woman/, /nose/, /ears 1/, /ears 2/]) await dialog.getByRole("checkbox", { name }).check();
  await dialog.getByRole("checkbox", { name: "선택 밖을 고치기" }).check();
  await expect(dialog.locator(".segment-edit__confirm")).toHaveText(/^이미지의 약 7[56]%를 고칩니다/);
  await dialog.getByRole("textbox", { name: "어떻게 고칠까요?" }).fill("배경을 바꿔 주세요");
  await expect(dialog.getByRole("button", { name: "수정하기" })).toBeEnabled();
  await dialog.getByRole("button", { name: "수정하기" }).click();
  await expect(dialog).toBeHidden();
  expect((calls.bodies[0]!.selection as { indexes: number[] }).indexes).toEqual([1, 2, 3, 4]);
});

test("a picture with everything picked and the outside asked for says there is nothing to edit, from the measured shapes", async ({ page }) => {
  const everything = { index: 9, name: "everything", x: 0, y: 0, width: 640, height: 480, areaRatio: 1, placed: true, inside: () => true };
  await preparePartialEdit(page, 1440, "dark", { shapes: [...SHAPES, everything] });
  const { dialog } = await openDialog(page, 1440);
  await dialog.getByRole("checkbox", { name: /everything/ }).check();
  await dialog.getByRole("checkbox", { name: "선택 밖을 고치기" }).check();
  await expect(dialog.locator(".segment-edit__confirm")).toContainText("선택 밖에 고칠 곳이 없어요");
  await dialog.getByRole("textbox", { name: "어떻게 고칠까요?" }).fill("바꿔 주세요");
  await expect(dialog.getByRole("button", { name: "수정하기" })).toBeDisabled();
});

test("the photo edit screen says a partial edit was saved, because its own picture does not change", async ({ page }) => {
  await preparePartialEdit(page, 1440, "dark");
  await page.goto("/#photo-edit");
  await page.getByRole("button", { name: "이 사진 고치기: 라이브러리 결과 0", exact: true }).click();
  await page.locator(".segments-panel--photo").getByRole("button", { name: "부분 수정", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "부분 수정" });
  await dialog.getByRole("checkbox", { name: /woman/ }).check();
  await dialog.getByRole("textbox", { name: "어떻게 고칠까요?" }).fill("바꿔 주세요");
  await dialog.getByRole("button", { name: "수정하기" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".toast__message").filter({ hasText: "새 결과로 라이브러리에 저장했어요." })).toBeVisible();
  await shot(page, "segment-edit-1440-dark-photo-saved.png");
});

test("an account that is not connected is not the lane: Grok is used and said so; with none, the dialog says so before the button is pressed", async ({ page }) => {
  const out = { status: "auth_required", auth: { health: "not_logged_in" } };
  const calls = await preparePartialEdit(page, 1440, "dark", { accounts: { chatgpt: out } });
  const { dialog } = await openDialog(page, 1440);
  await expect(dialog.getByText("대신 쓰는 곳: 내 Grok 계정")).toBeVisible();
  await dialog.getByRole("checkbox", { name: /woman/ }).check();
  await dialog.getByRole("textbox", { name: "어떻게 고칠까요?" }).fill("바꿔 주세요");
  await expect(dialog.locator(".segment-edit__confirm")).toContainText("내 Grok 계정");
  await dialog.getByRole("button", { name: "수정하기" }).click();
  await expect(dialog).toBeHidden();
  expect(calls.bodies[0]!.provider).toBe("grok");
});

test("with no account connected the dialog says so and the button stays off", async ({ page }) => {
  const out = { status: "auth_required", auth: { health: "not_logged_in" } };
  const calls = await preparePartialEdit(page, 1440, "dark", { accounts: { chatgpt: out, grok: { status: "offline", reason: "login_required" } } });
  const { dialog } = await openDialog(page, 1440);
  await dialog.getByRole("checkbox", { name: /woman/ }).check();
  await dialog.getByRole("textbox", { name: "어떻게 고칠까요?" }).fill("바꿔 주세요");
  await expect(dialog.getByRole("alert").filter({ hasText: "부분 수정에 쓸 수 있는 계정이 없어요" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "수정하기" })).toBeDisabled();
  expect(calls.bodies).toEqual([]);
});

test("a lost login that the server reports during the run is explained inside the dialog, where the keyboard is", async ({ page }) => {
  await preparePartialEdit(page, 1440, "dark", { edit: () => ({ status: 401, json: { error: "login", code: "AUTH_CHATGPT_REQUIRED" } }) });
  const { dialog } = await openDialog(page, 1440);
  await dialog.getByRole("checkbox", { name: /woman/ }).check();
  await dialog.getByRole("textbox", { name: "어떻게 고칠까요?" }).fill("바꿔 주세요");
  await dialog.getByRole("button", { name: "수정하기" }).click();
  await expect(dialog.getByRole("alert").filter({ hasText: "로그인이 끝났어요" })).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "수정하기" })).toBeEnabled();
});
