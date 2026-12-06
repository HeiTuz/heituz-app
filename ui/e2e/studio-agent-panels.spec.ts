import { expect, test, type Locator, type Page } from "@playwright/test";
import { drawn, fixture, newConversationButton, PHONE, queued, said, SESSION, settingsButton, tabBarTop, TALK } from "./_agentFixture";

// The dialogs of this screen are the kit's: found by their role and name, as a user (or a screen reader) finds them.
const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "설정", exact: true });
const sessionsDialog = (page: Page) => page.getByRole("dialog", { name: "대화 목록", exact: true });
const viewerDialog = (page: Page) => page.getByRole("dialog", { name: "결과", exact: true });
/** The row of the result action dictionary under a result (in the result area, a result card or the viewer). */
const actionsRow = (scope: Locator) => scope.getByRole("group", { name: "이 결과로 할 수 있는 일" });

test("phone: the settings open as a sheet and Escape restores focus", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await fixture(page);
  const open = settingsButton(page);
  await open.click();
  const sheet = settingsDialog(page);
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("button", { name: "설정 닫기" })).toBeVisible();
  // Rising from the bottom edge, inside the screen.
  const box = (await sheet.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  expect(box.y + box.height).toBeLessThanOrEqual(812);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(open).toBeFocused();
});

test("from 1100px the conversation sits beside the result area and nothing else", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await fixture(page);
  const chat = (await page.locator(".agent-chat").boundingBox())!;
  const stage = (await page.locator(".agent-stage").boundingBox())!;
  expect(chat.width).toBeGreaterThanOrEqual(420);
  expect(chat.width).toBeLessThanOrEqual(520);
  expect(Math.abs(stage.x - (chat.x + chat.width))).toBeLessThanOrEqual(1);
  expect(Math.abs(stage.x + stage.width - 1280)).toBeLessThanOrEqual(1);
  await expect(page.locator(".agent-rail, .agent-right-sidebar, .agent-topbar")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test("the settings popover opens under the gear, inside the conversation column", async ({ page }) => {
  // The popover grows into place; with reduced motion it is where it ends up the moment it is visible, so its box can be measured.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await fixture(page);
  const open = settingsButton(page);
  await open.click();
  const popover = settingsDialog(page);
  await expect(popover).toBeVisible();
  const box = (await popover.boundingBox())!;
  const chat = (await page.locator(".agent-chat").boundingBox())!;
  const gear = (await open.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(gear.y + gear.height - 1);
  expect(box.x).toBeGreaterThanOrEqual(chat.x);
  expect(box.x + box.width).toBeLessThanOrEqual(chat.x + chat.width + 1);
  await expect(popover.getByRole("combobox")).toHaveCount(3);
  await expect(popover.getByRole("switch")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
  await expect(open).toBeFocused();
});

test("below 1100px the result area gives way to the conversation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1000, height: 700 });
  await fixture(page);
  await expect(page.locator(".agent-stage")).toHaveCount(0);
  await page.locator(".agent-composer textarea").click({ trial: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  // A window is not a phone: its settings stay a popover under the gear.
  const open = settingsButton(page);
  await open.click();
  const popover = (await settingsDialog(page).boundingBox())!;
  const gear = (await open.boundingBox())!;
  expect(popover.y).toBeGreaterThanOrEqual(gear.y + gear.height - 1);
  expect(popover.width).toBeLessThanOrEqual(340);
});

test("the conversation list is a drawer, and a row keeps rename and delete in its menu", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await fixture(page);
  const header = page.locator(".agent-chat-header__sessions");
  await expect(header).toContainText(SESSION.title);
  await header.click();
  const drawer = sessionsDialog(page);
  await expect(drawer).toBeVisible();
  // As wide as its list needs, never a third of the screen more.
  expect((await drawer.boundingBox())!.width).toBeLessThanOrEqual(400);
  await drawer.locator(".agent-session-row__actions > button").click();
  await expect(drawer.getByRole("menuitem")).toHaveCount(2);
  // Escape closes the menu first; the drawer stays until the next one.
  await page.keyboard.press("Escape");
  await expect(drawer.getByRole("menuitem")).toHaveCount(0);
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(header).toBeFocused();
});

test("a new conversation is the first screen, and nothing is created for it until a request is sent", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const writes = await fixture(page);
  await newConversationButton(page).click();
  await expect(page.locator(".agent-first-run")).toBeVisible();
  await expect(page.locator(".agent-chat-header__sessions")).not.toContainText(SESSION.title);
  await expect(newConversationButton(page)).toBeDisabled();
  expect(writes).toEqual([]);
});

test("without the conversation's account the composer gives way to the way to connect", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await fixture(page, "auth_required");
  await expect(page.locator(".agent-account-banner")).toContainText("ChatGPT");
  await expect(page.locator(".agent-composer textarea")).toHaveCount(0);
  await expect(page.locator(".agent-composer--locked").getByRole("button")).toHaveCount(1);
  for (const example of await page.locator(".agent-first-run__examples button").all()) await expect(example).toBeDisabled();
});

test("a request being made shows its progress in the conversation, and the next one waits with a way to cancel", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const writes = await fixture(page, "ready", {
    turns: [said("u1", "user", 100), said("u2", "user", 110)],
    queue: [queued("q1", "running", 100, { startedAt: Date.now() - 41_000 }), queued("q2", "queued", 110)],
    run: { status: "running", queuedCount: 1, runningCount: 1 },
  });
  const entries = page.locator(".agent-message-list > *");
  await expect(entries).toHaveCount(3);
  // The progress card stands under the request being made, above the one that waits.
  await expect(entries.nth(1)).toHaveClass(/agent-progress-card/);
  await expect(entries.nth(1).locator("time")).toHaveText(/^\d{2}:\d{2}$/);
  // The state is a progress status (its tone, an icon and a word) and a turning ring, which is a progress bar with no live region of its own.
  await expect(entries.nth(1).locator("[data-tone='progress']")).toHaveCount(1);
  await expect(entries.nth(1).getByRole("progressbar")).toHaveCount(1);
  await expect(entries.nth(1).locator("[aria-live]:not(button *)")).toHaveCount(0);
  await expect(entries.nth(2)).toHaveClass(/is-waiting/);
  await expect(page.locator(".agent-run-status")).toHaveCount(0);
  await entries.nth(2).getByRole("button", { name: "취소" }).click();
  await entries.nth(1).getByRole("button", { name: "멈추기" }).click();
  expect(writes).toEqual(["POST /api/agent/queue/q2/cancel", "POST /api/agent/queue/q1/cancel"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test("a failed request is a card with what to do, and the server's own words stay folded", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const writes = await fixture(page, "ready", {
    turns: [said("u1", "user", 100), said("e1", "assistant", 160, { text: "token is expired [AUTH_CHATGPT_EXPIRED]", status: "error" })],
    queue: [queued("q1", "failed", 100, { startedAt: 101, finishedAt: 159, errorCode: "AUTH_CHATGPT_EXPIRED", errorMessage: "token is expired" })],
    run: { status: "error", queuedCount: 0, runningCount: 0, lastError: "token is expired" },
  });
  const card = page.locator(".agent-failure-card");
  await expect(card).toHaveCount(1);
  // An error status (the tone's icon and word, and the bar on its edge). The conversation's log announces the card, so it is not an alert too.
  await expect(card.locator("[data-tone='error']")).toHaveCount(1);
  await expect(card.getByRole("alert")).toHaveCount(0);
  await expect(card.getByRole("button")).toHaveCount(2);
  const raw = card.locator("details code");
  await expect(raw).toBeHidden();
  await card.locator("summary").click();
  await expect(raw).toContainText("AUTH_CHATGPT_EXPIRED");
  // Going to the account is the way on for this failure; running it again is the other.
  await expect(card.getByRole("button").first()).toHaveText("다시 로그인");
  await card.getByRole("button", { name: "다시 시도" }).click();
  expect(writes).toEqual(["POST /api/agent/queue/q1/retry"]);
});

test("a result is shown large in the conversation, and the result area lists what can be done with it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const picture = { id: "i1", filename: "missing-fixture.png", url: "/generated/missing-fixture.png", prompt: "항구의 저녁", createdAt: 1 };
  const writes = await fixture(page, "ready", {
    turns: [said("u1", "user", 100), said("a1", "assistant", 150, { imageIds: ["i1"] })],
    queue: [queued("q1", "succeeded", 100, { startedAt: 101, finishedAt: 151, resultImageIds: ["i1"] })],
    images: [picture],
  });
  await expect(page.locator(".agent-message-list .agent-result-card--single .agent-result-thumb")).toHaveCount(1);
  const actions = actionsRow(page.locator(".agent-stage"));
  // The dictionary's agent row: edit and new workflow, save, and "more" with the rest.
  await expect(actions.getByRole("button")).toHaveText(["편집", "새 워크플로로", "기기에 저장", ""]);
  const more = actions.getByRole("button", { name: "더보기" });
  await more.click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["라이브러리에서 보기", "변형", "휴지통"]);
  // The menu stays inside the window.
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  expect(box.y + box.height).toBeLessThanOrEqual(800);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  // "Edit this picture" is the conversation's, apart from the row.
  await expect(page.locator(".agent-stage").getByRole("button", { name: "이 그림 고치기" })).toBeVisible();
  // Pressing the result in the conversation only looks at it.
  await page.locator(".agent-message-list .agent-result-thumb").click();
  expect(writes).toEqual([]);
});

test("phone: one header row, and the composer ends where the tab bar begins", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await fixture(page);
  const header = page.locator(".agent-chat-header");
  await expect(header.getByRole("button")).toHaveCount(3);
  await expect(page.getByText(SESSION.title, { exact: true })).toHaveCount(1);
  for (const button of await header.getByRole("button").all()) {
    const box = (await button.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
  }
  // No second bar above it: the header is the first thing on the screen.
  expect((await header.boundingBox())!.y).toBe(0);
  const composer = (await page.locator(".agent-composer").boundingBox())!;
  // The offline preview's strip sits between the page and the tab bar here, and the composer stays above both.
  const strip = await page.locator(".offline-preview-banner").boundingBox();
  expect(composer.y + composer.height).toBeLessThanOrEqual((strip?.y ?? await tabBarTop(page)) + 0.5);
  for (const button of await page.locator(".agent-composer__actions button").all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.locator(".agent-composer__send").click({ trial: true, force: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test("phone: a result is as wide as the screen and carries its actions under it", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const writes = await fixture(page, "ready", TALK);
  const list = page.locator(".agent-message-list");
  const card = list.locator(".agent-result-card--single").nth(1);
  await card.scrollIntoViewIfNeeded();
  expect((await card.boundingBox())!.width).toBeGreaterThanOrEqual(PHONE.width - 32);
  const rows = actionsRow(list);
  // One row per single result; the set of two has none.
  await expect(rows).toHaveCount(2);
  const row = rows.nth(1);
  await expect(row.getByRole("button")).toHaveText(["편집", "새 워크플로로", "기기에 저장", ""]);
  for (const target of await row.getByRole("button").all()) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // The three buttons and "more" fit on one line, even in the narrowest phone.
  const tops = await row.getByRole("button").evaluateAll(buttons => buttons.map(button => Math.round(button.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  await row.getByRole("button", { name: "더보기" }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveCount(3);
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
  await page.keyboard.press("Escape");
  // "Edit this picture" is the one press that changes what the assistant works on, and it stands apart from the row.
  const conversation = list.getByRole("button", { name: /이 그림(을 고치는 중| 고치기)/ });
  await expect(conversation.first()).toBeDisabled();
  await conversation.nth(1).click();
  expect(writes).toEqual(["PATCH /api/agent/sessions/fixture"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test("phone: a pressed result opens in a dialog and is leafed through", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const writes = await fixture(page, "ready", TALK);
  const pressed = page.locator(".agent-message-list .agent-result-thumb").nth(1);
  await pressed.click();
  const dialog = viewerDialog(page);
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
  expect(box.y + box.height).toBeLessThanOrEqual(812);
  const position = dialog.locator(".agent-stage__position");
  await expect(position).toHaveText("2 / 4");
  // The whole row of actions, and its menu stays on the screen.
  const row = actionsRow(dialog);
  await expect(row.getByRole("button")).toHaveText(["편집", "새 워크플로로", "기기에 저장", ""]);
  await row.getByRole("button", { name: "더보기" }).click();
  const menu = (await page.getByRole("menu").boundingBox())!;
  expect(menu.x).toBeGreaterThanOrEqual(0);
  expect(menu.x + menu.width).toBeLessThanOrEqual(PHONE.width);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  // The buttons at the sides, the arrow keys and a sideways drag all move the look.
  const next = dialog.getByRole("button", { name: "다음 항목" });
  await next.click();
  await expect(position).toHaveText("3 / 4");
  await next.press("Enter");
  await expect(position).toHaveText("4 / 4");
  // At the end the button that was just pressed stays, switched off, so the focus is still in the viewer and the keys go on working.
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await expect(next).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(position).toHaveText("3 / 4");
  await page.keyboard.press("ArrowRight");
  await expect(position).toHaveText("4 / 4");
  await dialog.locator(".agent-stage__viewport").evaluate(element => {
    const touch = (x: number) => new Touch({ identifier: 1, target: element, clientX: x, clientY: 300 });
    element.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [touch(80)], changedTouches: [touch(80)] }));
    element.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: [touch(260)] }));
  });
  await expect(position).toHaveText("3 / 4");
  // Looking changed nothing on the server. Picking the picture to edit does, and gives the composer back.
  expect(writes).toEqual([]);
  await dialog.getByRole("button", { name: "이 그림 고치기" }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual(["PATCH /api/agent/sessions/fixture"]);
  // Escape closes it too, and focus returns to the result that was pressed.
  await pressed.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(pressed).toBeFocused();
});

test("phone: the conversation list is a sheet from the bottom edge, and a press outside closes it", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await fixture(page);
  await page.locator(".agent-chat-header__sessions").click();
  const sheet = sessionsDialog(page);
  await expect(sheet).toBeVisible();
  expect((await sheet.boundingBox())!.width).toBe(PHONE.width);
  const menuButton = (await sheet.locator(".agent-session-row__actions > button").boundingBox())!;
  expect(Math.min(menuButton.width, menuButton.height)).toBeGreaterThanOrEqual(44);
  // A press on the page above the sheet closes it.
  await page.mouse.click(PHONE.width / 2, 8);
  await expect(sheet).toHaveCount(0);
});

test("a narrow window uses the same viewer, in a dialog", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  await fixture(page, "ready", TALK);
  await expect(actionsRow(page.locator(".agent-message-list"))).toHaveCount(2);
  await page.locator(".agent-message-list .agent-result-thumb").first().click();
  const dialog = viewerDialog(page);
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(1000);
  expect(box.y + box.height).toBeLessThanOrEqual(700);
  // The first of four: nothing before it, so that side's button is there but switched off.
  await expect(dialog.locator(".agent-stage__page")).toHaveCount(2);
  await expect(dialog.locator(".agent-stage__page[aria-disabled='true']")).toHaveCount(1);
});

test("phone: the newest entry stays in view after a large result above it has loaded", async ({ page }) => {
  // On a phone a tall result is most of the screen, so its late arrival is what pushes the newest entry out of view.
  await page.setViewportSize(PHONE);
  await fixture(page, "ready", {
    images: [drawn("i1", 1024, 1536)],
    turns: [said("u1", "user", 100), said("a1", "assistant", 150, { imageIds: ["i1"] }), said("u2", "user", 200),
      said("e1", "assistant", 260, { text: "token is expired [AUTH_CHATGPT_EXPIRED]", status: "error" })],
    queue: [queued("q1", "succeeded", 100, { startedAt: 101, finishedAt: 151, resultImageIds: ["i1"] }),
      queued("q2", "failed", 200, { startedAt: 201, finishedAt: 259, errorCode: "AUTH_CHATGPT_EXPIRED", errorMessage: "token is expired" })],
  });
  await expect.poll(() => page.locator(".agent-message-list img").evaluate(img => (img as HTMLImageElement).naturalHeight)).toBe(1536);
  await expect(page.locator(".agent-failure-card")).toBeInViewport({ ratio: 1 });
});
