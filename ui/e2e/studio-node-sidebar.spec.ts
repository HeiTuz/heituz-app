import { test, expect } from "@playwright/test";
import { useStudioNodeHarness, EMPTY_SESSION, RECENT_SESSION, serveNodeScreen, choices, sidebar, sidebarTab, sidebarPanel, elementsPanel, pane, nodePalette, canvasMenu, rightTab, paneAt, expectNodeNear } from "./_studioNodeHarness";

/** Sidebar, right panel and canvas menu: the sidebar tabs and panels, the right panel tabs, the node search, the canvas menu and library drops. Shared setup is in _studioNodeHarness.ts. */
useStudioNodeHarness();

test("the sidebar tabs open one panel at a time and a second press closes it", async ({ page }) => {
  const submits = await serveNodeScreen(page, [EMPTY_SESSION]);
  await page.goto("/#node");
  await expect(sidebar(page)).toBeVisible();
  await expect(sidebarPanel(page)).toHaveCount(0);
  for (const name of ["노드", "모델", "워크플로", "실행 내역", "도움말"]) await expect(sidebarTab(page, name)).toBeVisible();
  const nodes = sidebarTab(page, "노드"), jobs = sidebarTab(page, "실행 내역");
  await expect(nodes).toHaveAttribute("aria-expanded", "false");
  await nodes.click();
  await expect(nodes).toHaveAttribute("aria-expanded", "true");
  await expect(sidebarPanel(page).getByRole("heading", { name: "노드", level: 2 })).toBeVisible();
  await jobs.click();
  await expect(jobs).toHaveAttribute("aria-expanded", "true");
  await expect(nodes).toHaveAttribute("aria-expanded", "false");
  await expect(sidebarPanel(page).getByRole("heading", { name: "실행 내역", level: 2 })).toBeVisible();
  await expect(sidebarPanel(page).getByText("진행 중인 작업이 없어요.")).toBeVisible();
  await jobs.click();
  await expect(jobs).toHaveAttribute("aria-expanded", "false");
  await expect(sidebarPanel(page)).toHaveCount(0);
  await nodes.click();
  await expect(sidebarPanel(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sidebarPanel(page)).toHaveCount(0);
  await expect(nodes).toBeFocused();
  expect(submits).toEqual([]);
});

test("the Nodes tab omits asset cards and adds the quick nodes to the canvas", async ({ page }) => {
  const submits = await serveNodeScreen(page, [EMPTY_SESSION]);
  await page.goto("/#node");
  await expect(elementsPanel(page)).toHaveCount(0);
  // The open panel sits over the empty-state cards, so the blank canvas is started before the panel opens.
  await choices(page).nth(0).click();
  await expect(page.locator(".image-node")).toHaveCount(1);
  await sidebarTab(page, "노드").click();
  await expect(elementsPanel(page)).toHaveCount(0);
  await expect(page.locator(".node-element-tray")).toHaveCount(0);
  await sidebarPanel(page).getByRole("button", { name: "텍스트 추가", exact: true }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(2);
  await sidebarPanel(page).getByRole("button", { name: "이미지 추가", exact: true }).click();
  await expect(page.locator(".image-node")).toHaveCount(2);
  await sidebarPanel(page).getByRole("searchbox", { name: "노드 검색" }).fill("MPW");
  await expect(sidebarPanel(page).getByRole("button", { name: /^프롬프트 다듬기/ })).toHaveCount(1);
  await expect(sidebarPanel(page).getByRole("button", { name: /^이미지 생성/ })).toHaveCount(0);
  await sidebarTab(page, "노드").click();
  await expect(elementsPanel(page)).toHaveCount(0);
  expect(submits).toEqual([]);
});

test("the Help tab lists the shortcuts the canvas handles", async ({ page }) => {
  await serveNodeScreen(page, [EMPTY_SESSION]);
  await page.goto("/#node");
  await sidebarTab(page, "도움말").click();
  await expect(sidebarPanel(page).locator("kbd")).toHaveText(["/", "⌘/Ctrl + Z", "⌘/Ctrl + Shift + Z", "Delete", "Esc"]);
});

test("the right panel switches between the prompt library and the detail settings", async ({ page }) => {
  await serveNodeScreen(page, [EMPTY_SESSION]);
  await page.goto("/#node");
  // With no node chosen the panel is closed on a wide screen (B7a): the toggle opens it.
  await expect(page.locator(".right-panel")).toBeHidden();
  await page.getByRole("button", { name: "패널 보기" }).click();
  await expect(page.locator(".right-panel")).toBeVisible();
  await expect(rightTab(page, "생성 옵션")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#right-panel-tab-settings")).toBeVisible();
  await rightTab(page, "라이브러리").click();
  await expect(rightTab(page, "라이브러리")).toHaveAttribute("aria-selected", "true");
  await expect(rightTab(page, "생성 옵션")).toHaveAttribute("aria-selected", "false");
  await expect(page.locator("#right-panel-tab-library")).toBeVisible();
  await expect(page.locator("#right-panel-tab-settings")).toHaveCount(0);
  await rightTab(page, "생성 옵션").click();
  await expect(rightTab(page, "생성 옵션")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#right-panel-tab-settings")).toBeVisible();
  await expect(page.locator("#right-panel-tab-library")).toHaveCount(0);
});

test("a double click on empty canvas opens the node search there and Enter adds that node at the click", async ({ page }) => {
  const submits = await serveNodeScreen(page, [RECENT_SESSION]);
  await page.goto("/#node");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  const point = await paneAt(page);
  await page.mouse.dblclick(point.x, point.y);
  await expect(nodePalette(page)).toBeVisible();
  await expect(nodePalette(page).locator("input")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".react-flow__node")).toHaveCount(2);
  await expect(nodePalette(page)).toHaveCount(0);
  await expectNodeNear(page, point);
  expect(submits).toEqual([]);
});

test("a double click on a node does not open the node search", async ({ page }) => {
  const submits = await serveNodeScreen(page, [RECENT_SESSION]);
  await page.goto("/#node");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  await page.locator(".react-flow__node").first().dblclick({ position: { x: 4, y: 4 } });
  await expect(nodePalette(page)).toHaveCount(0);
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  expect(submits).toEqual([]);
});

test("the canvas menu adds a node at the right-click, moves with the arrow keys and closes on Escape", async ({ page }) => {
  const submits = await serveNodeScreen(page, [RECENT_SESSION]);
  await page.goto("/#node");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  const point = await paneAt(page);
  await page.mouse.click(point.x, point.y, { button: "right" });
  await expect(canvasMenu(page)).toBeVisible();
  await expect(canvasMenu(page).getByRole("menuitem")).toHaveText(["노드 검색…", "텍스트 추가", "이미지 추가", "이미지 저장"]);
  await expect(canvasMenu(page).getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(canvasMenu(page).getByRole("menuitem", { name: "텍스트 추가" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(canvasMenu(page)).toHaveCount(0);
  await expect(page.locator(".node-canvas")).toBeFocused();
  await page.mouse.click(point.x, point.y, { button: "right" });
  await canvasMenu(page).getByRole("menuitem", { name: "텍스트 추가" }).click();
  await expect(canvasMenu(page)).toHaveCount(0);
  await expect(page.locator(".react-flow__node")).toHaveCount(2);
  await expectNodeNear(page, point);
  expect(submits).toEqual([]);
});

test("the canvas menu closes when the window is resized or loses focus, and on a press outside it", async ({ page }) => {
  const submits = await serveNodeScreen(page, [RECENT_SESSION]);
  await page.goto("/#node");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  const size = page.viewportSize();
  if (!size) throw new Error("the page has no viewport size");
  const open = async () => {
    const point = await paneAt(page);
    await page.mouse.click(point.x, point.y, { button: "right" });
    await expect(canvasMenu(page)).toBeVisible();
    return point;
  };
  await open();
  await page.setViewportSize({ width: size.width - 40, height: size.height });
  await expect(canvasMenu(page)).toHaveCount(0);
  await open();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(canvasMenu(page)).toHaveCount(0);
  const point = await open();
  await page.mouse.click(point.x - 30, point.y - 30);
  await expect(canvasMenu(page)).toHaveCount(0);
  expect(submits).toEqual([]);
});

test("the canvas menu's search item opens the node search at the same point", async ({ page }) => {
  const submits = await serveNodeScreen(page, [RECENT_SESSION]);
  await page.goto("/#node");
  const point = await paneAt(page);
  await page.mouse.click(point.x, point.y, { button: "right" });
  await canvasMenu(page).getByRole("menuitem", { name: "노드 검색…" }).click();
  await expect(canvasMenu(page)).toHaveCount(0);
  await expect(nodePalette(page)).toBeVisible();
  await nodePalette(page).locator("input").fill("MPW");
  await page.keyboard.press("Enter");
  await expect(page.locator(".react-flow__node")).toHaveCount(2);
  await expectNodeNear(page, point);
  expect(submits).toEqual([]);
});

test("a library entry dragged from the Nodes tab lands as a node where it is dropped", async ({ page }) => {
  const submits = await serveNodeScreen(page, [RECENT_SESSION]);
  await page.goto("/#node");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  await sidebarTab(page, "노드").click();
  await sidebarPanel(page).getByRole("searchbox", { name: "노드 검색" }).fill("MPW");
  const entry = sidebarPanel(page).getByRole("button", { name: /^프롬프트 다듬기/ });
  await expect(entry).toHaveAttribute("draggable", "true");
  const point = await paneAt(page);
  const box = await pane(page).boundingBox();
  if (!box) throw new Error("the canvas pane has no box");
  await entry.dragTo(pane(page), { targetPosition: { x: point.x - box.x, y: point.y - box.y } });
  await expect(page.locator(".react-flow__node")).toHaveCount(2);
  await expectNodeNear(page, point);
  expect(submits).toEqual([]);
});

test("a clicked library entry adds its own node kind: image-save builds a save node, not an image node", async ({ page }) => {
  const submits = await serveNodeScreen(page, [RECENT_SESSION]);
  await page.goto("/#node");
  await expect(page.locator(".image-node")).toHaveCount(1);
  await sidebarTab(page, "노드").click();
  await sidebarPanel(page).getByRole("searchbox", { name: "노드 검색" }).fill("저장");
  // The library entry sits in the command list (draggable), unlike the quick-add button of the same label.
  const entry = sidebarPanel(page).locator(".node-command-palette__list").getByRole("button", { name: /^이미지 저장/ });
  await expect(entry).toHaveCount(1);
  await entry.click();
  await expect(page.locator(".image-save-node")).toHaveCount(1);
  await expect(page.locator(".image-node")).toHaveCount(1);
  await sidebarPanel(page).getByRole("searchbox", { name: "노드 검색" }).fill("");
  await sidebarPanel(page).getByRole("button", { name: "이미지 저장", exact: true }).click();
  await expect(page.locator(".image-save-node")).toHaveCount(2);
  await expect(page.locator(".image-node")).toHaveCount(1);
  expect(submits).toEqual([]);
});
