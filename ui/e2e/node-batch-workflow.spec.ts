import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1cAAAAASUVORK5CYII=", "base64");
type Node = { id: string; x: number; y: number; data: Record<string, unknown> };
async function serve(page: Page, nodes: Node[], edges: object[] = [], run?: object) {
  const origin = String(test.info().project.use.baseURL), writes: object[] = [], submits: string[] = [];
  const session = { id: "batch-flow", title: "묶음 저장", graphVersion: 0, createdAt: 1, updatedAt: 1, nodes, edges };
  // A save is kept, so a reload shows what was written (the server stores the graph the same way).
  const keep = (body: { nodes?: Node[]; edges?: object[] }) => { if (body.nodes) session.nodes = body.nodes; if (body.edges) session.edges = body.edges; };
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1"); localStorage.setItem("imggen2.activeSessionId", "batch-flow");
  });
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.route("**/api/sessions**", route => {
    if (route.request().method() === "PUT") { writes.push(route.request().postDataJSON()); keep(route.request().postDataJSON()); return route.fulfill({ json: { ok: true, graphVersion: 1 } }); }
    return route.fulfill({ json: new URL(route.request().url()).pathname === "/api/sessions" ? { sessions: [{ ...session, nodeCount: nodes.length }] } : { session } });
  });
  await page.route("**/api/runs**", route => {
    // The "changed" marks ask the server for a dry run after a quiet moment (nothing stored, no provider called). It is not a
    // submission, and whether it fires inside a test depends only on how long the test runs, so only real submissions count.
    if (route.request().method() === "POST") {
      if ((route.request().postDataJSON() as { dryRun?: boolean } | null)?.dryRun !== true) submits.push(route.request().url());
      return route.abort();
    }
    return run ? route.fulfill({ json: { runs: [run] } }) : route.abort();
  });
  await page.route("**/generated/variant-*.png", route => route.fulfill({ contentType: "image/png", body: png }));
  await page.goto("/#node");
  return { writes, submits };
}

test("a count selection persists and a save node downloads all eight original files", async ({ page }) => {
  const batchImages = Array.from({ length: 8 }, (_, i) => ({ nodeId: `out-${i}`, url: `/generated/variant-${i}.png` }));
  const observed = await serve(page, [
    { id: "grok", x: 0, y: 0, data: { provider: "grok", model: "grok-imagine-image-2.0", prompt: "fixture", n: 8, batchTotal: 8, batchImages, imageUrl: batchImages[0].url, status: "ready" } },
    { id: "save", x: 410, y: 0, data: { nodeType: "image-save" } },
  ], [{ id: "out", source: "grok", target: "save", data: { sourceHandle: "images-out", targetHandle: "images-in" } }]);
  const count = page.locator(".node-batch-results").getByRole("combobox", { name: "장수", exact: true });
  await expect(page.locator(".node-batch-results").getByRole("combobox", { name: "개수", exact: true })).toHaveCount(0);
  await expect(count).toBeEnabled();
  await expect(page.locator(".node-batch-results")).not.toContainText("장수 확인 중");
  // Not yet saved: the header names what is still to be saved, and nothing says an image was saved before a button is pressed.
  await expect(page.locator(".image-save-node header small")).toHaveText("받을 이미지 8장");
  await expect(page.locator(".image-save-node__done")).toHaveText("");
  await count.selectOption("4");
  await expect.poll(() => JSON.stringify(observed.writes)).toContain('"n":4');
  await expect(page.locator(".node-batch-results")).toContainText("결과 8/8");
  const generator = page.locator(".image-node"), slides = page.locator(".node-image-slides"), slide = slides.locator(".node-image-slides__image img");
  await expect(generator.locator(".image-node__preview img")).toHaveCount(0);
  await expect(generator.getByRole("button", { name: "미리보기 펼치기" })).toBeVisible();
  await expect(generator.getByRole("combobox", { name: "크게 보기" })).toHaveCount(0);
  await expect(slides).toContainText("1 / 8");
  await expect(slides.getByRole("button", { name: "이전 이미지" })).toBeDisabled();
  await slides.getByRole("button", { name: "다음 이미지" }).click();
  await expect(slides).toContainText("2 / 8");
  await expect(slide).toHaveAttribute("src", "/generated/variant-1.png");
  await slides.focus();
  await page.keyboard.press("ArrowRight");
  await expect(slide).toHaveAttribute("src", "/generated/variant-2.png");
  await expect(slides.locator(".node-image-slides__thumbs button")).toHaveCount(8);
  await slides.getByRole("button", { name: "6 / 8" }).click();
  await expect(slide).toHaveAttribute("src", "/generated/variant-5.png");
  await expect(slides.getByRole("button", { name: "6 / 8" })).toHaveAttribute("aria-current", "true");
  await slides.getByRole("button", { name: "3 / 8" }).click();
  await expect(slide).toHaveAttribute("src", "/generated/variant-2.png");
  await slides.getByRole("button", { name: "이미지 크게 보기" }).click();
  await expect(page.getByRole("dialog").locator("img").first()).toHaveAttribute("src", "/generated/variant-2.png");
  const fromLightbox = page.waitForEvent("download");
  await page.getByRole("dialog").getByRole("button", { name: "이 장 저장", exact: true }).click();
  expect((await fromLightbox).suggestedFilename()).toBe("variant-2.png");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".image-save-node__done")).toHaveText("이 이미지를 받았습니다");
  await slides.getByRole("button", { name: "다음 이미지" }).click();
  await expect(page.locator(".image-save-node__done")).toHaveText("");
  await slides.getByRole("button", { name: "3 / 8" }).click();
  await expect(page.locator(".image-save-node__done")).toHaveText("이 이미지를 받았습니다");
  await generator.getByRole("button", { name: "미리보기 펼치기" }).click();
  await expect(generator.locator(".image-node__preview img")).toBeVisible();
  await generator.getByRole("button", { name: "미리보기 접기" }).click();
  await expect(generator.locator(".image-node__preview img")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("slides-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: test.info().outputPath("slides-mobile.png") });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const single = page.waitForEvent("download");
  await page.getByRole("button", { name: "이 이미지 저장" }).click();
  expect((await single).suggestedFilename()).toBe("variant-2.png");
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "모두 저장 (ZIP)" }).click();
  const file = await downloaded, path = await file.path();
  expect(path).not.toBeNull();
  await expect(page.locator(".image-save-node__done")).toHaveText("8장을 ZIP으로 받았습니다");
  const zip = await readFile(path!);
  expect(zip.readUInt16LE(zip.length - 12)).toBe(8);
  for (let i = 0; i < 8; i++) expect(zip.includes(Buffer.from(`variant-${i}.png`))).toBe(true);
  for (const n of [1, 3, 5]) await slides.getByLabel(`${n}번째 이미지 고르기`, { exact: true }).check();
  const pickedDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "고른 3장 저장 (ZIP)" }).click();
  const pickedFile = await pickedDownload, pickedPath = await pickedFile.path();
  expect(pickedPath).not.toBeNull();
  const pickedZip = await readFile(pickedPath!);
  expect(pickedZip.readUInt16LE(pickedZip.length - 12)).toBe(3);
  for (const n of [0, 2, 4]) expect(pickedZip.includes(Buffer.from(`variant-${n}.png`))).toBe(true);
  expect(pickedZip.includes(Buffer.from("variant-1.png"))).toBe(false);
  await page.getByRole("button", { name: "고르기 해제" }).click();
  await expect(page.getByRole("button", { name: "모두 저장 (ZIP)" })).toBeVisible();
  expect(observed.submits).toEqual([]);
});

test("the large view of a save node doubles its width and slide, keeps the edge attached, and survives a reload", async ({ page }) => {
  const batchImages = Array.from({ length: 3 }, (_, i) => ({ nodeId: `out-${i}`, url: `/generated/variant-${i}.png` }));
  const observed = await serve(page, [
    { id: "grok", x: 0, y: 0, data: { provider: "grok", model: "grok-imagine-image-2.0", prompt: "fixture", n: 3, batchTotal: 3, batchImages, imageUrl: batchImages[0].url, status: "ready" } },
    { id: "save", x: 410, y: 0, data: { nodeType: "image-save" } },
  ], [{ id: "out", source: "grok", target: "save", data: { sourceHandle: "images-out", targetHandle: "images-in" } }]);
  const save = page.locator(".image-save-node"), toggle = save.getByRole("button", { name: "크게", exact: true }), slide = save.locator(".node-image-slides__image img");
  // Layout pixels (the canvas zoom changes after a reload, so on-screen boxes cannot be compared across it).
  const size = async () => ({
    node: await save.evaluate(element => (element as HTMLElement).offsetWidth),
    image: await slide.evaluate(element => (element as HTMLElement).offsetHeight),
  });
  // The edge ends at the socket of the save node, whatever the node's width.
  const edgeGap = async () => page.evaluate(() => {
    const edge = document.querySelector<SVGPathElement>(".react-flow__edge-path"), handle = document.querySelector(".image-save-node .react-flow__handle");
    const screen = edge?.getScreenCTM();
    if (!edge || !handle || !screen) return Number.POSITIVE_INFINITY;
    const end = edge.getPointAtLength(edge.getTotalLength()), box = handle.getBoundingClientRect();
    return Math.hypot(end.x * screen.a + screen.e - (box.left + box.width / 2), end.y * screen.d + screen.f - (box.top + box.height / 2));
  });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  const narrow = await size();
  expect(narrow).toEqual({ node: 280, image: 200 });
  expect(await edgeGap()).toBeLessThan(16);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(save).toHaveClass(/image-save-node--wide/);
  await expect.poll(size).toEqual({ node: 560, image: 400 });
  await expect.poll(edgeGap).toBeLessThan(16);
  await expect.poll(() => JSON.stringify(observed.writes)).toContain('"wide":true');
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(size).toEqual({ node: 560, image: 400 });
  await expect.poll(edgeGap).toBeLessThan(16);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect.poll(size).toEqual(narrow);
  await expect.poll(() => JSON.stringify(observed.writes.at(-1))).not.toContain('"wide"');
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  expect(observed.submits).toEqual([]);
});

const eightImages = Array.from({ length: 8 }, (_, i) => ({ nodeId: `out-${i}`, url: `/generated/variant-${i}.png` }));
const readyGrok = (extra: Record<string, unknown> = {}) => ({ provider: "grok", model: "grok-imagine-image-2.0", prompt: "fixture", n: 8, batchTotal: 8, batchImages: eightImages, imageUrl: eightImages[0].url, status: "ready", ...extra });

test("a generator that feeds only another generator keeps its image picker and zoom", async ({ page }) => {
  const observed = await serve(page, [
    { id: "grok", x: 0, y: 0, data: readyGrok() },
    { id: "next", x: 460, y: 0, data: { provider: "grok", model: "grok-imagine-image-2.0", prompt: "next", status: "empty" } },
  ], [{ id: "link", source: "grok", target: "next", data: { sourceHandle: "images-out", targetHandle: "refs-in" } }]);
  const generator = page.locator(".image-node").first(), batch = generator.locator(".node-batch-results");
  await expect(batch).toContainText("결과 8/8");
  await expect(generator.locator(".node-preview-summary")).toHaveCount(0);
  await expect(generator.locator(".image-node__preview img").first()).toBeVisible();
  await batch.getByRole("combobox", { name: "크게 보기" }).selectOption("7");
  await batch.getByRole("button", { name: "크게 보기" }).click();
  await expect(page.getByRole("dialog").locator("img").first()).toHaveAttribute("src", "/generated/variant-7.png");
  await page.keyboard.press("Escape");
  expect(observed.submits).toEqual([]);
});

test("a representative-image edge saved before the rule still shows every image, and the generator folds", async ({ page }) => {
  const observed = await serve(page, [
    { id: "grok", x: 0, y: 0, data: readyGrok() },
    { id: "save", x: 460, y: 0, data: { nodeType: "image-save" } },
  ], [{ id: "old", source: "grok", target: "save", data: { sourceHandle: "image-out", targetHandle: "images-in" } }]);
  await expect(page.locator(".image-save-node header small")).toHaveText("받을 이미지 8장");
  await expect(page.locator(".image-node .node-preview-summary")).toBeVisible();
  await expect(page.locator(".image-node .image-node__preview")).toHaveCount(0);
  await expect(page.locator(".node-image-slides")).toContainText("1 / 8");
  expect(observed.submits).toEqual([]);
});

test("the representative image cannot be connected to a save node, the image bundle can", async ({ page }) => {
  const observed = await serve(page, [
    { id: "grok", x: 0, y: 0, data: readyGrok() },
    { id: "save", x: 520, y: 0, data: { nodeType: "image-save" } },
  ]);
  const edges = page.locator(".react-flow__edge");
  const target = page.locator(".image-save-node .node-socket__handle").first();
  const dragTo = async (source: ReturnType<typeof page.locator>) => {
    const from = await source.boundingBox(), to = await target.boundingBox();
    if (!from || !to) throw new Error("a handle has no box");
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await page.mouse.up();
  };
  await dragTo(page.locator(".image-node").getByLabel("대표 이미지", { exact: true }));
  await expect(page.locator(".image-node .node-preview-summary")).toHaveCount(0);
  await expect(edges).toHaveCount(0);
  await dragTo(page.locator(".image-node").getByLabel("결과 이미지 묶음", { exact: true }));
  await expect(edges).toHaveCount(1);
  await expect(page.locator(".image-node .node-preview-summary")).toBeVisible();
  expect(observed.submits).toEqual([]);
});

/** A ledger run of eight steps for node `grok`, the first `done` of them finished and the rest still working. */
function workingRun(done: number): object {
  const steps = Array.from({ length: 8 }, (_, i) => ({
    stepId: `stp_${i}`, ordinal: i, nodeId: "grok", nodeType: "image.generate", requestId: i === 0 ? "req-live" : `req-live.${i}`,
    disposition: "run", dependsOn: [], estimate: null, reasonCode: null, reason: null, state: i < done ? "succeeded" : "running", inputHash: "h",
    reuse: { policy: "never", candidate: null, applied: false }, reusedFromAttemptId: null, clientSnapshot: null,
    attempts: i < done ? [{ attemptId: `att_${i}`, number: 1, state: "succeeded", supersedes: null, provider: "grok", model: "grok-imagine-image-2.0", renderer: null,
      providerTaskId: null, stage: null, reasonCode: null, reason: null, requestHash: "h", reconcilable: false,
      result: { nodeId: `out_${i}`, filename: `variant-${i}.png`, sha256: "s", bytes: 3 }, resultText: null, results: [], createdAt: 1, submittedAt: 1, finishedAt: 2 }] : [],
  }));
  return { schema: "imggen2.run/1", runId: "run_live", requestId: "req-live", sessionId: "batch-flow", graphVersion: 1, mode: "upstream", source: "graph", surface: null,
    state: "running", createdAt: 1, updatedAt: 2, finishedAt: null, planHash: "plan-live", provenance: null, summary: null, unchanged: [], spendCap: null, steps };
}
const pendingGrok = { provider: "grok", model: "grok-imagine-image-2.0", prompt: "fixture", n: 8, status: "pending", pendingRequestId: "req-live", recoveryRequestId: "req-live" };
const saveEdge = [{ id: "out", source: "grok", target: "save", data: { sourceHandle: "images-out", targetHandle: "images-in" } }];

test("a save node shows how far its generator is while the batch is still being made", async ({ page }) => {
  const observed = await serve(page, [{ id: "grok", x: 0, y: 0, data: pendingGrok }, { id: "save", x: 460, y: 0, data: { nodeType: "image-save" } }], saveEdge, workingRun(3));
  await expect(page.locator(".image-save-node header small")).toHaveText("만드는 중 · 3/8");
  await expect(page.locator(".node-image-slides")).toContainText("1 / 3");
  expect(observed.submits).toEqual([]);
});

test("a save node whose generator has made nothing yet says it is being made, not that nothing is connected", async ({ page }) => {
  const observed = await serve(page, [{ id: "grok", x: 0, y: 0, data: pendingGrok }, { id: "save", x: 460, y: 0, data: { nodeType: "image-save" } }], saveEdge, workingRun(0));
  const empty = page.locator(".node-image-slides--empty");
  await expect(empty).toHaveText("만드는 중 · 0/8");
  await expect(page.locator(".image-save-node header small")).toHaveText("만드는 중 · 0/8");
  await expect(empty).not.toContainText("연결한 노드의 결과가");
  expect(observed.submits).toEqual([]);
});

test("an opened preview stays small and the save node stays on top of it", async ({ page }) => {
  const observed = await serve(page, [
    { id: "grok", x: 0, y: 0, data: readyGrok() },
    { id: "save", x: 180, y: 40, data: { nodeType: "image-save" } },
  ], [{ id: "out", source: "grok", target: "save", data: { sourceHandle: "images-out", targetHandle: "images-in" } }]);
  const generator = page.locator(".image-node").first(), save = page.locator(".react-flow__node-imageSaveNode");
  await generator.getByRole("button", { name: "미리보기 펼치기" }).click();
  await expect(generator.locator(".image-node__preview--peek img")).toBeVisible();
  // The save node overlaps the generator's right part: whatever is on top at the save node's corner must be the save node.
  const box = await save.boundingBox();
  if (!box) throw new Error("the save node has no box");
  const onTop = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest(".react-flow__node")?.classList.contains("react-flow__node-imageSaveNode") ?? false,
    { x: box.x + 24, y: box.y + 24 });
  expect(onTop).toBe(true);
  expect(observed.submits).toEqual([]);
});

test("reference loading imports the file without creating an element asset", async ({ page }) => {
  const observed = await serve(page, [{ id: "ref", x: 0, y: 0, data: { nodeType: "element-reference", elementId: null, missing: true, refCount: 0 } }]);
  const assetWrites: string[] = [];
  page.on("request", request => { if (request.method() === "POST" && request.url().endsWith("/api/assets")) assetWrites.push(request.url()); });
  const created = page.waitForResponse(response => response.url().endsWith("/api/history/import-local") && response.request().method() === "POST");
  await page.getByLabel("파일 선택", { exact: true }).setInputFiles({ name: "reference.png", mimeType: "image/png", buffer: png });
  const response = await created;
  expect(response.ok()).toBe(true);
  const { item } = await response.json();
  await expect.poll(() => JSON.stringify(observed.writes)).toContain(item.filename);
  await expect(page.locator(".element-reference-node")).not.toHaveClass(/is-missing/);
  expect(observed.submits).toEqual([]);
  expect(assetWrites).toEqual([]);
});

test("dragging a generator's batch output onto a save node's batch input connects and keeps the edge after a save and reload", async ({ page }) => {
  const observed = await serve(page, [
    { id: "grok", x: 0, y: 0, data: { provider: "grok", model: "grok-imagine-image-2.0", prompt: "fixture", n: 8, status: "empty" } },
    { id: "save", x: 560, y: 0, data: { nodeType: "image-save" } },
  ]);
  const from = page.locator('.react-flow__node[data-id="grok"] [data-handleid="images-out"]');
  const to = page.locator('.react-flow__node[data-id="save"] [data-handleid="images-in"]');
  await from.scrollIntoViewIfNeeded();
  const a = await from.boundingBox(), b = await to.boundingBox();
  if (!a || !b) throw new Error("missing batch handles");
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await expect.poll(() => JSON.stringify(observed.writes.at(-1) ?? {})).toContain('"targetHandle":"images-in"');
  await page.reload();
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  expect(observed.submits).toEqual([]);
});

test("a batch connection dragged onto a save node is stored by the real server and returns on reload", async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1"); localStorage.setItem("imggen2.workSettingsSeen.v1", "1"); });
  // The session is seeded through the API before any page loads, and opened by an init script: a page already running
  // would pick (and save) its own active session first.
  const { session } = await (await page.request.post("/api/sessions", { data: { title: "wire" } })).json() as { session: { id: string } };
  const id = session.id;
  const nodes = [
    { id: "grok", x: 0, y: 0, data: { provider: "grok", model: "grok-imagine-image", prompt: "", n: 8, inputCount: 1, quality: "high", status: "empty" } },
    { id: "text", x: -420, y: 500, data: { nodeType: "text-input", prompt: "항구의 저녁" } },
    { id: "save", x: 560, y: 0, data: { nodeType: "image-save" } },
  ];
  const seeded = await page.request.put(`/api/sessions/${id}/graph`, { headers: { "If-Match": "0" },
    data: { nodes, edges: [{ id: "p", source: "text", target: "grok", data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } }] } });
  expect(seeded.ok(), `seed ${seeded.status()}`).toBe(true);
  await page.addInitScript((sid) => localStorage.setItem("imggen2.activeSessionId", sid), id);
  await page.goto("/#node");
  const from = page.locator('.react-flow__node[data-id="grok"] [data-handleid="images-out"]'), to = page.locator('.react-flow__node[data-id="save"] [data-handleid="images-in"]');
  await expect(from).toBeVisible();
  // The first view settles under the run bar after the nodes are measured (two frames): the handles are measured after it, not while it moves.
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))));
  const a = await from.boundingBox(), b = await to.boundingBox();
  if (!a || !b) throw new Error("missing batch handles");
  const put = page.waitForResponse(r => r.request().method() === "PUT" && r.url().includes("/graph"));
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 }); await page.mouse.up();
  await expect(page.locator(".react-flow__edge")).toHaveCount(2);
  await put;
  const stored = async () => page.evaluate(async sid => ((await (await fetch("/api/sessions/" + sid)).json()).session.edges as Array<{ source: string; target: string; data?: { sourceHandle?: string; targetHandle?: string } }>).map(e => [e.source, e.target, e.data?.sourceHandle, e.data?.targetHandle].join(">")), id);
  await expect.poll(stored).toContain("grok>save>images-out>images-in");
  // A fresh load of the stored graph, not a reload over a page that may still be saving.
  await page.goto("about:blank");
  await page.goto("/#node");
  await expect(page.locator(".react-flow__edge")).toHaveCount(2);
});

test("a save edge stored with the old positional handles opens as the image bundle on the save node's input", async ({ page }) => {
  const observed = await serve(page, [
    { id: "grok", x: 0, y: 0, data: readyGrok() },
    { id: "save", x: 460, y: 0, data: { nodeType: "image-save" } },
  ], [{ id: "old", source: "grok", target: "save", data: { sourceHandle: "source-right", targetHandle: "target-left", toPort: "images", toIndex: 0 } }]);
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await expect(page.locator(".image-save-node header small")).toHaveText("받을 이미지 8장");
  await expect(page.locator(".node-image-slides")).toContainText("1 / 8");
  // Opening is not an edit, and the representative-image edge of the earlier test keeps its handle (it names image-out itself).
  expect(observed.writes).toHaveLength(0);
  expect(observed.submits).toEqual([]);
});
