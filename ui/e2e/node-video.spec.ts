import { test, expect, type Page } from "@playwright/test";

type Node = { id: string; x: number; y: number; data: Record<string, unknown> };

/** Fake /api/sessions and the Grok status; record the video POST and refuse it, so nothing is ever generated. */
/** plan: answer a dry run with this plan (the user is asked); any other run POST is still refused. */
async function serve(page: Page, nodes: Node[], edges: object[], grok: "ready" | "offline" = "ready", plan?: (requestId: string) => object) {
  const origin = String(test.info().project.use.baseURL);
  const videoBodies: Record<string, unknown>[] = [], otherSubmits: string[] = [], dryRuns: Record<string, unknown>[] = [];
  const session = { id: "video-node-flow", title: "영상 노드 픽스처", graphVersion: 0, createdAt: 1, updatedAt: 1, nodes, edges };
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    localStorage.setItem("imggen2.activeSessionId", "video-node-flow");
  });
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
  await page.route("**/api/sessions**", (route) => {
    if (route.request().method() === "PUT") return route.fulfill({ json: { ok: true, graphVersion: 1 } });
    return route.fulfill({ json: new URL(route.request().url()).pathname === "/api/sessions" ? { sessions: [{ ...session, nodeCount: nodes.length }] } : { session } });
  });
  await page.route("**/api/grok/status", (route) => route.fulfill({ json: grok === "ready"
    ? { status: "ready", auth: { health: "ok" } } : { status: "offline", reason: "login_required", auth: { health: "not_logged_in" } } }));
  await page.route("**/api/video/generate", (route) => {
    videoBodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 503, json: { error: "fixture refuses video", code: "FIXTURE_REFUSED" } });
  });
  for (const path of ["**/api/runs**", "**/api/generate**"]) {
    await page.route(path, (route) => {
      const body = route.request().method() === "POST" ? route.request().postDataJSON() as Record<string, unknown> | null : null;
      // The size-of-the-run question of the run bar (a dry run with a `qp_` id) is not the video's plan.
      if (typeof body?.requestId === "string" && body.requestId.startsWith("qp_")) return route.abort();
      if (plan && body?.dryRun === true) { dryRuns.push(body); return route.fulfill({ json: plan(String(body.requestId)) }); }
      if (route.request().method() === "POST") otherSubmits.push(route.request().url());
      return route.abort();
    });
  }
  await page.goto("/#node");
  return { videoBodies, otherSubmits, dryRuns };
}

const TEXT: Node = { id: "text", x: 0, y: 0, data: { nodeType: "text-input", prompt: "등대 위로 지는 해, 천천히 다가가는 카메라" } };
const VIDEO: Node = { id: "vid", x: 420, y: 120, data: { nodeType: "video-generate", prompt: "" } };
const link = (source: string, target: string, sourceHandle: string, targetHandle: string) => ({ id: `${source}-${targetHandle}`, source, target, data: { sourceHandle, targetHandle } });
const GRAPH = {
  edges: [link("text", "vid", "prompt-out", "prompt-in"), link("a", "vid", "image-out", "img1"), link("b", "vid", "image-out", "img2")],
};


test("a video node whose images have no result yet asks one plan for all of them first, and a no sends nothing", async ({ page }) => {
  const empty = (id: string, y: number): Node => ({ id, x: 0, y, data: { provider: "grok", model: "grok-imagine-image-2.0", prompt: id, status: "empty" } });
  const lane = { provider: "grok", model: "grok-imagine-image-2.0", billing: "subscription" };
  const step = (nodeId: string, requestId: string, ordinal: number) => ({ stepId: `stp_${nodeId}`, ordinal, nodeId, nodeType: "image.generate", requestId, attemptId: `att_${nodeId}`,
    disposition: "run", dependsOn: [], inputsFinal: true, inputHash: "h", estimate: { unit: "images", amount: 1, source: "subscription-image-count" }, lane,
    reuse: { policy: "if-same-input", candidate: null, applied: false }, inputs: [] });
  const plan = (requestId: string) => ({ requestId, mode: "upstream", planHash: "plan-1", unchanged: [], spendCap: null, accounts: [{ account: "grok", ready: true }],
    summary: { run: 2, reuse: 0, unchanged: 0, estimate: { byUnit: { images: 2 }, spend: 2, unavailableSteps: 0 } },
    steps: [step("a", requestId, 0), step("b", `${requestId}.1`, 1)] });
  // The node studio's own e2e (node-grok-video.spec.ts) covers the node itself; this one covers running its missing images first.
  const references: Node = { ...VIDEO, data: { ...VIDEO.data, videoImageRole: "reference", inputCount: 2 } };
  const observed = await serve(page, [TEXT, empty("a", 300), empty("b", 600), references], GRAPH.edges, "ready", plan);
  await page.getByTestId("video-node-run").click();
  await expect(page.locator(".run-plan")).toBeVisible();
  await expect.poll(() => observed.dryRuns.length).toBe(1);
  expect(observed.dryRuns[0]).toMatchObject({ targets: ["a", "b"], mode: "upstream" });
  await page.keyboard.press("Escape");
  await expect(page.locator(".run-plan")).toHaveCount(0);
  expect(observed.otherSubmits).toEqual([]);
  expect(observed.videoBodies).toEqual([]);
});
