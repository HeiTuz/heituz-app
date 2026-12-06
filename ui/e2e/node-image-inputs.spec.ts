import { test, expect, type Locator, type Page } from "@playwright/test";

/**
 * Image input slots of a generate node (U7): `img1`..`imgN` sockets, the "입력 수" option, the confirm before a smaller count
 * cuts a connected slot, and a graph saved with the old source/refs sockets opening on slots. The generator sits on the Grok
 * account lane (5 slots at most). Every request that could start a generation is refused and counted; the count must stay 0.
 */

type Node = { id: string; x: number; y: number; data: Record<string, unknown> };
type Edge = { id: string; source: string; target: string; data: Record<string, unknown> };

const GROK = { provider: "grok", model: "grok-imagine-image-2.0" };
const generator = (id: string, x: number, y: number, extra: Record<string, unknown> = {}): Node =>
  ({ id, x, y, data: { ...GROK, prompt: `${id} 프롬프트`, status: "empty", ...extra } });
/** An image-load node is about 330 px tall with its loader: callers space them 360 px apart so no node covers another's socket. */
const element = (id: string, y: number): Node =>
  ({ id, x: 0, y, data: { nodeType: "element-reference", elementId: `el-${id}`, elementName: `요소 ${id}`, refCount: 2, missing: false } });
const link = (id: string, source: string, targetHandle: string, sourceHandle = "refs"): Edge =>
  ({ id, source, target: "gen", data: { sourceHandle, targetHandle } });

/** Fake /api/sessions (a save is kept, so a reload shows it), refuse every submit; a dry run is not a submit. */
async function serve(page: Page, nodes: Node[], edges: Edge[]) {
  const origin = String(test.info().project.use.baseURL), writes: Array<{ nodes: Node[]; edges: Edge[] }> = [], submits: string[] = [];
  const session = { id: "image-inputs", title: "이미지 입력 칸", graphVersion: 0, createdAt: 1, updatedAt: 1, nodes, edges };
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1"); localStorage.setItem("imggen2.activeSessionId", "image-inputs");
  });
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
  await page.route("**/api/sessions**", (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as { nodes: Node[]; edges: Edge[] };
      writes.push(body); session.nodes = body.nodes; session.edges = body.edges;
      return route.fulfill({ json: { ok: true, graphVersion: writes.length } });
    }
    return route.fulfill({ json: new URL(route.request().url()).pathname === "/api/sessions" ? { sessions: [{ ...session, nodeCount: session.nodes.length }] } : { session } });
  });
  await page.route("**/api/**", (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    const dryRun = (request.postDataJSON() as { dryRun?: boolean } | null)?.dryRun === true;
    if (/\/api\/(?:generate|edit)(?:$|[/?])|\/api\/runs(?:$|\?)/.test(request.url()) && !dryRun) { submits.push(request.url()); return route.abort(); }
    return route.fallback();
  });
  await page.goto("/#node");
  return { writes, submits, lastEdges: () => (writes.at(-1)?.edges ?? session.edges).map((edge) => `${edge.source}->${edge.data.targetHandle}`) };
}

const slot = (page: Page, nodeId: string, n: number): Locator => page.locator(`.react-flow__node[data-id="${nodeId}"] [data-handleid="img${n}"]`);
const inputCount = (page: Page): Locator => page.locator(".image-node").getByRole("combobox", { name: "입력 수", exact: true });

async function drag(page: Page, from: Locator, to: Locator): Promise<void> {
  const a = await from.boundingBox(), b = await to.boundingBox();
  if (!a || !b) throw new Error("a handle has no box");
  // The image node card clips the outer half of its output socket, so the drag starts on the half that is drawn.
  await page.mouse.move(a.x + a.width / 4, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}

test("raising the input count to 3 draws img1..img3, and an image node in each is saved on its own slot", async ({ page }) => {
  const observed = await serve(page, [generator("gen", 520, 0), element("e1", 0), element("e2", 360), element("e3", 720)], []);
  await expect(slot(page, "gen", 1)).toBeVisible();
  await expect(slot(page, "gen", 2)).toHaveCount(0);
  await expect(page.locator(".image-node").getByLabel("원본 이미지", { exact: true })).toHaveCount(0);
  await expect(inputCount(page)).toHaveValue("1");
  await inputCount(page).selectOption("3");
  for (const n of [1, 2, 3]) await expect(slot(page, "gen", n)).toBeVisible();
  await expect(slot(page, "gen", 4)).toHaveCount(0);
  await expect.poll(() => JSON.stringify(observed.writes.at(-1)?.nodes ?? [])).toContain('"inputCount":3');
  for (const [index, id] of ["e1", "e2", "e3"].entries()) {
    await drag(page, page.locator(`.react-flow__node[data-id="${id}"]`).getByLabel("참조", { exact: true }), slot(page, "gen", index + 1));
  }
  await expect(page.locator(".react-flow__edge")).toHaveCount(3);
  await expect.poll(observed.lastEdges).toEqual(["e1->img1", "e2->img2", "e3->img3"]);
  // Image nodes are references in every slot: img1 does not become an edit original.
  await expect(page.getByTestId("node-original-badge")).toHaveCount(0);
  // A model takes at most 5 here: the count cannot go past it.
  await expect(inputCount(page).locator("option")).toHaveCount(5);
  expect(observed.submits).toEqual([]);
});

test("lowering the count below a connected slot asks first; cancel keeps it, the dialog's yes disconnects that slot only", async ({ page }) => {
  const observed = await serve(page, [generator("gen", 520, 0, { inputCount: 3 }), element("e1", 0), element("e2", 360), element("e3", 720)],
    [link("a", "e1", "img1"), link("b", "e2", "img2"), link("c", "e3", "img3")]);
  await expect(slot(page, "gen", 3)).toBeVisible();
  await expect(page.locator(".react-flow__edge")).toHaveCount(3);
  // A slot nobody uses goes without a question.
  await inputCount(page).selectOption("3");
  await inputCount(page).selectOption("2");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("입력 칸 줄이기");
  await expect(dialog).toContainText("img3");
  await dialog.getByRole("button", { name: "취소" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(inputCount(page)).toHaveValue("3");
  await expect(page.locator(".react-flow__edge")).toHaveCount(3);
  await inputCount(page).selectOption("2");
  await dialog.getByRole("button", { name: "끊고 줄이기" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(inputCount(page)).toHaveValue("2");
  await expect(slot(page, "gen", 3)).toHaveCount(0);
  await expect(page.locator(".react-flow__edge")).toHaveCount(2);
  await expect.poll(observed.lastEdges).toEqual(["e1->img1", "e2->img2"]);
  await expect.poll(() => JSON.stringify(observed.writes.at(-1)?.nodes ?? [])).toContain('"inputCount":2');
  expect(observed.submits).toEqual([]);
});

test("a graph saved with the source and references sockets opens on img1, img2 and img3, with img1 marked as the original", async ({ page }) => {
  const observed = await serve(page, [generator("gen", 520, 0), generator("base", 0, 0), generator("ref1", 0, 220), generator("ref2", 0, 440)],
    [link("s", "base", "source-in", "image-out"), link("r1", "ref1", "refs-in", "image-out"), link("r2", "ref2", "refs-in", "image-out")]);
  for (const n of [1, 2, 3]) await expect(slot(page, "gen", n)).toBeVisible();
  await expect(slot(page, "gen", 4)).toHaveCount(0);
  await expect(page.locator(".react-flow__edge")).toHaveCount(3);
  await expect(page.locator(".react-flow__node[data-id=\"gen\"]").getByTestId("node-original-badge")).toHaveText("원본");
  await expect(page.locator(".react-flow__node[data-id=\"gen\"]").getByLabel("원본 이미지", { exact: true })).toHaveCount(0);
  // Every edge ends on its slot's socket.
  const gaps = await page.evaluate(() => {
    const target = document.querySelector('.react-flow__node[data-id="gen"]');
    return [1, 2, 3].map((n) => {
      const handle = target?.querySelector(`[data-handleid="img${n}"]`)?.getBoundingClientRect();
      const ends = [...document.querySelectorAll<SVGPathElement>(".react-flow__edge-path")].map((path) => {
        const screen = path.getScreenCTM(), end = path.getPointAtLength(path.getTotalLength());
        return screen ? { x: end.x * screen.a + screen.e, y: end.y * screen.d + screen.f } : null;
      });
      return handle ? Math.min(...ends.map((end) => (end ? Math.hypot(end.x - (handle.left + handle.width / 2), end.y - (handle.top + handle.height / 2)) : 1e9))) : 1e9;
    });
  });
  for (const gap of gaps) expect(gap).toBeLessThan(16);
  // Opening is not an edit: nothing is written until the user changes something, and nothing is generated.
  expect(observed.writes).toHaveLength(0);
  expect(observed.submits).toEqual([]);
});

test("the server reads a saved img1..img3 graph as the original and references, whatever the input count says", async ({ page }) => {
  // The offline preview server refuses /api/runs, so the plan itself is pinned in tests/image-input-slots-plan-hash.test.ts;
  // here the real server stores the graph and names the logical port of every slot edge.
  const submits: string[] = [];
  await page.route("**/api/**", (route) => {
    const request = route.request();
    if (request.method() === "POST" && /\/api\/(?:generate|edit)(?:$|[/?])/.test(request.url())) { submits.push(request.url()); return route.abort(); }
    return route.fallback();
  });
  const api = page.request;
  const created = await api.post("/api/sessions", { data: { title: "슬롯 포트" } });
  expect(created.ok()).toBe(true);
  const sessionId = (await created.json()).session.id as string;
  const edge = (id: string, source: string, targetHandle: string) => ({ id, source, target: "gen", data: { sourceHandle: "image-out", targetHandle } });
  const edges = [edge("e3", "a3", "img3"), edge("e1", "a1", "img1"), edge("e2", "a2", "img2")];
  const nodes = [generator("a1", 0, 0), generator("a2", 0, 220), generator("a3", 0, 440), generator("gen", 520, 0, { inputCount: 3 })];
  const portsAfter = async (version: number, withNodes: Node[]) => {
    const saved = await api.put(`/api/sessions/${sessionId}/graph`, { headers: { "If-Match": String(version) }, data: { nodes: withNodes, edges } });
    expect(saved.ok(), await saved.text()).toBe(true);
    const read = await (await api.get(`/api/sessions/${sessionId}`)).json() as { session: { graphVersion: number; edges: Array<{ id: string; data: { toPort?: string; toIndex?: number } }>; nodes: Array<{ id: string; data: Record<string, unknown> }> } };
    const ports = Object.fromEntries(read.session.edges.map((entry) => [entry.id, `${entry.data.toPort}:${entry.data.toIndex}`]));
    return { ports, version: read.session.graphVersion, gen: read.session.nodes.find((node) => node.id === "gen")!.data };
  };
  const first = await portsAfter(0, nodes);
  // The edge listed first is img3, and it is still the second reference: the slot decides, not the order of the array.
  expect(first.ports).toEqual({ e1: "source:0", e2: "refs:0", e3: "refs:1" });
  expect(first.gen.inputCount).toBe(3);
  const second = await portsAfter(first.version, nodes.map((node) => node.id === "gen" ? { ...node, data: { ...node.data, inputCount: 5 } } : node));
  expect(second.ports).toEqual(first.ports);
  expect(second.gen.inputCount).toBe(5);
  expect(submits).toEqual([]);
});

test("a save edge saved with the old handles opens from the real server on the bundle handles", async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1"); localStorage.setItem("imggen2.workSettingsSeen.v1", "1"); });
  // The session is seeded through the API before any page loads, and opened by an init script: a page already running
  // would pick (and save) its own active session first.
  const { session } = await (await page.request.post("/api/sessions", { data: { title: "옛 저장선" } })).json() as { session: { id: string } };
  const nodes = [
    { id: "gen", x: 0, y: 0, data: { provider: "grok", model: "grok-imagine-image-2.0", prompt: "", n: 8, status: "empty" } },
    { id: "save", x: 560, y: 0, data: { nodeType: "image-save" } },
  ];
  const edges = [{ id: "old", source: "gen", target: "save", data: { sourceHandle: "source-right", targetHandle: "target-left", toPort: "images", toIndex: 0 } }];
  const saved = await page.request.put(`/api/sessions/${session.id}/graph`, { headers: { "If-Match": "0" }, data: { nodes, edges } });
  expect(saved.ok(), `seed ${saved.status()}`).toBe(true);
  await page.addInitScript((id) => localStorage.setItem("imggen2.activeSessionId", id), session.id);
  await page.goto("/#node");
  await expect(page.locator(".react-flow__node")).toHaveCount(2);
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
});
