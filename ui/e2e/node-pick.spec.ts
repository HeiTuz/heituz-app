import { test, expect, type Locator, type Page } from "@playwright/test";
import { HASH, fitAndSettle, imageNode, link, serveSplit, type FixtureEdge, type FixtureNode, type SplitHarness } from "./_splitNodeHarness";

/**
 * The Pick Result node on the canvas (image.pick). It reads the result list of one Split Layers or Segment Image node and
 * hands exactly one result to the nodes after it. It makes nothing and costs nothing, so the numbers to watch are the requests that must never come: no layers
 * request (POST /api/layers), no segmentation (POST /api/segments) and no image run (the harness refuses and records those). The only request a pick may make is the
 * free local copy of a cut-out (POST /api/segments/promote), once per cut-out. The server is a fixture: no key, no login and no provider is reached.
 */
interface Calls {
  layers: string[]; segmentations: Array<Record<string, unknown>>; promotes: Array<Record<string, unknown>>;
  /** The plan the canvas asks for before a run (dry run, nothing is made) and the runs themselves; both are refused here and recorded. */
  plans: Array<{ targets?: string[] }>; runs: Array<Record<string, unknown>>;
}
const newCalls = (): Calls => ({ layers: [], segmentations: [], promotes: [], plans: [], runs: [] });

const base = { filename: "lay_base.png", url: "/generated/lay_base.png", role: "base", index: 1, zIndex: 0 };
const layerOne = { filename: "lay_l1.png", url: "/generated/lay_l1.png", role: "layer", index: 2, zIndex: 1, name: "tree" };
const layerTwo = { filename: "lay_l2.png", url: "/generated/lay_l2.png", role: "layer", index: 3, zIndex: 2, name: "bird" };
const layersNode = (requestId = "layers_done", x = 400): FixtureNode => ({ id: "lay", x, y: 0, data: {
  nodeType: "image-layers", status: "ready", serverNodeId: "lay_base", imageUrl: "/generated/lay_base.png",
  split: { engine: "kie-layers", state: "ready", requestId, source: { filename: "a.png" }, items: [base, layerOne, layerTwo], pick: { filename: "lay_base.png" },
    options: { prompt: "", size: "auto", maxImages: 10, textRecognition: false }, estimate: { amount: 12, unit: "credits" } },
} });
const cut = (index: number, name: string) => ({ filename: `segments/${HASH}/${index}.png`, url: `/generated/segments/${HASH}/${index}.png`, role: "segment", index, name });
const segmentNode = (x = 400, y = 0): FixtureNode => ({ id: "seg", x, y, data: { nodeType: "image-segment", status: "ready",
  split: { engine: "cloud-segment", state: "ready", requestId: null, source: { filename: "a.png" }, sourceHash: HASH, items: [cut(1, "cat"), cut(2, "tree"), cut(3, "bird")], pick: null } } });
const flat = (index: number) => `seg_${HASH}_${index}.png`;
const stem = (file: string) => file.replace(/\.png$/, "");

const pickNode = (id: string, x: number, y = 0, data: Record<string, unknown> = {}): FixtureNode => ({ id, x, y, data: { nodeType: "image-pick", pickIndex: null, status: "empty", ...data } });
const reader = (id: string, x: number, y = 0): FixtureNode => ({ id, x, y, data: { prompt: id, status: "empty" } });
/** The result list of a split node into a pick node, and the one image of a pick node into a later node. */
const listLink = (source: string, target: string): FixtureEdge => ({ id: `${source}-${target}`, source, target, data: { sourceHandle: "images-out", targetHandle: "images-in" } });

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const item = (page: Page, id: string, index: number): Locator => node(page, id).locator(`[data-testid="pick-node-item"][data-index="${index}"]`);
/** The node list that opens where a dragged connection is dropped (the page has other options: the selects). */
const palette = (page: Page) => page.locator(".node-command-palette");
const state = (page: Page, id: string) => node(page, id).getByTestId("pick-node");

/** Routes that only count: a pick node asks none of them except the copy of a cut-out, which is answered like the real server answers it. */
function countingRoutes(calls: Calls) {
  return async (page: Page, _harness: SplitHarness) => {
    // The canvas also asks for a plan of the nodes it thinks changed when the graph is edited (a dry run, which makes nothing): it is told apart from a run here.
    await page.route(/\/api\/runs(\?.*)?$/, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const body = route.request().postDataJSON() as { dryRun?: boolean; targets?: string[] };
      (body.dryRun === true ? calls.plans : calls.runs).push(body);
      return route.abort();
    });
    await page.route(/\/api\/layers(\/.*)?(\?.*)?$/, (route) => { calls.layers.push(route.request().url()); return route.abort(); });
    await page.route(/\/api\/segments(\?.*)?$/, (route) => {
      if (route.request().method() === "POST") calls.segmentations.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: { state: "none", items: [] } });
    });
    await page.route(/\/api\/segments\/promote$/, (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      calls.promotes.push(body);
      const index = Number(/\/(\d+)\.png$/.exec(String(body.file))?.[1]);
      return route.fulfill({ status: 200, json: { filename: flat(index), url: `/generated/${flat(index)}`, stem: stem(flat(index)), index, name: "", created: true } });
    });
  };
}

test("one layers result, two pick nodes: two different layers reach two different nodes, and nothing is asked of any server", async ({ page }) => {
  const calls = newCalls();
  const observed = await serveSplit(page, [imageNode("a"), layersNode(), pickNode("P1", 800), pickNode("P2", 800, 500), reader("g1", 1200), reader("g2", 1200, 500)],
    [link("a", "lay"), listLink("lay", "P1"), listLink("lay", "P2"), link("P1", "g1"), link("P2", "g2")], { install: countingRoutes(calls) });
  await expect(state(page, "P1")).toHaveAttribute("data-state", "unpicked");
  await expect(state(page, "P2")).toHaveAttribute("data-state", "unpicked");
  await expect(node(page, "P1").getByTestId("pick-node-item")).toHaveCount(3);
  await expect(node(page, "P1").locator('[aria-pressed="true"]')).toHaveCount(0);
  await item(page, "P1", 2).click();
  await expect(item(page, "P1", 2)).toHaveAttribute("aria-pressed", "true");
  await expect(state(page, "P1")).toHaveAttribute("data-state", "ready");
  await item(page, "P2", 3).click();
  await expect(item(page, "P2", 3)).toHaveAttribute("aria-pressed", "true");
  // What the page saved: the criterion, the file it really chose with the request it was chosen under, the output, and what each later node reads.
  await expect.poll(() => observed.stored("P1")).toMatchObject({ pickIndex: 2, pickBinding: { filename: "lay_l1.png", requestId: "layers_done" }, serverNodeId: "lay_l1", imageUrl: "/generated/lay_l1.png" });
  await expect.poll(() => observed.stored("P2")).toMatchObject({ pickIndex: 3, pickBinding: { filename: "lay_l2.png", requestId: "layers_done" }, serverNodeId: "lay_l2" });
  await expect.poll(() => observed.stored("g1")?.parentServerNodeId).toBe("lay_l1");
  await expect.poll(() => observed.stored("g2")?.parentServerNodeId).toBe("lay_l2");
  // The result list itself did not move: the layers node still hands on its own pick.
  expect(observed.stored("lay")).toMatchObject({ serverNodeId: "lay_base" });
  expect(calls.layers).toEqual([]);
  expect(calls.segmentations).toEqual([]);
  expect(calls.promotes).toEqual([]);
  expect(calls.runs).toEqual([]);
  // A reload reads what was saved: both nodes still hand on their own layer, with no request.
  await page.reload();
  await expect(item(page, "P1", 2)).toHaveAttribute("aria-pressed", "true");
  await expect(item(page, "P2", 3)).toHaveAttribute("aria-pressed", "true");
  await expect(item(page, "P1", 3)).toHaveAttribute("aria-pressed", "false");
  expect(calls.layers).toEqual([]);
  expect(calls.runs).toEqual([]);
});

test("a cut-out is copied into the library once, and that flat file is what the pick hands on; choosing it again copies nothing", async ({ page }) => {
  const calls = newCalls();
  const observed = await serveSplit(page, [imageNode("a"), segmentNode(), pickNode("P", 800), reader("g", 1200)],
    [link("a", "seg"), listLink("seg", "P"), link("P", "g")], { install: countingRoutes(calls) });
  await expect(state(page, "P")).toHaveAttribute("data-state", "unpicked");
  await item(page, "P", 2).click();
  await expect(item(page, "P", 2)).toHaveAttribute("aria-pressed", "true");
  await expect(node(page, "P").getByTestId("pick-node-promoting")).toHaveCount(0);
  expect(calls.promotes).toEqual([{ source: "a.png", file: `segments/${HASH}/2.png`, sessionId: "split-nodes-flow" }]);
  await expect.poll(() => observed.stored("P")).toMatchObject({ pickIndex: 2, pickBinding: { filename: flat(2), requestId: null }, serverNodeId: stem(flat(2)), imageUrl: `/generated/${flat(2)}` });
  await expect.poll(() => observed.stored("g")?.parentServerNodeId).toBe(stem(flat(2)));
  await item(page, "P", 2).click();
  expect(calls.promotes.length).toBe(1);
  await item(page, "P", 3).click();
  await expect(item(page, "P", 3)).toHaveAttribute("aria-pressed", "true");
  expect(calls.promotes.length).toBe(2);
  expect(calls.segmentations).toEqual([]);
  expect(calls.layers).toEqual([]);
  expect(calls.runs).toEqual([]);
});

test("a choice made from an earlier result is out of date: it says so, the node after it is not run, and one click on its own number binds it again", async ({ page }) => {
  const calls = newCalls();
  const observed = await serveSplit(page, [imageNode("a"), layersNode("layers_new"), pickNode("P", 800, 0, { pickIndex: 2, pickBinding: { filename: "lay_l1.png", requestId: "layers_old" }, serverNodeId: "lay_l1", imageUrl: "/generated/lay_l1.png", status: "ready" }), reader("g", 1200)],
    [link("a", "lay"), listLink("lay", "P"), link("P", "g")], { install: countingRoutes(calls) });
  await expect(state(page, "P")).toHaveAttribute("data-state", "stale");
  await expect(node(page, "P").getByTestId("pick-node-notice")).toBeVisible();
  await expect(node(page, "P").locator('[aria-pressed="true"]')).toHaveCount(0);
  await expect(node(page, "P").getByTestId("pick-node-summary")).toHaveCount(0);
  // The node after it is left out of a run (nothing is handed to it), with a word to the user, and no plan is asked for.
  await node(page, "g").click();
  const bar = page.locator(".node-run-bar");
  await bar.getByRole("combobox", { name: "Run target" }).selectOption("selected");
  await bar.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator(".toast.error")).toBeVisible();
  expect(calls.plans.flatMap((plan) => plan.targets ?? [])).not.toContain("g");
  expect(calls.runs).toEqual([]);
  // The one click: the same number of the new result, bound under the new request. Nothing was asked of anyone.
  await node(page, "P").getByTestId("pick-node-reuse").click();
  await expect(state(page, "P")).toHaveAttribute("data-state", "ready");
  await expect(item(page, "P", 2)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => observed.stored("P")).toMatchObject({ pickIndex: 2, pickBinding: { filename: "lay_l1.png", requestId: "layers_new" }, serverNodeId: "lay_l1" });
  await expect.poll(() => observed.stored("g")?.parentServerNodeId).toBe("lay_l1");
  expect(calls.layers).toEqual([]);
  expect(calls.promotes).toEqual([]);
  // The node after it is runnable now: asking for its plan is what the run does first (the harness refuses it, so nothing is made).
  await bar.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => calls.plans.flatMap((plan) => plan.targets ?? [])).toContain("g");
  expect(calls.runs).toEqual([]);
});

test("use the earlier picks again: one click on the split node chooses again on every pick whose result changed, and nothing is asked of anyone", async ({ page }) => {
  const calls = newCalls();
  const stale = (index: number, old: string) => ({ pickIndex: index, pickBinding: { filename: old, requestId: "layers_old" }, serverNodeId: stem(old), imageUrl: `/generated/${old}`, status: "ready" });
  const observed = await serveSplit(page, [imageNode("a"), layersNode("layers_new"), pickNode("P", 800, 0, stale(2, "lay_l1.png")), pickNode("Q", 800, 300, stale(3, "lay_l2.png"))],
    [link("a", "lay"), listLink("lay", "P"), listLink("lay", "Q")], { install: countingRoutes(calls) });
  await expect(state(page, "P")).toHaveAttribute("data-state", "stale");
  await expect(state(page, "Q")).toHaveAttribute("data-state", "stale");
  const all = node(page, "lay").getByTestId("split-node-reuse-picks");
  await expect(all).toBeVisible();
  await all.click();
  await expect(state(page, "P")).toHaveAttribute("data-state", "ready");
  await expect(state(page, "Q")).toHaveAttribute("data-state", "ready");
  await expect(item(page, "P", 2)).toHaveAttribute("aria-pressed", "true");
  await expect(item(page, "Q", 3)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => observed.stored("P")).toMatchObject({ pickIndex: 2, pickBinding: { filename: "lay_l1.png", requestId: "layers_new" } });
  await expect.poll(() => observed.stored("Q")).toMatchObject({ pickIndex: 3, pickBinding: { filename: "lay_l2.png", requestId: "layers_new" } });
  // Nothing is out of date any more, so the button is gone.
  await expect(all).toHaveCount(0);
  expect(calls.layers).toEqual([]);
  expect(calls.promotes).toEqual([]);
  expect(observed.imageSubmits).toEqual([]);
});

test("the node list heads the split nodes and the pick node that reads their list under one heading", async ({ page }) => {
  const calls = newCalls();
  await serveSplit(page, [imageNode("a")], [], { install: countingRoutes(calls) });
  await page.getByRole("button", { name: "Nodes", exact: true }).click();
  const group = page.locator("#node-studio-sidebar-panel .node-command-palette__list > section").filter({ has: page.getByRole("button", { name: /^Pick Result/ }) });
  await expect(group).toHaveCount(1);
  for (const name of [/^Split Layers/, /^Segment Image/, /^Pick Result/]) await expect(group.getByRole("button", { name })).toHaveCount(1);
  await expect(group.getByRole("heading")).toHaveCount(1);
  // The generation nodes are not in it.
  await expect(group.getByRole("button", { name: /^Generate Image/ })).toHaveCount(0);
});

test("a number that was authored but never chosen on this result hands nothing on until it is chosen", async ({ page }) => {
  const calls = newCalls();
  const observed = await serveSplit(page, [imageNode("a"), layersNode(), pickNode("P", 800, 0, { pickIndex: 3 }), pickNode("Q", 800, 500, { pickIndex: 9 }), reader("g", 1200)],
    [link("a", "lay"), listLink("lay", "P"), listLink("lay", "Q"), link("P", "g")], { install: countingRoutes(calls) });
  await expect(state(page, "P")).toHaveAttribute("data-state", "unbound");
  await expect(node(page, "P").getByTestId("pick-node-notice")).toBeVisible();
  await expect(item(page, "P", 3)).toHaveClass(/is-criterion/);
  await expect(state(page, "Q")).toHaveAttribute("data-state", "indexMissing");
  await expect(node(page, "Q").getByTestId("pick-node-reuse")).toHaveCount(0);
  await node(page, "P").getByTestId("pick-node-reuse").click();
  await expect(state(page, "P")).toHaveAttribute("data-state", "ready");
  await expect.poll(() => observed.stored("P")).toMatchObject({ pickIndex: 3, pickBinding: { filename: "lay_l2.png", requestId: "layers_done" } });
  await expect.poll(() => observed.stored("g")?.parentServerNodeId).toBe("lay_l2");
  expect(calls.layers).toEqual([]);
  expect(calls.runs).toEqual([]);
});

test("undo takes a choice back and redo gives it again; a copy keeps the number and nothing it was bound to", async ({ page }) => {
  const calls = newCalls();
  const observed = await serveSplit(page, [imageNode("a"), layersNode(), pickNode("P", 800, 0, { pickIndex: 2, pickBinding: { filename: "lay_l1.png", requestId: "layers_done" }, serverNodeId: "lay_l1", imageUrl: "/generated/lay_l1.png", status: "ready" }), reader("g", 1200)],
    [link("a", "lay"), listLink("lay", "P"), link("P", "g")], { install: countingRoutes(calls) });
  await expect(item(page, "P", 2)).toHaveAttribute("aria-pressed", "true");
  await item(page, "P", 3).click();
  await expect(item(page, "P", 3)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+z");
  await expect(item(page, "P", 2)).toHaveAttribute("aria-pressed", "true");
  await expect(item(page, "P", 3)).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Control+Shift+z");
  await expect(item(page, "P", 3)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => observed.stored("g")?.parentServerNodeId).toBe("lay_l2");
  // A copy of the node: the number stays, the file it was bound to and its output do not, and it has no edge until it is wired.
  await node(page, "P").locator("header").click();
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expect(page.getByTestId("pick-node")).toHaveCount(2);
  await expect(page.locator('[data-testid="pick-node"][data-state="noSource"]')).toHaveCount(1);
  await expect.poll(() => observed.saves.at(-1)?.nodes.filter((entry) => entry.data.nodeType === "image-pick" && entry.id !== "P").map((entry) => entry.data)).toEqual([
    expect.objectContaining({ pickIndex: 3, serverNodeId: null, imageUrl: null, status: "empty" })]);
  const copy = observed.saves.at(-1)!.nodes.find((entry) => entry.data.nodeType === "image-pick" && entry.id !== "P")!;
  expect(copy.data.pickBinding ?? null).toBeNull();
  expect(calls.layers).toEqual([]);
  expect(calls.runs).toEqual([]);
});

test("a pick node is made from a split node's list: the node list offers it there, and the one image it hands on goes to a save node", async ({ page }) => {
  const calls = newCalls();
  const observed = await serveSplit(page, [imageNode("a"), layersNode()], [link("a", "lay")], { install: countingRoutes(calls) });
  // With no node chosen the right panel is shut (B7a); the point below is found left of it, so it is opened.
  await page.locator(".panel-top__toggle").click();
  await expect(page.locator(".right-panel")).toBeVisible();
  await fitAndSettle(page);
  const drag = async (nodeId: string, handle: string, to: { x: number; y: number }) => {
    const box = (await node(page, nodeId).locator(`.react-flow__handle[data-handleid="${handle}"]`).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
  };
  // An empty point of the canvas (the bare pane, not a node), from the middle down and left of the right panel: the node list opens at the pointer and must not open
  // under that panel, and the node it makes lands there, clear of the output review bar along the bottom.
  const emptyPoint = async () => (await page.evaluate(() => {
    const pane = document.querySelector(".react-flow__pane")!.getBoundingClientRect(), panel = document.querySelector(".right-panel")!.getBoundingClientRect();
    for (let y = pane.top + pane.height * 0.5; y < pane.bottom - 220; y += 40) {
      for (let x = panel.left - 420; x > pane.left + 40; x -= 40) if (document.elementFromPoint(x, y)?.classList.contains("react-flow__pane")) return { x, y };
    }
    return null;
  }))!;
  // A generation batch has no result to pick from: the same drag from the image node offers the save node and no pick node.
  await drag("a", "images-out", await emptyPoint());
  await expect(palette(page)).toBeVisible();
  await expect(palette(page).getByRole("option", { name: /^Save Image/ })).toHaveCount(1);
  await expect(palette(page).getByRole("option", { name: /^Pick Result/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  // A split node's list offers exactly the save node and the pick node.
  await drag("lay", "images-out", await emptyPoint());
  await expect(palette(page).getByRole("option")).toHaveCount(2);
  await expect(palette(page).getByRole("option", { name: /^Save Image/ })).toHaveCount(1);
  // Chosen from the keyboard, as the list is typed into: the corner it opens in has other panels' edges over it.
  await palette(page).locator("input").fill("pick");
  await expect(palette(page).getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("pick-node")).toHaveCount(1);
  await expect(page.getByTestId("pick-node")).toHaveAttribute("data-state", "unpicked");
  await expect(page.getByTestId("pick-node-item")).toHaveCount(3);
  await page.getByTestId("pick-node-item").nth(1).click();
  await expect(page.getByTestId("pick-node")).toHaveAttribute("data-state", "ready");
  // What it hands on goes to a save node, which is offered from its image output.
  await fitAndSettle(page);
  await drag((await page.locator(".react-flow__node-pickNode").getAttribute("data-id"))!, "image-out", await emptyPoint());
  await expect(palette(page).getByRole("option", { name: /^Save Image/ })).toHaveCount(1);
  await palette(page).locator("input").fill("save");
  await expect(palette(page).getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.locator(".image-save-node")).toHaveCount(1);
  await expect.poll(() => observed.saves.at(-1)?.edges.some((edge) => (edge.data as { sourceHandle?: string }).sourceHandle === "image-out"
    && (edge.data as { targetHandle?: string }).targetHandle === "images-in")).toBe(true);
  expect(calls.layers).toEqual([]);
  expect(calls.runs).toEqual([]);
});

test("the node list adds a pick node of its own, with no list wired yet", async ({ page }) => {
  const calls = newCalls();
  await serveSplit(page, [imageNode("a")], [], { install: countingRoutes(calls) });
  await page.getByRole("button", { name: "Nodes", exact: true }).click();
  await page.locator("#node-studio-sidebar-panel").getByRole("searchbox", { name: "Search nodes" }).fill("pick");
  const entry = page.locator("#node-studio-sidebar-panel .node-command-palette__list").getByRole("button", { name: /^Pick Result/ });
  await expect(entry).toHaveCount(1);
  await expect(entry).toBeEnabled();
  await entry.click();
  await expect(page.getByTestId("pick-node")).toHaveCount(1);
  await expect(page.getByTestId("pick-node")).toHaveAttribute("data-state", "noSource");
  await expect(page.getByTestId("pick-node-hint")).toBeVisible();
  await expect(page.getByTestId("pick-node-item")).toHaveCount(0);
  expect(calls.layers).toEqual([]);
});

for (const [name, width, height] of [["desktop1440", 1440, 900], ["phone375", 375, 812]] as const) {
  test(`a pick node reads at ${name} and its screenshot is kept`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    const calls = newCalls();
    await serveSplit(page, [{ ...segmentNode(40, 40) }, pickNode("P", 40, 460, { pickIndex: 2, pickBinding: { filename: flat(2), requestId: null }, serverNodeId: stem(flat(2)), imageUrl: `/generated/${flat(2)}`, status: "ready" })],
      [listLink("seg", "P")], { install: countingRoutes(calls) });
    await expect(state(page, "P")).toHaveAttribute("data-state", "ready");
    await page.locator(".react-flow__controls-fitview").click();
    const card = node(page, "P");
    // On a phone the run bar is 12px taller than it was (it names its two choices and the size of the run, B7a), and a card taller than what is left is reached by panning.
    await expect(card).toBeInViewport({ ratio: name === "phone375" ? 0.9 : 0.95 });
    await expect(item(page, "P", 2)).toHaveAttribute("aria-pressed", "true");
    // Nothing of the body is drawn past its card, and the list keeps the three columns of the split nodes' own.
    const box = (await card.boundingBox())!;
    for (const testId of ["pick-node-items", "pick-node-summary", "pick-node-alpha"]) {
      const part = (await card.getByTestId(testId).boundingBox())!;
      expect(part.x + part.width, testId).toBeLessThanOrEqual(box.x + box.width + 1);
    }
    await page.screenshot({ path: testInfo.outputPath(`pick-${name}-page.png`) });
    await card.screenshot({ path: testInfo.outputPath(`pick-${name}-node.png`) });
    expect(calls.promotes).toEqual([]);
    expect(calls.layers).toEqual([]);
  });
}
