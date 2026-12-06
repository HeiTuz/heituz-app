import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { settleView } from "./_splitNodeHarness";

/**
 * Where the selection toolbox stands (P6 toolbox 2, rules R1~R12 of toolbox-final.md): it follows the node it acts on and keeps clear of everything that floats over
 * the canvas, above all the run bar, which is drawn over it and used to cover its buttons. Judged by rectangles the browser computed, not by wording:
 * every button of the toolbox is the top element at five of its points, the toolbox is 8px or more from the run bar, and it lies inside the canvas.
 * Two nodes at the top of the canvas (the fixture of the branch dialog test in ui-layer-stacking): `a` stands left of the bar's range, `b` under it.
 * Nothing waits on a clock: a step waits on a state (the view stopped moving, the toolbox and the run bar stopped moving), then measures once.
 */

const node = (id: string, x: number): { id: string; x: number; y: number; data: Record<string, unknown> } => ({ id, x, y: 120, data: { prompt: id, provider: "oauth", model: "gpt-6-luna", status: "ready", imageUrl: `/generated/${id}.png` } });
const SESSION = { id: "node-toolbox", title: "toolbox", createdAt: 1, updatedAt: 3, graphVersion: 0, nodes: [node("a", 120), node("b", 520)],
  edges: [{ id: "a-b", source: "a", target: "b", data: { sourceHandle: "image-out", targetHandle: "img1" } }] };

type Placement = "above" | "below" | "dock";
interface Clear { hidden: string[]; gap: number; inside: boolean; placement: Placement; box: { left: number; top: number; right: number; bottom: number }; selected: { left: number; right: number } }

async function openToolboxScreen(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto("/#node");
  await expect(page.locator(".image-node")).toHaveCount(2);
}

async function serveSession(page: Page, session: typeof SESSION): Promise<void> {
  await page.route("**/api/sessions**", (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ json: { ok: true, nodes: 2, edges: 1, graphVersion: 1 } });
    return route.fulfill({ json: new URL(route.request().url()).pathname === "/api/sessions" ? { sessions: [{ ...session, nodeCount: 2 }] } : { session } });
  });
}

test.beforeEach(async ({ page }) => {
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    localStorage.setItem("imggen2.activeSessionId", "node-toolbox");
  });
  await serveSession(page, SESSION);
  await page.route("**/generated/*.png", (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="gray"/></svg>' }));
});

/** R11: what stops a button of the toolbox from being pressed, how far it stands from the run bar, whether it is inside the canvas, and where it chose to stand. */
const clearOfChrome = (page: Page) => page.evaluate((): Clear => {
  const toolbox = document.querySelector<HTMLElement>(".node-selection-toolbox")!;
  const r = toolbox.getBoundingClientRect();
  const bar = document.querySelector(".node-run-bar")!.getBoundingClientRect();
  const flow = document.querySelector(".node-canvas .react-flow")!.getBoundingClientRect();
  const chosen = [...document.querySelectorAll(".react-flow__node.selected")].map((element) => element.getBoundingClientRect());
  const hidden = [...toolbox.querySelectorAll("button")].flatMap((b) => {
    const q = b.getBoundingClientRect();
    return [[q.left + 2, q.top + 2], [q.right - 2, q.top + 2], [q.left + 2, q.bottom - 2], [q.right - 2, q.bottom - 2], [(q.left + q.right) / 2, (q.top + q.bottom) / 2]]
      .filter(([x, y]) => !b.contains(document.elementFromPoint(x, y))).map(([x, y]) => `${b.textContent}@${Math.round(x)},${Math.round(y)}`);
  });
  return {
    hidden, placement: toolbox.dataset.placement as Placement,
    gap: Math.max(bar.left - r.right, r.left - bar.right, bar.top - r.bottom, r.top - bar.bottom),
    inside: r.left >= flow.left - 0.5 && r.top >= flow.top - 0.5 && r.right <= flow.right + 0.5 && r.bottom <= flow.bottom + 0.5,
    box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
    selected: { left: Math.min(...chosen.map((c) => c.left)), right: Math.max(...chosen.map((c) => c.right)) },
  };
});

/** Returns once the toolbox and the run bar have stopped moving: their boxes are unchanged for 8 frames in a row (the same wait as settleView, for the chrome). */
async function settleChrome(page: Page): Promise<void> {
  await page.waitForFunction(() => new Promise<boolean>((resolve) => {
    const boxes = () => [".node-selection-toolbox", ".node-run-bar"].map((selector) => {
      const r = document.querySelector(selector)?.getBoundingClientRect();
      return r ? `${r.left},${r.top},${r.right},${r.bottom}` : "";
    }).join("|");
    let last = boxes(), still = 0;
    const tick = () => {
      const now = boxes();
      still = now === last ? still + 1 : 0;
      last = now;
      if (still >= 8) resolve(true); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
}

/** The three guarantees of R11. The observers (the run bar's size, the canvas' bounds) may still be placing the toolbox right after a node is chosen: wait until the chrome stopped moving, then measure once. */
async function expectClear(page: Page, label: string): Promise<Clear> {
  await settleChrome(page);
  const found = await clearOfChrome(page);
  expect({ hidden: found.hidden, gapOk: found.gap >= 7.5, inside: found.inside }, label).toEqual({ hidden: [], gapOk: true, inside: true });
  return found;
}

/** The measured rectangles go to the test's attachments and, because a passing test keeps none, to the run log as one line. */
async function record(testInfo: TestInfo, name: string, found: Clear): Promise<void> {
  const body = JSON.stringify(found);
  await testInfo.attach(name, { body, contentType: "application/json" });
  console.log(`${name} ${body}`);
}

async function pick(page: Page, id: string): Promise<void> {
  await page.locator(`.react-flow__node[data-id="${id}"] .image-node__id`).click();
  await expect(page.locator(`.react-flow__node[data-id="${id}"].selected`)).toHaveCount(1);
  await expect(page.locator(".node-selection-toolbox")).toBeVisible();
}

const SIZES = [[1440, 1000], [1280, 800], [960, 600], [390, 844], [375, 667]] as const;
const sizeName = (width: number, height: number) => `${width}x${height}`;

for (const [width, height] of SIZES) {
  test(`E1 the toolbox of the top-left node is clear of the run bar at ${sizeName(width, height)}`, async ({ page }, testInfo) => {
    await openToolboxScreen(page, width, height);
    await pick(page, "a");
    const found = await expectClear(page, `${sizeName(width, height)}: the toolbox of a`);
    await record(testInfo, `E1-${sizeName(width, height)}.json`, found);
    if (width <= 680) {
      expect(found.placement, "a phone docks the toolbox under the run bar").toBe("dock");
      expect(found.box.left, "at the same left as before (12px)").toBeCloseTo(12, 0);
    } else if (width === 1440) {
      expect(found.placement, "there is room on the row above the node").toBe("above");
    }
  });
}

test("E2 the toolbox of a node under the run bar's range stays attached to the node (below it, where nothing floats)", async ({ page }, testInfo) => {
  // The node without a result has no output review bar under it, so the row below the node is free.
  await serveSession(page, { ...SESSION, nodes: [SESSION.nodes[0], { ...SESSION.nodes[1], data: { prompt: "b", status: "empty" } }] });
  await openToolboxScreen(page, 1440, 1000);
  await pick(page, "b");
  const found = await expectClear(page, "1440x1000: the toolbox of b");
  await record(testInfo, "E2-1440x1000.json", found);
  expect(["above", "below"]).toContain(found.placement);
  const shared = Math.min(found.box.right, found.selected.right) - Math.max(found.box.left, found.selected.left);
  expect(shared, "it shares at least a button's width with the node").toBeGreaterThanOrEqual(44);
});

test("E2b the output review bar open under a node is an obstacle too: the toolbox of that node stays clear of it", async ({ page }, testInfo) => {
  await openToolboxScreen(page, 1440, 1000);
  await pick(page, "b");
  await expect(page.locator(".node-output-review-panel")).toBeVisible();
  const found = await expectClear(page, "1440x1000: the toolbox of b with the review bar open");
  await record(testInfo, "E2b-1440x1000.json", found);
  const apart = await page.evaluate(() => {
    const a = document.querySelector(".node-selection-toolbox")!.getBoundingClientRect(), b = document.querySelector(".node-output-review-panel")!.getBoundingClientRect();
    return a.left >= b.right || b.left >= a.right || a.top >= b.bottom || b.top >= a.bottom;
  });
  expect(apart, "the toolbox and the output review bar do not overlap").toBe(true);
});

test("E3 a node panned up under the run bar keeps its toolbox clear: it moves below the node or docks", async ({ page }, testInfo) => {
  await openToolboxScreen(page, 1280, 800);
  await pick(page, "a");
  // Press an empty spot of the canvas and drag it up until the node's heading is under the bar (10px past the bar's top).
  const drag = await page.evaluate(() => {
    const bar = document.querySelector(".node-run-bar")!.getBoundingClientRect();
    const heading = document.querySelector(".react-flow__node.selected")!.getBoundingClientRect();
    const flow = document.querySelector(".node-canvas .react-flow")!.getBoundingClientRect();
    const empty = (x: number, y: number) => document.elementFromPoint(x, y)?.classList.contains("react-flow__pane") === true;
    const spot = [[660, 600], [660, 500], [660, 400], [flow.right - 120, 500], [flow.right - 120, 300]].find(([x, y]) => empty(x, y));
    return { spot: spot ?? null, distance: heading.top - bar.top - 10 };
  });
  expect(drag.spot, "an empty spot of the canvas to press").not.toBeNull();
  const [x, y] = drag.spot!;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - drag.distance, { steps: 8 });
  await page.mouse.up();
  await settleView(page);
  await expect(page.locator(".react-flow__node.selected"), "dragging the canvas does not clear the selection").toHaveCount(1);
  const found = await expectClear(page, "1280x800: a panned under the bar");
  await record(testInfo, "E3-1280x800.json", found);
  expect(["below", "dock"]).toContain(found.placement);
});

for (const [width, height] of [[1440, 1000], [390, 844]] as const) {
  test(`E4 the toolbox of a multi-selection does not overlap the batch bar at ${sizeName(width, height)}`, async ({ page }) => {
    await openToolboxScreen(page, width, height);
    await page.locator(".node-canvas").focus();
    await page.keyboard.press("Control+a");
    await expect(page.locator(".node-batch-bar")).toBeVisible();
    await expectClear(page, `${sizeName(width, height)}: the toolbox of both nodes`);
    const apart = await page.evaluate(() => {
      const a = document.querySelector(".node-selection-toolbox")!.getBoundingClientRect(), b = document.querySelector(".node-batch-bar")!.getBoundingClientRect();
      return a.left >= b.right || b.left >= a.right || a.top >= b.bottom || b.top >= a.bottom;
    });
    expect(apart, "the toolbox and the batch bar do not overlap").toBe(true);
  });
}

test("E5 the right panel opened over the canvas is not covering the toolbox", async ({ page }) => {
  await openToolboxScreen(page, 960, 600);
  await page.locator(".panel-top__toggle").click();
  await expect(page.locator(".right-panel")).toBeVisible();
  await pick(page, "b");
  await expectClear(page, "960x600: the toolbox of b with the right panel open");
  const apart = await page.evaluate(() => {
    const a = document.querySelector(".node-selection-toolbox")!.getBoundingClientRect(), b = document.querySelector(".right-panel")!.getBoundingClientRect();
    return a.left >= b.right || b.left >= a.right || a.top >= b.bottom || b.top >= a.bottom;
  });
  expect(apart, "the toolbox and the right panel do not overlap").toBe(true);
});

test("E6 the toolbox stays clear when the root text size is 125%", async ({ page }) => {
  await openToolboxScreen(page, 1280, 800);
  await page.addStyleTag({ content: "html { font-size: 125%; }" });
  await pick(page, "a");
  await expectClear(page, "1280x800 at 125%: the toolbox of a");
});

test("E7 the Branch button is pressed with the mouse and opens the variants dialog", async ({ page }) => {
  await openToolboxScreen(page, 1440, 1000);
  await pick(page, "a");
  await expectClear(page, "1440x1000: the toolbox of a");
  // A click that landed on the run bar (which used to be over the button) would not open it.
  await page.locator(".node-selection-toolbox").getByRole("button", { name: "분기", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "변형 만들기" })).toBeVisible();
});

test("E8 the toolbox stays clear when the canvas is zoomed in and out under the cursor", async ({ page }, testInfo) => {
  await openToolboxScreen(page, 1280, 800);
  await pick(page, "a");
  const centre = await page.evaluate(() => { const r = document.querySelector(".react-flow__node.selected")!.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  const scale = () => page.evaluate(() => Number(/scale\(([\d.]+)\)/.exec(document.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform)?.[1]));
  const before = await scale();
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.wheel(0, -1200);
  await settleView(page);
  expect(await scale(), "the wheel zoomed in").toBeGreaterThan(before);
  await record(testInfo, "E8-in-1280x800.json", await expectClear(page, "1280x800 zoomed in: the toolbox of a"));
  await page.mouse.wheel(0, 2400);
  await settleView(page);
  expect(await scale(), "and out again").toBeLessThan(before);
  await record(testInfo, "E8-out-1280x800.json", await expectClear(page, "1280x800 zoomed out: the toolbox of a"));
});

test("E9 a node dragged from under the run bar's range down the canvas takes its toolbox with it", async ({ page }, testInfo) => {
  await openToolboxScreen(page, 1280, 800);
  await pick(page, "b");
  const grip = await page.evaluate(() => { const r = document.querySelector(".react-flow__node.selected .image-node__id")!.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x, grip.y + 300, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator(".react-flow__node.selected"), "dragging a node keeps it selected").toHaveCount(1);
  const found = await expectClear(page, "1280x800: b dragged down");
  await record(testInfo, "E9-1280x800.json", found);
  const shared = Math.min(found.box.right, found.selected.right) - Math.max(found.box.left, found.selected.left);
  expect(shared, "it shares at least a button's width with the node").toBeGreaterThanOrEqual(44);
});
