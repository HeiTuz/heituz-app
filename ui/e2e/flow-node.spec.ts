import { test, expect, type Locator, type Page } from "@playwright/test";
import { startFlow } from "./_flowSteps";
import { useStudioNodeHarness, serveNodeScreen, sidebar, sidebarTab, sidebarPanel, type FixtureNode, type FixtureSession } from "./_studioNodeHarness";

/**
 * The workflow flow (plan v2 F8, F14, M10, M7): a node is added and shown in two actions, only the chosen nodes run in three, the run bar says what it
 * will make and why it cannot, and the canvas is wide. Nothing here generates: the screen is served from fixtures, the dry run is answered by the
 * harness and every run is refused (a run that was started is a failure of the test).
 */
useStudioNodeHarness();
test.use({ reducedMotion: "reduce" });

const node = (id: string, x: number, y: number, prompt: string): FixtureNode => ({ id, x, y, data: { prompt, status: "empty" } });
// The ids are the kind that used to show in the plan ("nc_…", "gen…"): the names the person reads must not be them.
const SESSION: FixtureSession = { id: "flow-node", title: "Flow fixture", updatedAt: 5, nodes: [node("nc_8f2a1b", 200, 150, "a lighthouse at dusk"), node("gen_77c", 700, 150, "a harbour at night")] };

const RUN_PLAN_ID = /^np_/;
const ESTIMATE_ID = /^qp_/;

/** Every request body the app made to /api/runs, told apart: the run's own plan (np_), the estimate (qp_) and a start (no dryRun). */
function watchRuns(page: Page) {
  const seen = { plans: [] as { targets: string[] }[], estimates: [] as { targets: string[] }[], starts: [] as string[] };
  page.on("request", (request) => {
    if (request.method() !== "POST" || new URL(request.url()).pathname !== "/api/runs") return;
    const body = request.postDataJSON() as { requestId: string; targets: string[]; dryRun?: boolean };
    if (body.dryRun !== true) seen.starts.push(body.requestId);
    else if (ESTIMATE_ID.test(body.requestId)) seen.estimates.push({ targets: body.targets });
    else if (RUN_PLAN_ID.test(body.requestId)) seen.plans.push({ targets: body.targets });
  });
  return seen;
}

const box = async (locator: Locator) => {
  const found = await locator.boundingBox();
  if (!found) throw new Error("no box");
  return found;
};

/** The part of the canvas a person can see: right of the sidebar (and its open panel), under the run bar, inside the canvas. */
async function visibleRegion(page: Page) {
  const canvas = await box(page.locator(".react-flow"));
  const side = await box(sidebar(page).locator(".node-studio-sidebar__tabs"));
  const open = await sidebarPanel(page).boundingBox();
  const bar = await box(page.locator(".node-run-bar"));
  return { left: Math.max(side.x + side.width, open ? open.x + open.width : 0), top: Math.max(canvas.y, bar.y + bar.height), right: canvas.x + canvas.width, bottom: canvas.y + canvas.height };
}

test("F8: a node is added from the sidebar in two actions, and it is chosen and in view", async ({ page }) => {
  const submits = await serveNodeScreen(page, [SESSION]);
  const runs = watchRuns(page);
  await page.goto("/#node");
  await expect(page.locator(".image-node")).toHaveCount(2);
  const flow = startFlow(page);
  await flow.click(sidebarTab(page, "노드"));
  await flow.click(sidebarPanel(page).getByRole("button", { name: "이미지 추가", exact: true }));
  expect(flow.count()).toBe(2);
  await expect(page.locator(".image-node")).toHaveCount(3);
  // The new node is the only one chosen, and the canvas has gone to it: whole, right of the open panel, under the run bar.
  const added = page.locator(".react-flow__node.selected");
  await expect(added).toHaveCount(1);
  await expect(added).not.toHaveAttribute("data-id", /^(nc_8f2a1b|gen_77c)$/);
  // The canvas flashes the node it was taken to (the attribute is set when the move is made, and the move is instant under reduced motion): that is the
  // signal, not a wait. Two frames later the viewport the move set has been drawn.
  await expect(added).toHaveAttribute("data-node-flash", "");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const around = await visibleRegion(page);
  const at = await box(added);
  expect(at.x, "right of the open panel").toBeGreaterThanOrEqual(around.left - 1);
  expect(at.y, "under the run bar").toBeGreaterThanOrEqual(around.top - 1);
  expect(at.x + at.width).toBeLessThanOrEqual(around.right + 1);
  expect(at.y + at.height).toBeLessThanOrEqual(around.bottom + 1);
  // The status line says it was added (the words are the screen's own; that there are some is what is asked).
  await expect(page.locator(".node-studio-status")).toHaveText(/\S/);
  expect(submits).toEqual([]);
  expect(runs.starts).toEqual([]);
});

test("F8 on a phone: adding closes the sheet that covered the canvas, and the node is chosen", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const submits = await serveNodeScreen(page, [SESSION]);
  await page.goto("/#node");
  await expect(page.locator(".image-node")).toHaveCount(2);
  await sidebarTab(page, "노드").click();
  await expect(sidebarPanel(page)).toBeVisible();
  await sidebarPanel(page).getByRole("button", { name: "이미지 추가", exact: true }).click();
  await expect(sidebarPanel(page)).toHaveCount(0);
  await expect(page.locator(".image-node")).toHaveCount(3);
  await expect(page.locator(".react-flow__node.selected")).toHaveCount(1);
  await expect(page.locator(".node-studio-status")).toHaveText(/\S/);
  expect(submits).toEqual([]);
});

test("F8: only the chosen node runs in three actions, the plan names it by what it is, and the run target does not follow the choice", async ({ page }) => {
  const submits = await serveNodeScreen(page, [SESSION]);
  const runs = watchRuns(page);
  await page.goto("/#node");
  await expect(page.locator(".image-node")).toHaveCount(2);
  const bar = page.locator(".node-run-bar");
  const target = bar.getByRole("combobox", { name: "실행 대상" });
  // The bar says how big the run is expected to be before anyone presses anything, and nothing has been sent but the questions.
  await expect(page.getByTestId("node-run-estimate")).toBeVisible();
  expect(runs.starts).toEqual([]);
  expect(runs.estimates.length).toBeGreaterThan(0);
  await expect(bar.getByTestId("node-run-selected")).toHaveCount(0);
  const flow = startFlow(page);
  await flow.click(page.locator('.react-flow__node[data-id="gen_77c"] .image-node__id-text'));
  await flow.click(bar.getByTestId("node-run-selected"));
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  // The plan was for the chosen node only, and its table never shows an id (read while the dialog is open).
  await expect(dialog.getByRole("rowheader")).toHaveCount(1);
  const rows = await dialog.getByRole("rowheader").allTextContents();
  await flow.click(dialog.getByRole("button", { name: /실행 \(1단계\)/ }));
  expect(flow.count()).toBe(3);
  // Choosing a node did not change the run target (that is the person's word, not a guess from what is selected).
  await expect(target).toHaveValue("all");
  expect(runs.plans.map((plan) => plan.targets)).toEqual([["gen_77c"]]);
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) expect(row, "a name, not an id").not.toMatch(/\bnc_|\bgen[_-]?[0-9a-z]/i);
  // Only what the third action sent was sent: it is the one start, and the harness refused it.
  expect(runs.starts).toHaveLength(1);
  expect(submits).toHaveLength(1);
});

test("the run bar says why a run cannot start before it is pressed, and gives no estimate for it", async ({ page }) => {
  const many: FixtureSession = { ...SESSION, id: "flow-node-many", nodes: Array.from({ length: 9 }, (_, index) => node(`n${index}`, (index % 3) * 420, Math.floor(index / 3) * 560, `prompt ${index}`)) };
  const submits = await serveNodeScreen(page, [many]);
  const runs = watchRuns(page);
  await page.goto("/#node");
  await expect(page.locator(".image-node")).toHaveCount(9);
  const bar = page.locator(".node-run-bar");
  const run = bar.getByRole("button", { name: "실행", exact: true });
  // Nine nodes are more than a run takes: the button is shut, and the reason is on the bar and tied to the button.
  await expect(run).toBeDisabled();
  const why = bar.locator(".node-run-bar__why");
  await expect(why).toBeVisible();
  await expect(run).toHaveAttribute("aria-describedby", (await why.getAttribute("id")) ?? "");
  await expect(page.getByTestId("node-run-estimate")).toHaveCount(0);
  // "Only what changed" takes one node, so with several in the target it cannot be chosen.
  await bar.getByRole("combobox", { name: "실행 대상" }).selectOption("selected");
  await expect(bar.getByRole("combobox", { name: "이전 결과" }).locator("option[value=dirty]")).toHaveAttribute("disabled", "");
  expect(runs.plans).toEqual([]);
  expect(runs.starts).toEqual([]);
  expect(submits).toEqual([]);
});

test("the run bar shuts the chosen-nodes run before the press when nothing chosen is made by a batch, and says which kind has its own button", async ({ page }) => {
  const withVideo: FixtureSession = { ...SESSION, id: "flow-node-video", nodes: [...SESSION.nodes, { id: "vid", x: 450, y: 520, data: { nodeType: "video-generate", prompt: "" } }] };
  const submits = await serveNodeScreen(page, [withVideo]);
  const runs = watchRuns(page);
  await page.goto("/#node");
  await expect(page.locator(".react-flow__node")).toHaveCount(3);
  await page.locator('.react-flow__node[data-id="vid"]').click({ position: { x: 24, y: 24 } });
  const bar = page.locator(".node-run-bar");
  const chosen = bar.getByTestId("node-run-selected");
  await expect(chosen).toBeDisabled();
  const why = bar.locator(".node-run-bar__why");
  await expect(why).toContainText("영상 노드");
  await expect(chosen).toHaveAttribute("aria-describedby", (await why.getAttribute("id")) ?? "");
  // The run of the whole graph is still open: the image nodes are in it.
  await expect(bar.getByRole("button", { name: "실행", exact: true })).toBeEnabled();
  expect(runs.plans).toEqual([]);
  expect(runs.starts).toEqual([]);
  expect(submits).toEqual([]);
});

for (const size of [{ width: 1280, height: 800 }, { width: 960, height: 600 }]) {
  test(`the workflow's name stays clear of the run bar at ${size.width}x${size.height}, with a node chosen`, async ({ page }) => {
    await page.setViewportSize(size);
    const submits = await serveNodeScreen(page, [SESSION]);
    await page.goto("/#node");
    await expect(page.locator(".image-node")).toHaveCount(2);
    await page.locator('.react-flow__node[data-id="nc_8f2a1b"] .image-node__id-text').click();
    // The bar has its second button now (it is wider); a frame later the name has made room.
    await expect(page.locator(".node-run-bar").getByTestId("node-run-selected")).toBeVisible();
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const bar = await box(page.locator(".node-run-bar"));
    const name = page.locator(".node-session-title__name");
    // Where the name has no room it is cut away entirely (a zero-width box is not visible); where it shows, it ends before the bar begins.
    if (await name.isVisible()) {
      const at = await box(name);
      expect(at.x + at.width, "left of the run bar").toBeLessThanOrEqual(bar.x);
    }
    expect(submits).toEqual([]);
  });
}

test("F14: the canvas is wide at 1280x800, with no node chosen and with one", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const submits = await serveNodeScreen(page, [SESSION]);
  await page.goto("/#node");
  await expect(page.locator(".image-node")).toHaveCount(2);
  // No node is chosen: the right panel is shut and the canvas takes the width.
  await expect(page.locator(".right-panel")).toBeHidden();
  expect((await box(page.locator(".react-flow"))).width).toBeGreaterThanOrEqual(800);
  // A chosen node opens the panel for it, and the canvas is still wide.
  await page.locator('.react-flow__node[data-id="nc_8f2a1b"] .image-node__id-text').click();
  await expect(page.locator(".right-panel")).toBeVisible();
  expect((await box(page.locator(".react-flow"))).width).toBeGreaterThanOrEqual(800);
  // Choosing nothing again (the gap between the two nodes) gives the width back.
  await page.locator(".react-flow__pane").click({ position: { x: 650, y: 400 } });
  await expect(page.locator(".right-panel")).toBeHidden();
  expect(submits).toEqual([]);
});
