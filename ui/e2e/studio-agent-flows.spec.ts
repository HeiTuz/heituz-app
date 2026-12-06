import { expect, test, type Page } from "@playwright/test";
import { bodiesOf, fixture, newConversationButton, PHONE, SESSION, TALK } from "./_agentFixture";

// "Talk to create": what happens around a request (the count, the confirmation, a send that fails), and where the focus,
// a menu and the user's words go when the screen changes under them. The frame is in studio-agent-panels.spec.ts.

const composer = (page: Page) => page.locator(".agent-composer textarea");
const sendButton = (page: Page) => page.locator(".agent-composer__send");
const appDialog = (page: Page) => page.locator(".run-plan--manage");

test("with no conversation on the server the tab opens on the first screen and creates nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const writes = await fixture(page, "ready", { empty: true });
  await expect(page.locator(".agent-first-run")).toBeVisible();
  await expect(composer(page)).toBeEnabled();
  await expect(newConversationButton(page)).toBeDisabled();
  expect(writes).toEqual([]);
});

test("the count chip travels with the request, and a request that does not reach the server gives its words back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const writes = await fixture(page, "ready", { acceptSettings: true });
  const four = page.locator(".agent-count-chips").getByRole("button", { name: "4", exact: true });
  await four.click();
  await expect(four).toHaveAttribute("aria-pressed", "true");
  await composer(page).fill("고양이 그려줘");
  await sendButton(page).click();
  // The queue refuses the request here, as a server that cannot be reached would.
  await expect(composer(page)).toHaveValue("고양이 그려줘");
  expect(writes).toEqual(["PATCH /api/agent/sessions/fixture", "POST /api/agent/sessions/fixture/queue"]);
  const sent = bodiesOf(writes)[1] as { prompt: string; options: Record<string, unknown> };
  expect(sent.prompt).toBe("고양이 그려줘");
  expect(sent.options.generationStrategy).toBe("manual");
  expect(sent.options.variants).toBe(4);
  expect(sent.options).not.toHaveProperty("maxAutoVariants");
  // Nothing of the request stays in the conversation: no words pinned to its end, no failure card without a way on.
  await expect(page.locator(".agent-message-list > *")).toHaveCount(0);
});

test("eight pictures are confirmed in the app's dialog before anything is sent", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const writes = await fixture(page);
  const words = "고양이 사진 8장 만들어줘";
  await composer(page).fill(words);
  await sendButton(page).click();
  await expect(appDialog(page)).toContainText("8");
  // The confirmation is the app's dialog: it has the dialog role, a name, and points at the question it asks.
  const confirmation = page.getByRole("dialog");
  await expect(confirmation).toHaveCount(1);
  await expect(confirmation).toHaveAccessibleName(/\S/);
  const questionId = await confirmation.getAttribute("aria-describedby");
  expect(questionId).toBeTruthy();
  await expect(page.locator(`[id="${questionId}"]`)).toContainText("8");
  await appDialog(page).locator("[data-modal-initial-focus]").click();
  // Not confirmed: nothing was sent and the words are back.
  await expect(composer(page)).toHaveValue(words);
  expect(writes).toEqual([]);
  await sendButton(page).click();
  await expect(composer(page)).toHaveValue("");
  await appDialog(page).getByRole("button").last().click();
  await expect(composer(page)).toHaveValue(words);
  expect(writes).toEqual(["POST /api/agent/sessions/fixture/queue"]);
  // Agreed to, the eight are allowed for this request although the conversation decides on four by itself.
  expect((bodiesOf(writes)[0] as { options: Record<string, unknown> }).options.maxAutoVariants).toBe(8);
});

test("the conversation list keeps the focus when a row's dialog is closed", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await fixture(page);
  await page.locator(".agent-chat-header__sessions").click();
  const drawer = page.locator(".agent-session-drawer");
  const menuButton = drawer.locator(".agent-session-row__actions > button");
  await menuButton.click();
  await drawer.getByRole("menuitem", { name: "대화 이름 바꾸기" }).click();
  await expect(appDialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(appDialog(page)).toHaveCount(0);
  await expect(drawer).toBeVisible();
  await expect(menuButton).toBeFocused();
});

test("phone: 'more' under a result stays inside the screen when the row is near the top of the conversation", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await fixture(page, "ready", TALK);
  const list = page.locator(".agent-message-list");
  const row = list.getByRole("group", { name: "이 결과로 할 수 있는 일" }).first();
  await row.evaluate(element => {
    const scroller = element.closest(".agent-message-list")!;
    scroller.scrollTop += element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 40;
  });
  await row.getByRole("button", { name: "더보기" }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveCount(3);
  // The menu is the kit's: it places itself where there is room, so it is never cut off by the list.
  const box = (await menu.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(PHONE.height);
  for (const item of await menu.getByRole("menuitem").all()) await item.click({ trial: true });
});

test("phone held sideways: the viewer gives the picture the room, not the caption and the filmstrip", async ({ page }) => {
  await page.setViewportSize({ width: 667, height: 375 });
  await fixture(page, "ready", TALK);
  await page.locator(".agent-message-list .agent-result-thumb").first().click();
  const viewer = page.getByRole("dialog", { name: "결과", exact: true });
  await expect(viewer).toBeVisible();
  await expect(viewer.locator(".agent-stage__filmstrip")).toBeHidden();
  expect((await viewer.locator(".agent-stage__viewport").boundingBox())!.height).toBeGreaterThanOrEqual(120);
  // The row of actions and the conversation's own control are still there, under the preview.
  await expect(viewer.getByRole("group", { name: "이 결과로 할 수 있는 일" })).toBeVisible();
  await expect(viewer.getByRole("button", { name: /이 그림(을 고치는 중| 고치기)/ })).toBeVisible();
});

test("what was being written for a new conversation is still there after a visit to the settings", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const writes = await fixture(page);
  await newConversationButton(page).click();
  await composer(page).fill("바닷가의 등대");
  const settingsNav = page.locator(".nav-rail").getByRole("button", { name: "설정", exact: true });
  await settingsNav.click();
  await expect(page.locator(".agent-chat")).toHaveCount(0);
  await settingsNav.click();
  // Back on the conversation that was not started yet, not on the server's newest one, and with the words kept.
  await expect(page.locator(".agent-first-run")).toBeVisible();
  await expect(composer(page)).toHaveValue("바닷가의 등대");
  await expect(page.locator(".agent-chat-header__sessions")).not.toContainText(SESSION.title);
  expect(writes).toEqual([]);
});

test("the photo example's sentence fills the conversation its photo created, not the next new one", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const writes = await fixture(page, "ready", { empty: true, acceptCreate: true });
  // The card opens the file picker; choosing a photo is what creates the conversation.
  await page.locator(".agent-first-run input[type='file']").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: Buffer.from("not a real picture") });
  await expect(composer(page)).toHaveValue("배경을 바닷가로 바꿔줘");
  expect(writes[0]).toBe("POST /api/agent/sessions");
  expect(writes.at(-1)).toBe("PATCH /api/agent/sessions/made");
  await newConversationButton(page).click();
  await expect(composer(page)).toHaveValue("");
});
