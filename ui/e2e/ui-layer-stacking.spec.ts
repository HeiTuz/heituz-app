import { test, expect, type Locator, type Page } from "@playwright/test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { DESKTOP_VIEWPORT, measureAll } from "./fixtures/form-language/_probe";
import { probes as B2b, openDialog } from "./fixtures/form-language/B2b";
import { serveNodeScreen, choices, EMPTY_SESSION, type FixtureSession } from "./_studioNodeHarness";

/**
 * Layers around a dialog (decisions-extra E11, plan v2 5.4 B2b): what stands above a Modal and what happens to Escape and to focus. The app has
 * no screen that puts a menu, a confirmation and a second dialog into one dialog, so a host page (fixtures/layer-stacking/host.tsx) builds
 * that with the real primitives and the real dialogs that moved onto them, in a corner of the page the app is already drawing. What each
 * scenario fixes:
 *  (a) a toast over a Modal can be pressed (its action and its close);  (b) a Menu inside a Modal takes the first Escape and the Modal the second,
 *  and focus returns to what opened it;  (c) a hint and an InfoTip draw above a Modal;  (d) a ConfirmDialog over a Modal answers one Escape;
 *  (e) a Modal over a Modal closes by two Escapes;  (f) the generation log's detail, which used to be a portal under the top layer, is on top and works;
 *  (g) the Escape, focus and scrim rules of the dialogs that moved onto Modal (formerly asserted in source by useModalFocus tests);
 *  (h) the workflow screen's dialogs (template picker, branch variants, reference picker) are one Modal each: one dialog role and no nested one, named by its
 *  own heading, one Escape closes it and focus goes back to what opened it (formerly asserted in source by the useModalFocus tests of their own copies).
 * Nothing waits on a clock: every step waits on a state, and the page's motion is reduced.
 */

const UI = fileURLToPath(new URL("../", import.meta.url));
const HOST_PATH = "/__layer-stacking-host.js";
let hostScript = "";

test.beforeAll(async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("./fixtures/layer-stacking/host.tsx", import.meta.url))], absWorkingDir: UI,
    bundle: true, write: false, platform: "browser", format: "iife", target: "es2022", jsx: "automatic", logLevel: "silent",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{"DEV":false,"PROD":true}' },
  });
  hostScript = result.outputFiles[0].text;
});

test.beforeEach(async ({ page }) => {
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
  // The app's page allows only its own scripts: the host is served from the app's origin as a file of its own, not injected inline.
  await page.route(`${origin}${HOST_PATH}`, (route) => route.fulfill({ contentType: "text/javascript", body: hostScript }));
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(DESKTOP_VIEWPORT);
});

async function openHost(page: Page): Promise<void> {
  await page.goto("/#home");
  await expect(page.locator(".app").first()).toBeVisible();
  await page.addScriptTag({ url: HOST_PATH });
  await expect(page.locator("#open-a")).toBeVisible();
}

const log = (page: Page) => page.evaluate(() => window.__log ?? []);
const activeId = (page: Page) => page.evaluate(() => document.activeElement?.id ?? "");
const dialogA = (page: Page) => page.getByRole("dialog", { name: "모달 A" });

/** What a pointer would hit at the element's centre when it is not the element itself or inside it (null when it is); the answer names the cover. */
const coverOf = (locator: Locator) => locator.evaluate((element) => {
  const box = element.getBoundingClientRect();
  const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  return hit !== null && element.contains(hit) ? null : `${hit?.tagName.toLowerCase()}.${hit?.className} at ${Math.round(box.x + box.width / 2)},${Math.round(box.y + box.height / 2)}`;
});

async function openA(page: Page): Promise<Locator> {
  await openHost(page);
  await page.locator("#open-a").click();
  await expect(dialogA(page)).toBeVisible();
  return dialogA(page);
}

test("(a) a toast over a Modal can be pressed: its action runs and its close removes it", async ({ page }) => {
  const modal = await openA(page);
  await modal.locator("#a-toast").click();
  const toast = page.locator(".toast").first();
  await expect(toast).toBeVisible();
  const action = toast.locator(".toast__cta");
  const close = toast.locator(".toast__dismiss");
  // The card arrives with a short move: it is measured when it has come to rest in the window.
  await expect(action).toBeInViewport({ ratio: 1 });
  await expect(close).toBeInViewport({ ratio: 1 });
  expect(await coverOf(action), "nothing covers the toast's action").toBeNull();
  expect(await coverOf(close), "nothing covers the toast's close").toBeNull();
  await action.click();
  await expect.poll(() => log(page)).toContain("toast-cta");
  await close.click();
  await expect(toast).toBeHidden();
  await expect(modal, "pressing the toast leaves the dialog where it was").toBeVisible();
});

test("(b) a Menu in a Modal takes the first Escape, the Modal the second, and focus goes back to what opened the Modal", async ({ page }) => {
  const modal = await openA(page);
  await modal.locator("#a-menu").click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(modal, "the first Escape closed the menu only").toBeVisible();
  await expect.poll(() => activeId(page)).toBe("a-menu");
  await page.keyboard.press("Escape");
  await expect(modal).toBeHidden();
  await expect.poll(() => activeId(page)).toBe("open-a");
  expect(await log(page)).toContain("a.onClose(escape)");
});

test("(c) a hint is drawn above a Modal", async ({ page }) => {
  const modal = await openA(page);
  await modal.locator("#a-hint").hover();
  const hint = page.getByRole("tooltip").filter({ hasText: "힌트 문장" });
  await expect(hint).toBeVisible();
  expect(await coverOf(hint), "nothing covers the hint").toBeNull();
});

test("(c) an InfoTip is drawn above a Modal and takes the first Escape", async ({ page }) => {
  const modal = await openA(page);
  const trigger = modal.getByRole("button", { name: /대상/ });
  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  // The words are also read out by a live region that astryx keeps in the page: the tip is the one that is not that region.
  const tip = page.getByText("도움말 문구입니다", { exact: true }).and(page.locator(":not([data-astryx-modal-live-region])"));
  await expect(tip).toBeVisible();
  expect(await coverOf(tip), "nothing covers the InfoTip's text").toBeNull();
  await page.keyboard.press("Escape");
  await expect(trigger, "Escape closes the tip first").toHaveAttribute("aria-expanded", "false");
  await expect(modal, "and leaves the dialog open").toBeVisible();
});

test("(d) a ConfirmDialog over a Modal answers one Escape and gives focus back to its opener", async ({ page }) => {
  const modal = await openA(page);
  await modal.locator("#a-confirm").click();
  const confirm = page.getByRole("alertdialog", { name: "지울까요?" });
  await expect(confirm).toBeVisible();
  expect(await coverOf(confirm.getByRole("button", { name: "그만두기" })), "nothing covers the confirmation").toBeNull();
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(modal, "the Modal underneath stays open").toBeVisible();
  await expect.poll(() => activeId(page)).toBe("a-confirm");
  expect(await log(page)).toEqual(expect.arrayContaining(["confirm.onCancel"]));
  expect(await log(page)).not.toContain("a.onClose(escape)");
});

test("(e) a Modal over a Modal closes by two Escapes, each returning focus to what opened that layer", async ({ page }) => {
  const modal = await openA(page);
  await modal.locator("#a-modal-b").click();
  const second = page.getByRole("dialog", { name: "모달 B" });
  await expect(second).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(second).toBeHidden();
  await expect(modal).toBeVisible();
  await expect.poll(() => activeId(page)).toBe("a-modal-b");
  await page.keyboard.press("Escape");
  await expect(modal).toBeHidden();
  await expect.poll(() => activeId(page)).toBe("open-a");
  expect((await log(page)).filter((line) => line.endsWith("onClose(escape)"))).toEqual(["b.onClose(escape)", "a.onClose(escape)"]);
});

test("(f) the generation log's detail opens above a Modal, can be used, and is no longer a portal into the page", async ({ page }) => {
  const modal = await openA(page);
  await modal.locator("#a-log").click();
  const detail = page.getByRole("dialog", { name: /요청|생성/ }).filter({ has: page.locator("[data-modal-initial-focus]") });
  await expect(detail).toBeVisible();
  const copy = detail.locator("[data-modal-initial-focus]");
  expect(await coverOf(copy), "nothing covers the detail's action").toBeNull();
  expect(await coverOf(detail.getByRole("button", { name: "닫기" })), "nothing covers the detail's close").toBeNull();
  await copy.click();
  await expect.poll(() => log(page)).toContain("log.copy");
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();
  await expect(modal).toBeVisible();
  await expect.poll(() => activeId(page)).toBe("a-log");
});

test("(g) a dialog that moved onto Modal: first focus on its marked control, Tab stays inside, Escape answers it, focus goes back", async ({ page }) => {
  await openHost(page);
  await page.locator("#open-api").click();
  const dialog = page.getByRole("dialog", { name: /GPT API/ });
  await expect(dialog).toBeVisible();
  const ok = dialog.getByRole("button", { name: "확인" });
  await expect(ok).toBeFocused();
  await page.keyboard.press("Tab");
  expect(await dialog.evaluate((element) => element.contains(document.activeElement)), "Tab does not leave the dialog").toBe(true);
  await page.keyboard.press("Shift+Tab");
  expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect.poll(() => activeId(page)).toBe("open-api");
});

test("(g) the custom-size confirmation: Cancel holds first focus, a press on the scrim does not answer it, Escape cancels", async ({ page }) => {
  await openHost(page);
  await page.locator("#open-size").click();
  const dialog = page.getByRole("dialog", { name: /크기/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-modal-initial-focus]")).toBeFocused();
  await page.mouse.click(4, 4);
  await expect(dialog, "the scrim does not dismiss a question").toBeVisible();
  expect(await page.evaluate(() => window.__store.getState().customSizeConfirm !== null)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.__store.getState().customSizeConfirm)).toBeNull();
  await expect.poll(() => activeId(page)).toBe("open-size");
});

test("(g) approving a size steps its confirmation aside while the answer runs, so a dialog the answer opens is not drawn under it, and brings it back on a no", async ({ page }) => {
  await openHost(page);
  // The store's confirm is the one thing replaced: it stands for the answer that opens a dialog of its own (the confirmation of a run of several images).
  await page.evaluate(() => {
    window.__store.setState({ confirmCustomSizeAdjustment: () => new Promise<void>((resolve) => { window.__answer = resolve; }) });
  });
  await page.locator("#open-size").click();
  const dialog = page.getByRole("dialog", { name: /크기/ });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "승인 후 생성" }).click();
  await expect(dialog, "the confirmation is not on the screen while the answer runs").toBeHidden();
  await expect.poll(() => page.evaluate(() => typeof window.__answer)).toBe("function");
  await page.evaluate(() => window.__answer());
  await expect(dialog, "the answer was no (the size is still pending): the confirmation is back").toBeVisible();
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.__store.getState().customSizeConfirm)).toBeNull();
});

/** The form-language probes of the dialogs (V1, V2): buttons 32, inputs 32 with a 10px corner, cards 12. The dialogs open from the screens' own controls. */
for (const probe of B2b) {
  test(`B2b form language ${probe.id}`, async ({ page }) => {
    await page.setViewportSize(probe.viewport ?? DESKTOP_VIEWPORT);
    await openDialog(page, probe);
    await expect(page.locator(probe.selector).first()).toBeVisible();
    const measured = await measureAll(page, probe);
    expect(measured.length, "matches").toBeGreaterThan(0);
    for (const [at, one] of measured.entries()) {
      const where = `match ${at + 1} of ${measured.length}`;
      if (probe.height !== undefined) expect(one.height, `${where} height`).toBe(probe.height);
      if (probe.radius !== undefined) expect(one.radius, `${where} radius`).toBe(probe.radius);
      if (probe.astryx !== undefined) expect(one.astryx, `${where} drawn by an astryx component`).toBe(probe.astryx);
    }
  });
}

/** The workflow screen's dialogs (B7b): each is a Modal, not a dialog inside a backdrop that is itself a dialog. */
const REFERENCE_SESSION: FixtureSession = { id: "node-ref", title: "ref", updatedAt: 3, nodes: [{ id: "load", x: 200, y: 150, data: { nodeType: "element-reference", elementId: null, refCount: 0, missing: true } }] };

async function expectOneDialog(page: Page, name: string | RegExp): Promise<Locator> {
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("dialog"), "exactly one dialog on the page").toHaveCount(1);
  await expect(page.locator('[role="dialog"] [role="dialog"], [aria-modal="true"] [aria-modal="true"]'), "no dialog inside a dialog").toHaveCount(0);
  return dialog;
}

test("(h) the template picker is one dialog named by its heading, one Escape closes it and focus goes back to the canvas", async ({ page }) => {
  await serveNodeScreen(page, [EMPTY_SESSION]);
  await page.goto("/#node");
  await choices(page).nth(1).click();
  const dialog = await expectOneDialog(page, "템플릿");
  await expect(dialog.getByRole("textbox", { name: /검색/ }), "first focus is on the search field").toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The screen puts focus back on its canvas (so the canvas shortcuts work again), not on the choice that is retired with the empty state.
  await expect(page.locator(".node-canvas").first()).toBeFocused();
});

test("(h) the branch dialog is one form dialog: a press on the scrim does not close it, Escape does, and focus goes back to the canvas", async ({ page }) => {
  // The branch needs one image node that feeds another: the fixture is two nodes and the edge between them.
  const node = (id: string, x: number) => ({ id, x, y: 120, data: { prompt: id, provider: "oauth", model: "gpt-6-luna", status: "ready", imageUrl: `/generated/${id}.png` } });
  const session = { id: "node-branch", title: "branch", createdAt: 1, updatedAt: 3, graphVersion: 0, nodes: [node("a", 120), node("b", 520)],
    edges: [{ id: "a-b", source: "a", target: "b", data: { sourceHandle: "image-out", targetHandle: "img1" } }] };
  await page.addInitScript(() => localStorage.setItem("imggen2.activeSessionId", "node-branch"));
  await page.route("**/api/sessions**", (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ json: { ok: true, nodes: 2, edges: 1, graphVersion: 1 } });
    return route.fulfill({ json: new URL(route.request().url()).pathname === "/api/sessions" ? { sessions: [{ ...session, nodeCount: 2 }] } : { session } });
  });
  await page.route("**/generated/*.png", (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="gray"/></svg>' }));
  await page.goto("/#node");
  await expect(page.locator(".image-node")).toHaveCount(2);
  await page.locator('.react-flow__node[data-id="a"] .image-node__id').click();
  const opener = page.locator(".node-selection-toolbox").getByRole("button", { name: "분기", exact: true });
  await opener.click();
  await expectOneDialog(page, "변형 만들기");
  await page.mouse.click(4, 4);
  await expect(page.getByRole("dialog"), "a press outside does not answer a form").toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".node-canvas").first()).toBeFocused();
});

test("(h) the reference picker is one dialog over the node, keys inside it do not reach the canvas, and Escape gives focus back to its button", async ({ page }) => {
  await serveNodeScreen(page, [REFERENCE_SESSION]);
  await page.route("**/api/history**", (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.goto("/#node");
  const opener = page.getByRole("button", { name: "라이브러리에서 선택", exact: true });
  await opener.click();
  const dialog = await expectOneDialog(page, "이미지 선택");
  await dialog.getByRole("button", { name: "보관함", exact: true }).focus();
  await page.keyboard.press("Delete");
  await expect(page.locator(".element-reference-node"), "Delete in the dialog does not delete the node").toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(opener).toBeFocused();
});
