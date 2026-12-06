import { test, expect, type Page } from "@playwright/test";
import { fitAndSettle, imageNode, link, serveSplit, type FixtureEdge, type FixtureNode } from "./_splitNodeHarness";

/**
 * What floats over the node canvas and what a node draws, checked as boxes on the page (the offline preview server, every session a fixture, nothing sent to a provider):
 * the selection bar on a phone stays off the heading of the node it acts on (F1), a node list opened by a drop is moved to where it can be seen (F2), the inspector offers the
 * new-node defaults only where they apply (F3), a node that cannot be drawn is a card and not a blank page (F4), and the result grids have rows of one height (F5).
 * The checks read bounding boxes at once, after the page has settled by what it shows, never by a wait.
 */
type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const inside = (inner: Box, outer: Box) => inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5 && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;
const boxOf = async (page: Page, selector: string): Promise<Box> => {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`no box for ${selector}`);
  return box;
};
const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);

const base = { filename: "lay_base.png", url: "/generated/lay_base.png", role: "base", index: 1, zIndex: 0 };
const layer = (index: number, name: string) => ({ filename: `lay_l${index}.png`, url: `/generated/lay_l${index}.png`, role: "layer", index: index + 1, zIndex: index, name });
const layersNode = (items: unknown[], x = 400, y = 0): FixtureNode => ({ id: "lay", x, y, data: {
  nodeType: "image-layers", status: "ready", serverNodeId: "lay_base", imageUrl: "/generated/lay_base.png",
  split: { engine: "kie-layers", state: "ready", requestId: "layers_done", source: { filename: "a.png" }, items, pick: { filename: "lay_base.png" },
    options: { prompt: "", size: "auto", maxImages: 10, textRecognition: false }, estimate: { amount: 12, unit: "credits" } },
} });
const pickNode = (id: string, x: number, y = 0): FixtureNode => ({ id, x, y, data: { nodeType: "image-pick", pickIndex: null, status: "empty" } });
const listLink = (source: string, target: string): FixtureEdge => ({ id: `${source}-${target}`, source, target, data: { sourceHandle: "images-out", targetHandle: "images-in" } });

test("F1: on a phone the selection bar does not sit on the heading of the node it acts on", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serveSplit(page, [imageNode("a")], []);
  // The graph's top-left corner starts under the run bar, which is also where the bar waits: the node's heading lies right under it.
  await expect(node(page, "a")).toBeVisible();
  await node(page, "a").locator(".image-node__id-text").click();
  const toolbox = page.locator(".node-selection-toolbox");
  await expect(toolbox).toBeVisible();
  await expect(toolbox.getByRole("button", { name: "Properties", exact: true })).toBeVisible();
  const bar = await boxOf(page, ".node-selection-toolbox");
  const heading = await boxOf(page, '.react-flow__node[data-id="a"] .image-node__id');
  expect(overlaps(bar, heading), `the bar ${JSON.stringify(bar)} lies on the heading ${JSON.stringify(heading)}`).toBe(false);
  // It stays on screen and under the run bar (the buttons are whole).
  expect(inside(bar, { x: 0, y: 0, width: 390, height: 844 })).toBe(true);
  const runBar = await boxOf(page, ".node-run-bar");
  expect(bar.y).toBeGreaterThanOrEqual(runBar.y + runBar.height - 0.5);
});

test("F1: a node that is not under the corner leaves the bar where it waits", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // The second node lies far below the first and off the screen: its heading is nowhere near the corner.
  await serveSplit(page, [imageNode("a"), { ...imageNode("far"), x: 0, y: 1400 }], []);
  await expect(node(page, "a")).toBeVisible();
  await node(page, "far").focus();
  await page.keyboard.press("Enter");
  const toolbox = page.locator(".node-selection-toolbox");
  await expect(toolbox).toBeVisible();
  const bar = await boxOf(page, ".node-selection-toolbox");
  expect(bar.x, "the bar stays at the left edge (12px margin)").toBeCloseTo(12, 0);
});

test("F2: a node list dropped under the right panel opens inside the canvas, clear of the panel", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await serveSplit(page, [imageNode("a"), layersNode([base, layer(1, "tree"), layer(2, "bird")])], [link("a", "lay")]);
  await expect(node(page, "a")).toBeVisible();
  // At this width the right panel starts shut; opened, it is drawn over the canvas. (The toggle is used once the screen has drawn its nodes: before that the first layout still decides whether the panel is shut.)
  await page.locator(".panel-top__toggle").click();
  await expect(page.locator(".right-panel")).toBeVisible();
  await fitAndSettle(page);
  // The generating node's result list: the layers node lies partly under the panel at this width, its socket cannot be reached.
  const handle = await page.locator('.react-flow__node[data-id="a"] .react-flow__handle[data-handleid="images-out"]').boundingBox();
  const panel = await boxOf(page, ".right-panel");
  expect(handle).not.toBeNull();
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
  await page.mouse.down();
  // The release is in the middle of the right panel, which is drawn over the canvas at this width.
  await page.mouse.move(panel.x + panel.width / 2, panel.y + panel.height / 2, { steps: 8 });
  await page.mouse.up();
  const palette = page.locator(".node-command-palette");
  await expect(palette).toBeVisible();
  const list = await boxOf(page, ".node-command-palette");
  const flow = await boxOf(page, ".react-flow");
  expect(inside(list, flow), `the list ${JSON.stringify(list)} is outside the canvas ${JSON.stringify(flow)}`).toBe(true);
  expect(overlaps(list, panel), "the list lies under the right panel").toBe(false);
  // Chosen from the keyboard, the node it makes lands where the list was asked for: in the canvas, not under the panel.
  await palette.locator("input").fill("save");
  await page.keyboard.press("Enter");
  await expect(page.locator(".image-save-node")).toHaveCount(1);
  const made = await boxOf(page, ".react-flow__node-imageSaveNode");
  expect(made.x, "the new node starts left of the right panel").toBeLessThan(panel.x);
});

test("F2: a node list dropped on the output review bar opens clear of it", async ({ page }) => {
  await serveSplit(page, [imageNode("a"), layersNode([base, layer(1, "tree"), layer(2, "bird")])], [link("a", "lay")]);
  // With no node chosen the right panel is shut (B7a); this test is about the list staying clear of it, so it is opened.
  await page.locator(".panel-top__toggle").click();
  await expect(page.locator(".right-panel")).toBeVisible();
  await fitAndSettle(page);
  const review = page.locator(".node-output-review-panel");
  await expect(review).toBeVisible();
  const handle = await page.locator('.react-flow__node[data-id="lay"] .react-flow__handle[data-handleid="images-out"]').boundingBox();
  const bar = await boxOf(page, ".node-output-review-panel");
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
  await page.mouse.down();
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator(".node-command-palette")).toBeVisible();
  const list = await boxOf(page, ".node-command-palette");
  const flow = await boxOf(page, ".react-flow");
  expect(inside(list, flow)).toBe(true);
  expect(overlaps(list, bar), "the list lies over the review bar").toBe(false);
  expect(overlaps(list, await boxOf(page, ".right-panel")), "the list lies under the right panel").toBe(false);
});

test("F3: the new-node defaults are offered with a generating node or none, and not with a layers, segment or pick node", async ({ page }) => {
  const nodes: FixtureNode[] = [imageNode("a"), layersNode([base, layer(1, "tree")], 400, 0), pickNode("P", 800, 0),
    { id: "seg", x: 1200, y: 0, data: { nodeType: "image-segment", status: "ready", split: { engine: "cloud-segment", state: "ready", requestId: null, items: [], pick: null } } }];
  await serveSplit(page, nodes, [link("a", "lay"), listLink("lay", "P")]);
  const defaults = page.getByTestId("node-inspector-defaults");
  // A node takes the keyboard focus and Enter selects it, wherever it lies on the canvas.
  const select = async (id: string) => {
    await node(page, id).focus();
    await page.keyboard.press("Enter");
  };
  await expect(defaults).toHaveCount(1);
  await select("a");
  await expect(node(page, "a")).toHaveClass(/selected/);
  await expect(defaults).toHaveCount(1);
  for (const id of ["lay", "P", "seg"]) {
    await select(id);
    await expect(node(page, id)).toHaveClass(/selected/);
    await expect(defaults, `${id} is selected`).toHaveCount(0);
  }
  await select("a");
  await expect(defaults).toHaveCount(1);
});

test("F4: a node that cannot be drawn is a card with a retry, and the other nodes and the screen stay", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // batchImages is a list of drawn results; text in its place cannot be drawn.
  const broken: FixtureNode = { id: "bad", x: 400, y: 0, data: { prompt: "p", status: "ready", imageUrl: "/generated/a.png", serverNodeId: "bad", batchImages: "not a list" } };
  await serveSplit(page, [imageNode("a"), broken], []);
  const card = node(page, "bad").getByTestId("render-boundary");
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-scope", "node");
  await expect(card).toContainText("bad");
  await expect(card.getByTestId("render-boundary-retry")).toBeVisible();
  // The other node is drawn, the navigation and the right panel work, and the page is not blank.
  await expect(node(page, "a").locator(".image-node__id")).toBeVisible();
  // The panel opens when a node is chosen (B7a); the screen around the broken node still answers.
  await node(page, "a").locator(".image-node__id-text").click();
  await expect(page.locator(".right-panel")).toBeVisible();
  await expect(page.getByTestId("render-boundary")).toHaveCount(1);
  expect(errors, "a render error caught by a boundary is not an uncaught page error").toEqual([]);
  // Trying again draws the same data, so the card is back; the screen is still there.
  await card.getByTestId("render-boundary-retry").click();
  await expect(card).toBeVisible();
  await expect(node(page, "a").locator(".image-node__id")).toBeVisible();
});

test("F5: a result grid has rows of one height: a long name is cut to one line (the whole name stays in the title) and does not lengthen its row", async ({ page }) => {
  const longName = "a layer with a very long name that cannot fit one cell";
  const items = [base, layer(1, longName), layer(2, "bird"), layer(3, "cat"), layer(4, "dog"), layer(5, "fox")];
  await serveSplit(page, [imageNode("a"), layersNode(items)], [link("a", "lay")]);
  const cells = node(page, "lay").getByTestId("layers-node-item");
  await expect(cells).toHaveCount(6);
  const heights = await cells.evaluateAll((elements) => elements.map((element) => Math.round(element.getBoundingClientRect().height)));
  const labels = await cells.evaluateAll((elements) => elements.map((element) => {
    const label = element.querySelector(":scope > span:last-child") as HTMLElement;
    return { cut: label.scrollWidth > label.clientWidth, lines: Math.round(label.getBoundingClientRect().height / parseFloat(getComputedStyle(label).lineHeight)), title: element.getAttribute("title") };
  }));
  expect(labels[1]?.cut, "the long name does not fit its cell").toBe(true);
  expect(labels.every((label) => label.lines === 1), "every name is one line").toBe(true);
  expect(labels[1]?.title, "the whole name is still told").toBe(longName);
  expect(new Set(heights).size, `item heights ${heights.join(", ")}`).toBe(1);
});
