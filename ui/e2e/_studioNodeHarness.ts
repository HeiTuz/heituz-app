import { test, expect, type Page } from "@playwright/test";

/**
 * The node screen on the offline preview server, with its sessions served from fixtures. The node e2e specs that start a
 * real app (j4, j8, node-*) cannot run on this machine, so this spec is the local safety net for the screen's frame: the
 * three first choices, the sidebar (its tabs and the panels they open) and the right panel tabs. The sidebar and the right
 * panel are reached only through the helpers below, so a layout change edits one place instead of every test.
 *
 * The specs studio-node*.spec.ts share these helpers and each call `useStudioNodeHarness()` once. They are split by topic
 * because the offline preview server allows 600 API requests per client per minute and the run script starts one server per
 * spec file: one file with 28 tests exhausted that budget (429) and the last test failed at the health check. Keep each file
 * to 18 tests or fewer.
 */

/** A POST that would start a run, a generation or a login. */
export const NO_SUBMIT = /\/(?:generate|edit|login)(?:$|[/?])|\/api\/runs(?!\/[^/]+\/reconcile(?:$|\?))(?:$|[/?])/;

export type FixtureNode = { id: string; x: number; y: number; data: Record<string, unknown> };
export type FixtureSession = { id: string; title: string; updatedAt: number; nodes: FixtureNode[] };

export const EMPTY_SESSION: FixtureSession = { id: "node-empty", title: "Empty fixture", updatedAt: 1, nodes: [] };
export const RECENT_SESSION: FixtureSession = {
  id: "node-recent", title: "Recent fixture", updatedAt: 2,
  nodes: [{ id: "recent-source", x: 200, y: 150, data: { prompt: "Recent graph prompt", status: "empty" } }],
};

/** Register the per-test setup (offline guard, fresh preferences, offline-preview health check). Call once at the top of each spec file. */
export function useStudioNodeHarness() {
  test.beforeEach(async ({ page }) => {
    // Never connect to providers, and use fresh browser preferences for each test.
    const origin = new URL(test.info().project.use.baseURL as string).origin;
    await page.route("**/*", (route) => (new URL(route.request().url()).origin !== origin ? route.abort() : route.continue()));
    await page.addInitScript(() => {
      localStorage.setItem("imggen2.locale", "ko");
      localStorage.setItem("imggen2.onboardingDismissed", "1");
      localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    });
    expect((await (await page.request.get("/api/health")).json()).offlinePreview).toBe(true);
  });
}

/** Serve these sessions (and no templates or elements) and make the first one the active session. Returns every refused submit. */
function dryRunPlan(body: Record<string, unknown>) {
  const targets = Array.isArray(body.targets) ? body.targets.filter((id): id is string => typeof id === "string") : [];
  return {
    requestId: body.requestId, mode: body.mode, planHash: "studio-node-plan",
    summary: { run: targets.length, reuse: 0, unchanged: 0, estimate: { byUnit: { images: targets.length }, spend: 0, unavailableSteps: 0 } },
    unchanged: [], spendCap: null,
    steps: targets.map((id, ordinal) => ({ stepId: `step_${ordinal}`, ordinal, nodeId: id, nodeType: "image.generate",
      requestId: `${String(body.requestId)}.${ordinal}`, disposition: "run", dependsOn: [], inputsFinal: true, inputHash: `hash_${id}`,
      estimate: { unit: "images", amount: 1, source: "subscription-image-count" },
      lane: { provider: "grok", model: "grok-imagine-image-2.0", billing: "subscription" },
      reuse: { policy: "never", candidate: null, applied: false }, inputs: [] })),
  };
}

export async function serveNodeScreen(page: Page, sessions: FixtureSession[]): Promise<string[]> {
  const submits: string[] = [];
  const full = (item: FixtureSession) => ({ id: item.id, title: item.title, createdAt: 1, updatedAt: item.updatedAt, graphVersion: 0, nodes: item.nodes, edges: [] });
  await page.addInitScript((id) => localStorage.setItem("imggen2.activeSessionId", id), sessions[0].id);
  await page.route("**/api/sessions**", (route) => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() === "PUT") return route.fulfill({ json: { ok: true, nodes: 0, edges: 0, graphVersion: 1 } });
    if (request.method() !== "GET") return route.fallback();
    if (path === "/api/sessions") return route.fulfill({ json: { sessions: sessions.map((item) => ({ ...full(item), nodeCount: item.nodes.length })) } });
    const found = sessions.find((item) => path === `/api/sessions/${item.id}`);
    return found ? route.fulfill({ json: { session: full(found) } }) : route.fallback();
  });
  await page.route("**/api/node-templates", (route) => (route.request().method() === "GET" ? route.fulfill({ json: { templates: [] } }) : route.fallback()));
  await page.route("**/api/assets?*", (route) => route.fulfill({ json: { assets: [], nextCursor: null } }));
  await page.route("**/api/**", (route) => {
    const body = route.request().postDataJSON() as { dryRun?: boolean } | null;
    if (route.request().method() === "POST" && new URL(route.request().url()).pathname === "/api/runs" && body?.dryRun === true) {
      return route.fulfill({ json: dryRunPlan(body) });
    }
    if (route.request().method() === "POST" && NO_SUBMIT.test(route.request().url())) {
      submits.push(route.request().url());
      return route.fulfill({ status: 400, json: { error: "Unexpected submit" } });
    }
    return route.fallback();
  });
  return submits;
}

export const choices = (page: Page) => page.locator(".node-empty-state__choice");
export const sidebar = (page: Page) => page.locator(".node-studio-sidebar");
export const sidebarTab = (page: Page, name: string) => sidebar(page).getByRole("button", { name, exact: true });
export const sidebarPanel = (page: Page) => sidebar(page).locator("#node-studio-sidebar-panel");
export const elementsPanel = (page: Page) => page.locator("#node-studio-element-panel");
export const pane = (page: Page) => page.locator(".react-flow__pane");
export const nodePalette = (page: Page) => page.locator(".node-command-palette");
export const canvasMenu = (page: Page) => page.getByRole("menu", { name: "캔버스 메뉴" });
export const rightTab = (page: Page, name: string) => page.locator(".right-panel").getByRole("tab", { name, exact: true });

/** A window point inside the pane, as fractions of its box. The recent fixture's node sits in the middle, so 0.8 / 0.55 is empty canvas. */
export async function paneAt(page: Page, fx = 0.8, fy = 0.55): Promise<{ x: number; y: number }> {
  const box = await pane(page).boundingBox();
  if (!box) throw new Error("the canvas pane has no box");
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
}

/** The newest node starts at the point the pointer used (the flow places a node by its top-left corner). */
export async function expectNodeNear(page: Page, point: { x: number; y: number }) {
  const box = await page.locator(".react-flow__node").last().boundingBox();
  if (!box) throw new Error("the new node has no box");
  expect(Math.abs(box.x - point.x)).toBeLessThan(6);
  expect(Math.abs(box.y - point.y)).toBeLessThan(6);
}
