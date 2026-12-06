import { test, expect, type Page, type Route } from "@playwright/test";

type Node = { id: string; x: number; y: number; data: Record<string, unknown> };
type Edge = { id: string; source: string; target: string; data: Record<string, unknown> };

/**
 * The Grok Video node on the canvas, read in the English locale its words come from (ui/src/i18n/en.json). Same serve pattern as
 * node-text-save.spec.ts: a fake session, every /api/runs and image /api/generate POST refused and recorded, and
 * /api/video/generate answered with a refusal, so the request the node really sends can be read without a stream or a generation.
 * The product build offers this subscription node to free app users; no app credit payment is required.
 */
async function serve(page: Page, nodes: Node[], edges: Edge[] = []) {
  const origin = String(test.info().project.use.baseURL);
  const writes: Array<{ nodes: Array<{ id: string; data: Record<string, unknown> }> }> = [];
  const imageSubmits: string[] = [];
  const videoBodies: Array<Record<string, unknown>> = [];
  const session = { id: "grok-video-flow", title: "video node fixture", graphVersion: 0, createdAt: 1, updatedAt: 1, nodes, edges };
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "en");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    localStorage.setItem("imggen2.activeSessionId", "grok-video-flow");
  });
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
  await page.route("**/api/sessions**", (route) => {
    if (route.request().method() === "PUT") { writes.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true, graphVersion: 1 } }); }
    return route.fulfill({ json: new URL(route.request().url()).pathname === "/api/sessions" ? { sessions: [{ ...session, nodeCount: nodes.length }] } : { session } });
  });
  const refuse = (route: Route) => {
    if (route.request().method() === "POST") imageSubmits.push(route.request().url());
    return route.abort();
  };
  await page.route("**/api/runs**", refuse);
  await page.route("**/api/generate**", refuse);
  await page.route("**/api/video/generate", (route) => {
    videoBodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 400, json: { error: "fixture refuses the video", code: "FIXTURE_REFUSED", status: 400 } });
  });
  await page.goto("/#node");
  return { writes, imageSubmits, videoBodies };
}

const video = (data: Record<string, unknown> = {}): Node => ({ id: "vid", x: 760, y: 0, data: { nodeType: "video-generate", prompt: "a dog runs", ...data } });
const image = (id: string, y = 0): Node => ({ id, x: 380, y, data: { prompt: id, imageUrl: `/generated/${id}.png`, serverNodeId: id, status: "ready" } });
const imgEdge = (source: string, slot: number): Edge => ({ id: `${source}-vid`, source, target: "vid", data: { sourceHandle: "image-out", targetHandle: `img${slot}` } });
const promptEdge = (source: string): Edge => ({ id: `${source}-vid-prompt`, source, target: "vid", data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } });
const card = (page: Page) => page.getByTestId("video-node");
const run = (page: Page) => page.getByTestId("video-node-run");

test("a saved video node shows its fixed model, its settings and its finished clip with a download", async ({ page }) => {
  const observed = await serve(page, [video({ videoDuration: 9, videoResolution: "1080p", videoAspectRatio: "16:9", status: "ready", imageUrl: "/generated/clip.mp4", serverNodeId: "clip",
    video: { duration: 9, resolution: "1080p", aspectRatio: "16:9" } })]);
  await expect(card(page)).toBeVisible();
  await expect(page.getByTestId("video-node-model")).toHaveText("grok-imagine-video-1.5");
  await expect(page.getByTestId("video-node-duration")).toHaveValue("9");
  await expect(page.getByTestId("video-node-resolution")).toHaveValue("1080p");
  await expect(page.getByTestId("video-node-aspect")).toHaveValue("16:9");
  await expect(page.getByTestId("video-node-preview")).toHaveAttribute("src", "/generated/clip.mp4");
  await expect(page.getByTestId("video-node-facts")).toHaveText("9s · 1080p · 16:9");
  await expect(page.getByTestId("video-node-download")).toHaveAttribute("href", "/generated/clip.mp4");
  await expect(page.getByTestId("video-node-download")).toHaveAttribute("download", "");
  await expect(page.getByText("Video runs on this node's own button. Run all skips video nodes.")).toBeVisible();
  expect(observed.videoBodies).toEqual([]);
  expect(observed.imageSubmits).toEqual([]);
});

test("the button sends one classic video request with the node's model, options and the first-frame filename", async ({ page }) => {
  const observed = await serve(page, [image("a"), video({ videoDuration: 7, videoResolution: "1080p", videoAspectRatio: "9:16" })], [imgEdge("a", 1)]);
  await run(page).click();
  await expect.poll(() => observed.videoBodies.length).toBe(1);
  expect(observed.videoBodies[0]).toMatchObject({
    provider: "grok", model: "grok-imagine-video-1.5", mode: "image-to-video", sourceFilename: "a.png", prompt: "a dog runs",
    duration: 7, resolution: "1080p", aspectRatio: "9:16", clientNodeId: "vid",
  });
  expect(observed.videoBodies[0]).not.toHaveProperty("referenceFilenames");
  await expect(page.getByTestId("video-node-error")).toHaveText("fixture refuses the video");
  expect(observed.imageSubmits).toEqual([]);
});

test("references go by filename in socket order", async ({ page }) => {
  const observed = await serve(page, [image("a"), image("b", 300), video({ videoImageRole: "reference", videoResolution: "720p", inputCount: 2 })],
    [imgEdge("b", 2), imgEdge("a", 1)]);
  await run(page).click();
  await expect.poll(() => observed.videoBodies.length).toBe(1);
  expect(observed.videoBodies[0]).toMatchObject({ mode: "reference-to-video", referenceFilenames: ["a.png", "b.png"], resolution: "720p" });
});

test("a limit the route would refuse stops the button before any request", async ({ page }) => {
  const observed = await serve(page, [image("a"), image("b", 300), video({ videoImageRole: "reference", videoResolution: "1080p", inputCount: 2 })], [imgEdge("a", 1), imgEdge("b", 2)]);
  await expect(page.getByTestId("video-node-problem")).toContainText("Reference images are limited to 720p");
  await run(page).click();
  await expect(page.getByTestId("video-node-error")).toContainText("Reference images are limited to 720p");
  expect(observed.videoBodies).toEqual([]);
});

test("an empty prompt and an unrun MPW node are stated, never sent", async ({ page }) => {
  const mpw: Node = { id: "mpw", x: 0, y: 0, data: { nodeType: "mpw", mpwEnabled: true, prompt: "raw" } };
  const observed = await serve(page, [mpw, video()], [promptEdge("mpw")]);
  await expect(page.getByTestId("video-node-problem")).toContainText("The connected prompt polishing node has no finished text yet");
  await run(page).click();
  await expect(page.getByTestId("video-node-error")).toContainText("Run the image node it feeds first");
  expect(observed.videoBodies).toEqual([]);
});

test("a finished MPW sentence is the prompt that is sent", async ({ page }) => {
  const mpw: Node = { id: "mpw", x: 0, y: 0, data: { nodeType: "mpw", mpwEnabled: true, prompt: "raw", workflowPhase: "ready", workflowOutput: "a polished sentence" } };
  const observed = await serve(page, [mpw, video({ prompt: "" })], [promptEdge("mpw")]);
  await expect(page.getByTestId("video-node-prompt")).toHaveValue("a polished sentence");
  await run(page).click();
  await expect.poll(() => observed.videoBodies.length).toBe(1);
  expect(observed.videoBodies[0]).toMatchObject({ mode: "text-to-video", prompt: "a polished sentence" });
});

test("Run all skips video nodes and says so, and makes no image request", async ({ page }) => {
  const observed = await serve(page, [video()]);
  await expect(card(page)).toBeVisible();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator(".toast__message").filter({ hasText: "Only video nodes are selected. Run each one on its own button." })).toBeVisible();
  expect(observed.imageSubmits).toEqual([]);
  expect(observed.videoBodies).toEqual([]);
});

test("a changed setting is saved with the graph", async ({ page }) => {
  const observed = await serve(page, [video()]);
  await page.getByTestId("video-node-duration").fill("11");
  await page.getByTestId("video-node-resolution").selectOption("480p");
  await expect.poll(() => observed.writes.at(-1)?.nodes.find((n) => n.id === "vid")?.data.videoDuration).toBe(11);
  expect(observed.writes.at(-1)!.nodes.find((n) => n.id === "vid")!.data.videoResolution).toBe("480p");
});

