import { test, expect } from "@playwright/test";
import { useStudioNodeHarness, EMPTY_SESSION, RECENT_SESSION, serveNodeScreen, choices, sidebar, sidebarTab, sidebarPanel } from "./_studioNodeHarness";

/** Start card, templates and recent: the three first choices, the template dialog and import, and opening the built-in template. Shared setup is in _studioNodeHarness.ts. */
useStudioNodeHarness();

test("template import keeps one sidebar entry and sends the chosen file without generating", async ({ page }) => {
  const submits = await serveNodeScreen(page, [EMPTY_SESSION]);
  const imported: string[] = [];
  await page.route("**/api/node-templates/import", route => {
    imported.push(route.request().postData() ?? "");
    return route.fulfill({ status: 400, json: { code: "TEMPLATE_FILE_KIND", error: "fixture invalid template" } });
  });
  await page.goto("/#node");
  // Opening a template is a button of the Workflow tab now (B7a): the sidebar has no tab of its own for it.
  await expect(sidebar(page).getByRole("button", { name: "템플릿", exact: true })).toHaveCount(0);
  await sidebarTab(page, "워크플로").click();
  await sidebarPanel(page).getByRole("button", { name: "템플릿 열기", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "템플릿", exact: true });
  const bounds = (await dialog.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  const chooser = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: "가져오기", exact: true }).click();
  await (await chooser).setFiles({ name: "bad.json", mimeType: "application/json", buffer: Buffer.from('{"kind":"other"}') });
  await expect(dialog.getByRole("alert")).toHaveText("HeiTuz 템플릿 파일이 아니에요.");
  expect(imported).toEqual(['{"kind":"other"}']);
  expect(submits).toEqual([]);
});

test("empty canvas offers blank, template and recent graph in that order, and recent stays off without a saved graph", async ({ page }) => {
  await serveNodeScreen(page, [EMPTY_SESSION]);
  await page.goto("/#node");
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "node");
  await expect(page.getByRole("heading", { name: "워크플로" })).toBeVisible();
  await expect(choices(page)).toHaveCount(3);
  await expect(page.locator(".node-empty-state__choice-title")).toHaveText(["빈 워크플로", "템플릿 열기", "최근 워크플로"]);
  await expect(choices(page).nth(0)).toBeEnabled();
  await expect(choices(page).nth(1)).toBeEnabled();
  await expect(choices(page).nth(2)).toBeDisabled();
  await expect(choices(page).nth(2).locator(".node-empty-state__choice-description")).toHaveText("아직 이어서 열 수 있는 최근 워크플로가 없어요.");
});

test("starting blank adds one empty image node, retires the choices and sends no generation", async ({ page }) => {
  const submits = await serveNodeScreen(page, [EMPTY_SESSION]);
  await page.goto("/#node");
  await expect(choices(page)).toHaveCount(3);
  await choices(page).nth(0).click();
  await expect(page.locator(".image-node")).toHaveCount(1);
  await expect(page.locator(".node-empty-state")).toHaveCount(0);
  await sidebarTab(page, "노드").click();
  await expect(sidebarPanel(page).getByRole("button", { name: "이미지 추가", exact: true })).toBeEnabled();
  expect(submits).toEqual([]);
});

test("the template choice opens the template picker over the canvas and Escape closes it", async ({ page }) => {
  const submits = await serveNodeScreen(page, [EMPTY_SESSION]);
  await page.goto("/#node");
  await choices(page).nth(1).click();
  const picker = page.getByRole("dialog", { name: "템플릿", exact: true });
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(choices(page)).toHaveCount(3);
  expect(submits).toEqual([]);
});

test("the recent choice resumes the most recent saved graph", async ({ page }) => {
  const submits = await serveNodeScreen(page, [EMPTY_SESSION, RECENT_SESSION]);
  await page.goto("/#node");
  await expect(choices(page).nth(2)).toBeEnabled();
  await choices(page).nth(2).click();
  await expect(page.locator(".image-node")).toHaveCount(1);
  await expect(page.locator(".image-node textarea")).toHaveValue("Recent graph prompt");
  await expect(page.locator(".node-empty-state")).toHaveCount(0);
  expect(submits).toEqual([]);
});

test("the Workflow tab opens a template, keeps the session picker and saves as a template", async ({ page }) => {
  const submits = await serveNodeScreen(page, [EMPTY_SESSION]);
  await page.goto("/#node");
  await sidebarTab(page, "워크플로").click();
  await sidebarPanel(page).getByRole("button", { name: "템플릿 열기", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "템플릿", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "템플릿", exact: true })).toBeHidden();
  await expect(sidebarPanel(page).locator(".session-current")).toContainText("Empty fixture");
  await expect(sidebarPanel(page).getByRole("button", { name: "템플릿으로 저장", exact: true })).toBeDisabled();
  await expect(sidebarPanel(page).getByRole("button", { name: "최근 워크플로 열기", exact: true })).toBeDisabled();
  expect(submits).toEqual([]);
});

test("a double click on the built-in template opens it as a new workflow once, says so and keeps the form banner quiet until an edit", async ({ page }) => {
  const submits = await serveNodeScreen(page, [EMPTY_SESSION]);
  const created: string[] = [];
  // The new session is a fixture too: the preview server's per-minute budget is spent by the earlier tests in this file.
  await page.route("**/api/sessions", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    created.push(route.request().url());
    return route.fulfill({ json: { session: { id: "node-template-new", title: "Template fixture", createdAt: 3, updatedAt: 3, graphVersion: 0, nodes: [], edges: [], nodeCount: 0 } } });
  });
  await page.goto("/#node");
  await choices(page).nth(1).click();
  const picker = page.getByRole("dialog", { name: "템플릿", exact: true });
  const card = picker.locator(".node-template-picker__card-main").filter({ hasText: "기본 이미지" });
  await expect(card).toHaveCount(1);
  // One click only selects the card; nothing is opened yet.
  await card.click();
  await expect(card).toHaveAttribute("aria-pressed", "true");
  await expect(picker).toBeVisible();
  expect(created).toEqual([]);
  await card.dblclick();
  await expect(picker).toBeHidden();
  await expect(page.locator(".node-studio-status")).toHaveText("“기본 이미지” 템플릿으로 새 워크플로를 열었어요.");
  // The form's MPW switch is off in this fixture, so the built-in graph is text → image with no MPW node (an MPW node on the canvas always refines).
  await expect(page.locator(".react-flow__node")).toHaveCount(2);
  await expect(page.locator(".react-flow__node-mpwNode")).toHaveCount(0);
  expect(created).toHaveLength(1);
  await expect(page.locator(".form-graph-banner")).toHaveCount(0);
  await page.locator(".react-flow__node-textNode textarea").fill("a harbour at dusk");
  await expect(page.locator(".form-graph-banner")).toContainText("폼과 같음");
  expect(created).toHaveLength(1);
  expect(submits).toEqual([]);
});

test("on a short phone the template setup panel stops above the bottom toggles and every entry can be pressed", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await serveNodeScreen(page, [EMPTY_SESSION]);
  await page.route("**/api/sessions", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    return route.fulfill({ json: { session: { id: "node-template-new", title: "Template fixture", createdAt: 3, updatedAt: 3, graphVersion: 0, nodes: [], edges: [], nodeCount: 0 } } });
  });
  await page.goto("/#node");
  await choices(page).nth(1).click();
  await page.getByRole("dialog", { name: "템플릿", exact: true }).locator(".node-template-picker__card-main").filter({ hasText: "기본 이미지" }).dblclick();
  const panel = page.locator(".template-setup-panel");
  await expect(panel).toBeVisible();
  // Choosing an entry selects its node, and the selection toolbox then takes the row above the panel.
  await panel.locator("li .action-btn").first().click();
  await expect(page.locator(".node-selection-toolbox")).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const box = document.querySelector(".template-setup-panel")!.getBoundingClientRect();
    const toggleTop = Math.min(...[...document.querySelectorAll(".node-selection-toggle, .node-minimap-toggle")].map((t) => t.getBoundingClientRect().top));
    // An entry scrolled out of the panel is not pressable by design; the ones inside it must be the top element at their left edge.
    const hidden = [...document.querySelectorAll(".template-setup-panel li .action-btn")].filter((b) => {
      const r = b.getBoundingClientRect();
      return r.top >= box.top && r.bottom <= box.bottom && !b.contains(document.elementFromPoint(r.left + 4, (r.top + r.bottom) / 2));
    }).length;
    return { hidden, clearOfToggles: toggleTop - box.bottom >= 8 };
  })).toEqual({ hidden: 0, clearOfToggles: true });
});
