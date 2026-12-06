import { test, type Page, type Route } from "@playwright/test";
import { solidPng } from "./libraryFixture";

export type FixtureNode = { id: string; x: number; y: number; data: Record<string, unknown> };
export type FixtureEdge = { id: string; source: string; target: string; data: Record<string, unknown> };

/** A gate a test opens by hand, so a request can be held without a sleep. */
export function signal() {
  let resolve = (): void => {};
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

export const SESSION_ID = "split-nodes-flow";
export const HASH = "a".repeat(64);

/**
 * The node screen with a fake session for the split nodes (Split Layers and Segment Image), read in the English locale (ui/src/i18n/en.json).
 * The same serve pattern as node-grok-video.spec.ts: every non-local request is aborted, every image run (/api/runs, /api/generate) is refused and
 * recorded, and a graph save (PUT /api/sessions/<id>/graph) is kept and served back on the next load, so a reload reads what the page saved.
 *
 * `events` is the order things reached the server in, one entry each: `saved:<requestId>` for a save that carries a layers request id and
 * `layers:<requestId>` for a POST /api/layers. A test reads the order from it instead of waiting. The fal lane is reported ready unless `falReady` is false.
 * Nothing reaches a provider: the spec installs its own answers for /api/layers, /api/segments and the rest through `install`, before the page opens.
 */
export interface SplitHarness {
  readonly events: string[];
  readonly saves: Array<{ nodes: FixtureNode[]; edges: FixtureEdge[] }>;
  readonly imageSubmits: string[];
  /** The data of a node as the last save stored it. */
  stored(id: string): Record<string, unknown> | undefined;
}

export async function serveSplit(page: Page, nodes: FixtureNode[], edges: FixtureEdge[], options: { falReady?: boolean; install?: (page: Page, harness: SplitHarness) => Promise<void> } = {}): Promise<SplitHarness> {
  const origin = String(test.info().project.use.baseURL);
  const events: string[] = [];
  const saves: SplitHarness["saves"] = [];
  const imageSubmits: string[] = [];
  let current = { nodes, edges };
  const session = () => ({ id: SESSION_ID, title: "split nodes fixture", graphVersion: 0, createdAt: 1, updatedAt: 1, nodes: current.nodes, edges: current.edges });
  const harness: SplitHarness = {
    events, saves, imageSubmits,
    stored: (id) => saves.at(-1)?.nodes.find((node) => node.id === id)?.data,
  };
  await page.addInitScript((id) => {
    localStorage.setItem("imggen2.locale", "en");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    localStorage.setItem("imggen2.activeSessionId", id);
  }, SESSION_ID);
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
  await page.route("**/generated/**", (route) => route.fulfill({ contentType: "image/png", body: solidPng(40, 50, [90, 140, 200]) }));
  await page.route(/\/api\/models(\?.*)?$/, async (route) => {
    const real = await route.fetch();
    const body = await real.json() as { lanes?: Record<string, unknown> };
    const fal = { status: options.falReady === false ? "key-missing" : "ready", models: { image: [], video: [] } };
    return route.fulfill({ response: real, json: { ...body, ok: true, lanes: { ...(body.lanes ?? {}), fal } } });
  });
  await page.route("**/api/sessions**", (route) => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() === "PUT") {
      const body = request.postDataJSON() as { nodes: FixtureNode[]; edges: FixtureEdge[] };
      saves.push(body);
      current = { nodes: body.nodes, edges: body.edges };
      for (const node of body.nodes) {
        const requestId = (node.data.split as { requestId?: unknown } | undefined)?.requestId;
        if (typeof requestId === "string") events.push(`saved:${requestId}`);
      }
      return route.fulfill({ json: { ok: true, graphVersion: 1 } });
    }
    return route.fulfill({ json: path === "/api/sessions" ? { sessions: [{ ...session(), nodeCount: current.nodes.length }] } : { session: session() } });
  });
  const refuse = (route: Route) => {
    // The size-of-the-run question (a dry run with a `qp_` id) is not a submission.
    if (route.request().method() === "POST" && !(route.request().postData() ?? "").includes('"requestId":"qp_')) imageSubmits.push(route.request().url());
    return route.abort();
  };
  await page.route("**/api/runs**", refuse);
  await page.route("**/api/generate**", refuse);
  await options.install?.(page, harness);
  await page.goto("/#node");
  return harness;
}

export const imageNode = (id: string, x = 0): FixtureNode => ({ id, x, y: 0, data: { prompt: id, imageUrl: `/generated/${id}.png`, serverNodeId: id, status: "ready" } });
/** An edge into a split node's one socket, or from a split node's image output into a later node. */
export const link = (source: string, target: string, targetHandle = "source-in"): FixtureEdge => ({ id: `${source}-${target}`, source, target, data: { sourceHandle: "image-out", targetHandle } });

/**
 * Fits the canvas to its nodes and returns once the view has stopped moving: the fit is an animation, and a handle measured before it ends is where the handle was, so a drag
 * that starts there presses a neighbouring socket. "Stopped" is the canvas' own transform unchanged for 8 frames in a row (frames, not a time), so it waits as long as the
 * machine needs and returns at once when the view was already fitted.
 */
export async function fitAndSettle(page: Page): Promise<void> {
  await page.locator(".react-flow__controls-fitview").click();
  await settleView(page);
}

/** Returns once the canvas' view has stopped moving (a fit, a pan or a zoom is an animation): the transform is unchanged for 8 frames in a row. Needs no fit button, so a pan can be waited out too. */
export async function settleView(page: Page): Promise<void> {
  await page.waitForFunction(() => new Promise<boolean>((resolve) => {
    const view = () => document.querySelector(".react-flow__viewport")?.getAttribute("style") ?? "";
    let last = view(), still = 0;
    const tick = () => {
      const now = view();
      still = now === last ? still + 1 : 0;
      last = now;
      if (still >= 8) resolve(true); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
}
