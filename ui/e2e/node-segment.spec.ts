import { test, expect, type Page } from "@playwright/test";
import { HASH, imageNode, link, serveSplit, signal, type FixtureNode, type SplitHarness } from "./_splitNodeHarness";

/**
 * The Segment Image node on the canvas (the cloud segmenter). The cloud is a fixture: the segments routes and the free local
 * copy of a picked cut-out (POST /api/segments/promote) are answered by routes, so what the node asks, and what it never asks again, is read without a login or
 * a segmentation. A segmentation counts against an hourly allowance, so `posts` (POST /api/segments) is the number to watch: it is only ever one per click.
 */
interface Calls { reads: string[]; posts: Array<Record<string, unknown>>; promotes: Array<Record<string, unknown>> }
type View = { state: "none" | "running" | "ready" | "failed" | "signedOut"; items: unknown[] };

const cut = (index: number, name: string) => ({ index, name, width: 64, height: 80, file: `segments/${HASH}/${index}.png`, url: `/generated/segments/${HASH}/${index}.png` });
const cuts = [cut(1, "cat"), cut(2, "tree"), cut(3, "bird")];
const stored = (index: number, name: string) => ({ filename: `segments/${HASH}/${index}.png`, url: `/generated/segments/${HASH}/${index}.png`, role: "segment", index, name });
const flat = (index: number) => `seg_${HASH}_${index}.png`;

const segmentNode = (data: Record<string, unknown> = {}): FixtureNode => ({ id: "seg", x: 400, y: 0, data: { nodeType: "image-segment", status: "empty", ...data } });
const finished = (pick: number | null = null): Record<string, unknown> => ({
  status: "ready", ...(pick ? { serverNodeId: flat(pick).replace(/\.png$/, ""), imageUrl: `/generated/${flat(pick)}` } : {}),
  split: { engine: "cloud-segment", state: "ready", requestId: null, source: { filename: "a.png" }, sourceHash: HASH, items: [stored(1, "cat"), stored(2, "tree"), stored(3, "bird")], pick: pick ? { filename: flat(pick) } : null },
});
const reader = (): FixtureNode => ({ id: "gen", x: 800, y: 0, data: { prompt: "paint it", status: "empty" } });
const card = (page: Page) => page.getByTestId("segment-node");
const item = (page: Page, index: number) => page.locator(`[data-testid="segment-node-item"][data-filename="segments/${HASH}/${index}.png"]`);

/** What the cloud says about a picture: `view` is read by a GET and answered to the one POST. `promote` answers the free local copy. */
function segmentRoutes(calls: Calls, options: { view?: () => View; started?: () => { status: number; json: unknown }; promote?: (body: Record<string, unknown>) => { status: number; json: unknown } } = {}) {
  const view = options.view ?? (() => ({ state: "none", items: [] }));
  return async (page: Page, _harness: SplitHarness) => {
    await page.route(/\/api\/segments(\?.*)?$/, (route) => {
      if (route.request().method() === "POST") {
        calls.posts.push(route.request().postDataJSON() as Record<string, unknown>);
        return route.fulfill(options.started?.() ?? { status: 200, json: { state: "ready", items: cuts } });
      }
      calls.reads.push(route.request().url());
      return route.fulfill({ json: view() });
    });
    await page.route(/\/api\/segments\/promote$/, (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      calls.promotes.push(body);
      const index = Number(/\/(\d+)\.png$/.exec(String(body.file))?.[1]);
      return route.fulfill(options.promote?.(body) ?? { status: 200, json: { filename: flat(index), url: `/generated/${flat(index)}`, stem: flat(index).replace(/\.png$/, ""), index, name: "", created: true } });
    });
  };
}
const newCalls = (): Calls => ({ reads: [], posts: [], promotes: [] });

test("a saved segment node shows its cut-outs, hands on nothing until one is picked, and sends nothing when it opens", async ({ page }) => {
  const calls = newCalls();
  const observed = await serveSplit(page, [imageNode("a"), segmentNode(finished()), reader()], [link("a", "seg"), link("seg", "gen")], { install: segmentRoutes(calls) });
  await expect(card(page)).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("segment-node-item")).toHaveCount(3);
  await expect(page.getByTestId("segment-node-item").first()).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("segment-node-alpha")).toHaveCount(0);
  // A finished result of this picture needs no run: the cloud keeps it.
  await expect(page.getByTestId("segment-node-run")).toHaveCount(0);
  expect(calls.reads).toEqual([]);
  expect(calls.posts).toEqual([]);
  expect(calls.promotes).toEqual([]);
  expect(observed.imageSubmits).toEqual([]);
});

test("a run reads what the cloud has and starts one segmentation only when it has none", async ({ page }) => {
  const calls = newCalls();
  const observed = await serveSplit(page, [imageNode("a"), segmentNode()], [link("a", "seg")], { install: segmentRoutes(calls) });
  await expect(card(page)).toHaveAttribute("data-state", "idle");
  expect(calls.reads).toEqual([]);
  await page.getByTestId("segment-node-run").click();
  await expect(card(page)).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("segment-node-item")).toHaveCount(3);
  expect(calls.reads.length).toBeGreaterThanOrEqual(1);
  expect(calls.reads[0]).toContain("filename=a.png");
  expect(calls.posts).toEqual([{ filename: "a.png" }]);
  // Nothing is handed on until the user picks a cut-out, and nothing is copied before that.
  await expect.poll(() => observed.stored("seg")?.split).toMatchObject({ state: "ready", pick: null, source: { filename: "a.png" } });
  expect(observed.stored("seg")).toMatchObject({ serverNodeId: null, imageUrl: null });
  expect(calls.promotes).toEqual([]);
  expect(observed.imageSubmits).toEqual([]);
});

test("a picture the cloud has already segmented is only read back, never segmented again", async ({ page }) => {
  const calls = newCalls();
  await serveSplit(page, [imageNode("a"), segmentNode()], [link("a", "seg")], { install: segmentRoutes(calls, { view: () => ({ state: "ready", items: cuts }) }) });
  await page.getByTestId("segment-node-run").click();
  await expect(card(page)).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("segment-node-item")).toHaveCount(3);
  expect(calls.posts).toEqual([]);
});

test("picking a cut-out copies it into the library once and hands that flat file to the next node", async ({ page }) => {
  const calls = newCalls();
  const observed = await serveSplit(page, [imageNode("a"), segmentNode(finished()), reader()], [link("a", "seg"), link("seg", "gen")], { install: segmentRoutes(calls) });
  await item(page, 2).click();
  await expect(item(page, 2)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("segment-node-alpha")).toBeVisible();
  expect(calls.promotes).toEqual([{ source: "a.png", file: `segments/${HASH}/2.png`, sessionId: "split-nodes-flow" }]);
  await expect.poll(() => observed.stored("seg")?.serverNodeId).toBe(flat(2).replace(/\.png$/, ""));
  expect(observed.stored("seg")).toMatchObject({ imageUrl: `/generated/${flat(2)}`, split: { pick: { filename: flat(2) } } });
  await expect.poll(() => observed.stored("gen")?.parentServerNodeId).toBe(flat(2).replace(/\.png$/, ""));
  // The pick is already the node's output: choosing it again copies nothing.
  await item(page, 2).click();
  expect(calls.promotes.length).toBe(1);
  expect(calls.posts).toEqual([]);
  expect(observed.imageSubmits).toEqual([]);
});

test("while a cut-out is copied, the one that was clicked is marked and the others only wait", async ({ page }) => {
  const calls = newCalls();
  const gate = signal();
  const observed = await serveSplit(page, [imageNode("a"), segmentNode(finished()), reader()], [link("a", "seg"), link("seg", "gen")], {
    install: async (p, harness) => {
      await segmentRoutes(calls)(p, harness);
      // Held until the test opens the gate: the copy is under way for as long as the test looks at it, with no sleep.
      await p.route(/\/api\/segments\/promote$/, async (route) => {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        calls.promotes.push(body);
        await gate.promise;
        return route.fulfill({ status: 200, json: { filename: flat(2), url: `/generated/${flat(2)}`, stem: flat(2).replace(/\.png$/, ""), index: 2, name: "", created: true } });
      });
    } });
  await item(page, 2).click();
  await expect(page.getByTestId("segment-node-promoting")).toBeVisible();
  await expect(item(page, 2)).toHaveAttribute("aria-busy", "true");
  await expect(item(page, 2).getByTestId("segment-node-item-busy")).toBeVisible();
  // The others are off while it is copied, and none of them is marked.
  for (const other of [1, 3]) {
    await expect(item(page, other)).toBeDisabled();
    await expect(item(page, other)).not.toHaveAttribute("aria-busy", "true");
  }
  await expect(page.getByTestId("segment-node-item-busy")).toHaveCount(1);
  gate.resolve();
  await expect(item(page, 2)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("segment-node-item-busy")).toHaveCount(0);
  await expect(item(page, 2)).not.toHaveAttribute("aria-busy", "true");
  await expect.poll(() => observed.stored("seg")?.serverNodeId).toBe(flat(2).replace(/\.png$/, ""));
});

test("a copy that fails leaves the pick as it was and shows an error toast", async ({ page }) => {
  const calls = newCalls();
  const observed = await serveSplit(page, [imageNode("a"), segmentNode(finished(1))], [link("a", "seg")], {
    install: segmentRoutes(calls, { promote: () => ({ status: 500, json: { error: "disk full", code: "SEGMENT_PROMOTE_FAILED" } }) }) });
  await item(page, 3).click();
  await expect.poll(() => calls.promotes.length).toBe(1);
  await expect(page.getByTestId("segment-node-promoting")).toHaveCount(0);
  await expect(item(page, 3)).toHaveAttribute("aria-pressed", "false");
  await expect(item(page, 1)).toHaveAttribute("aria-pressed", "true");
  // The failure is told to the user as an error toast (its wording is not pinned here).
  await expect(page.locator(".toast.error")).toBeVisible();
  // Nothing was saved with the failed pick: either no save happened, or the last one still holds the earlier pick.
  if (observed.saves.length > 0) expect(observed.stored("seg")?.split).toMatchObject({ pick: { filename: flat(1) } });
  expect(calls.posts).toEqual([]);
});

test("a page that finds a segmentation open in the saved graph reads the cloud once and never starts it again", async ({ page }) => {
  const calls = newCalls();
  await serveSplit(page, [imageNode("a"), segmentNode({ status: "pending", split: { engine: "cloud-segment", state: "running", requestId: null, source: { filename: "a.png" }, items: [], pick: null } })], [link("a", "seg")],
    { install: segmentRoutes(calls) });
  // The cloud knows nothing of it (the app restarted): the node says it was interrupted, and the run is the user's to start again.
  await expect(card(page)).toHaveAttribute("data-state", "failed");
  await expect(page.getByTestId("segment-node-error")).toBeVisible();
  expect(calls.reads.length).toBeGreaterThanOrEqual(1);
  expect(calls.posts).toEqual([]);
});

test("a signed-out cloud asks for a sign-in and sends nothing", async ({ page }) => {
  const calls = newCalls();
  await serveSplit(page, [imageNode("a"), segmentNode()], [link("a", "seg")], {
    install: segmentRoutes(calls, { started: () => ({ status: 401, json: { error: "sign in", code: "CLOUD_SESSION_REQUIRED" } }) }) });
  await page.getByTestId("segment-node-run").click();
  await expect(card(page)).toHaveAttribute("data-state", "signedOut");
  await expect(page.getByTestId("segment-node-signed-out")).toBeVisible();
  // The note that the picture goes to the cloud only on the button stays in view beside the sign-in.
  await expect(page.getByTestId("segment-node-hint")).toBeVisible();
  await expect(page.getByTestId("segment-node-run")).toHaveCount(0);
  expect(calls.posts.length).toBe(1);
});

test("a segmentation the cloud refuses ends as an error, and the run offered again is the user's", async ({ page }) => {
  const calls = newCalls();
  await serveSplit(page, [imageNode("a"), segmentNode()], [link("a", "seg")], {
    install: segmentRoutes(calls, { started: () => ({ status: 429, json: { error: "slow down", code: "CLOUD_SEGMENT_RATE_LIMITED" } }) }) });
  await page.getByTestId("segment-node-run").click();
  await expect(card(page)).toHaveAttribute("data-state", "failed");
  await expect(page.getByTestId("segment-node-error")).toBeVisible();
  expect(calls.posts.length).toBe(1);
  await expect(page.getByTestId("segment-node-run")).toBeVisible();
});

test("a node with no image wired in says so and cannot run", async ({ page }) => {
  const calls = newCalls();
  await serveSplit(page, [segmentNode()], [], { install: segmentRoutes(calls) });
  await expect(page.getByTestId("segment-node-problem")).toBeVisible();
  await expect(page.getByTestId("segment-node-run")).toBeDisabled();
  expect(calls.reads).toEqual([]);
  expect(calls.posts).toEqual([]);
});

for (const [name, width, height] of [["desktop1440", 1440, 900], ["phone375", 375, 812]] as const) {
  test(`a finished segment node reads at ${name} and its screenshot is kept`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    const calls = newCalls();
    await serveSplit(page, [{ ...segmentNode(finished(2)), x: 40, y: 40 }], [], { install: segmentRoutes(calls) });
    await expect(card(page)).toHaveAttribute("data-state", "ready");
    await page.locator(".react-flow__controls-fitview").click();
    await expect(card(page)).toBeInViewport({ ratio: 0.95 });
    await expect(page.getByTestId("segment-node-items")).toBeVisible();
    await expect(item(page, 2)).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: testInfo.outputPath(`segment-${name}-page.png`) });
    await card(page).screenshot({ path: testInfo.outputPath(`segment-${name}-node.png`) });
    expect(calls.posts).toEqual([]);
    expect(calls.promotes).toEqual([]);
  });
}
