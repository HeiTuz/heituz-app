import { test, expect, type Page, type Route } from "@playwright/test";
import { readFile } from "node:fs/promises";

test.use({ reducedMotion: "reduce" });

const OUT = "황혼의 항구, 젖은 부두 위로 번지는 주황빛 반사광";
const EMPTY_PLACEHOLDER = "연결한 노드의 문장이 여기에 보입니다";
type Node = { id: string; x: number; y: number; data: Record<string, unknown> };

/** Fake /api/sessions, record + refuse /api/runs POST and /api/generate* — same serve pattern as node-batch-workflow.spec.ts. */
async function serve(page: Page, nodes: Node[], edges: object[] = [], title = "텍스트 저장 픽스처") {
  const origin = String(test.info().project.use.baseURL);
  const writes: object[] = [], submits: string[] = [];
  const session = { id: "text-save-flow", title, graphVersion: 0, createdAt: 1, updatedAt: 1, nodes, edges };
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    localStorage.setItem("imggen2.activeSessionId", "text-save-flow");
  });
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
  await page.route("**/api/sessions**", (route) => {
    if (route.request().method() === "PUT") { writes.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true, graphVersion: 1 } }); }
    return route.fulfill({ json: new URL(route.request().url()).pathname === "/api/sessions" ? { sessions: [{ ...session, nodeCount: nodes.length }] } : { session } });
  });
  const record = (route: Route) => {
    // The size-of-the-run question (a dry run with a `qp_` id) is not a submission.
    if (route.request().method() === "POST" && !(route.request().postData() ?? "").includes('"requestId":"qp_')) submits.push(route.request().url());
    return route.abort();
  };
  await page.route("**/api/runs**", record);
  await page.route("**/api/generate**", record);
  await page.goto("/#node");
  return { writes, submits };
}

const TEXT_NODE: Node = { id: "text", x: 0, y: 0, data: { nodeType: "text-input", prompt: "항구의 저녁" } };
const mpwNode = (workflowOutput?: string): Node => ({
  id: "mpw", x: 380, y: 0,
  data: { nodeType: "mpw", mpwEnabled: true, workflowPhase: "ready", ...(workflowOutput !== undefined ? { workflowOutput } : {}) },
});
const genNode = (): Node => ({ id: "gen", x: 760, y: 0, data: { provider: "grok", model: "grok-imagine-image-2.0", prompt: "fixture" } });
const txtNode = (): Node => ({ id: "txt", x: 760, y: 360, data: { nodeType: "text-save" } });
const edge = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } });

const saveNode = (page: Page) => page.locator(".text-save-node");
const area = (page: Page) => saveNode(page).getByRole("textbox", { name: "저장할 문장" });

test("an MPW result sentence shows in the text-save node and copies/saves as UTF-8 .txt", async ({ page }) => {
  const observed = await serve(page, [TEXT_NODE, mpwNode(OUT), genNode(), txtNode()],
    [edge("text", "mpw"), edge("mpw", "gen"), edge("mpw", "txt")]);
  await expect(area(page)).toHaveValue(OUT);

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await saveNode(page).getByRole("button", { name: "복사", exact: true }).click();
  await expect(page.locator(".toast").getByText("문장을 복사했습니다")).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(OUT);

  const downloading = page.waitForEvent("download");
  await saveNode(page).getByRole("button", { name: ".txt 저장", exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("텍스트 저장 픽스처-txt.txt");
  const path = await download.path();
  expect(path).not.toBeNull();
  expect(await readFile(path!, "utf8")).toBe(OUT);
  expect(observed.submits).toEqual([]);
});

test("an MPW node without workflowOutput leaves the textarea empty with both buttons disabled", async ({ page }) => {
  const observed = await serve(page, [mpwNode(), txtNode()], [edge("mpw", "txt")]);
  await expect(area(page)).toHaveValue("");
  await expect(area(page)).toHaveAttribute("placeholder", EMPTY_PLACEHOLDER);
  await expect(saveNode(page).getByRole("button", { name: "복사", exact: true })).toBeDisabled();
  await expect(saveNode(page).getByRole("button", { name: ".txt 저장", exact: true })).toBeDisabled();
  expect(observed.submits).toEqual([]);
});

test("a text node wired straight into the text-save node shows its own prompt", async ({ page }) => {
  const observed = await serve(page, [TEXT_NODE, txtNode()], [edge("text", "txt")]);
  await expect(area(page)).toHaveValue("항구의 저녁");
  await expect(saveNode(page).getByRole("button", { name: "복사", exact: true })).toBeEnabled();
  expect(observed.submits).toEqual([]);
});

test("a text-save node added from the sidebar and wired to the MPW node shows its result, with no generation request", async ({ page }) => {
  const observed = await serve(page, [TEXT_NODE, mpwNode(OUT), genNode()], [edge("text", "mpw"), edge("mpw", "gen")]);
  await page.locator(".node-studio-sidebar").getByRole("button", { name: "노드", exact: true }).click();
  const panel = page.locator("#node-studio-sidebar-panel");
  await panel.getByRole("searchbox", { name: "노드 검색" }).fill("텍스트 저장");
  await panel.getByRole("button", { name: /^텍스트 저장/ }).click();
  await expect(saveNode(page)).toHaveCount(1);
  // The canvas goes to the node that was just added (B7a): the handles are measured once it has (reduced motion: at once, and the outline marks it).
  await expect(page.locator("[data-node-flash]")).toHaveCount(1);
  // The chosen node opened the right panel, which took the right of the canvas where the MPW node is: choosing nothing (the empty pane) gives it back,
  // and the sidebar's panel is closed again, as a person who wires the new node does.
  await page.locator(".node-studio-sidebar").getByRole("button", { name: "노드", exact: true }).click();
  await page.locator(".react-flow__pane").click({ position: { x: 700, y: 960 } });
  await expect(page.locator(".right-panel")).toBeHidden();
  await expect(area(page)).toHaveValue("");
  await expect(area(page)).toHaveAttribute("placeholder", EMPTY_PLACEHOLDER);
  await expect(page.locator(".image-node")).toHaveCount(1);

  const source = page.locator('.react-flow__node[data-id="mpw"] [data-handleid="prompt-out"]');
  const target = saveNode(page).locator("xpath=ancestor::*[contains(@class,'react-flow__node')][1]").locator('[data-handleid="prompt-in"]');
  const [from, to] = [await source.boundingBox(), await target.boundingBox()];
  if (!from || !to) throw new Error("missing connection handles");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(area(page)).toHaveValue(OUT);
  // The generation node keeps its own link to the same MPW output.
  await expect(page.locator(".react-flow__edge")).toHaveCount(3);
  expect(observed.submits).toEqual([]);
});

const mpwOutput = (page: Page) => page.locator('.react-flow__node[data-id="mpw"] .workflow-node__output');
const foldButton = (page: Page, name: string) => page.locator('.react-flow__node[data-id="mpw"]').getByRole("button", { name, exact: true });

test("an MPW node wired to a text-save node folds its output preview, keeps the text-save sentence, and saves the fold", async ({ page }) => {
  const observed = await serve(page, [TEXT_NODE, mpwNode(OUT), txtNode()], [edge("text", "mpw"), edge("mpw", "txt")]);
  await expect(mpwOutput(page)).toHaveText(OUT);
  await foldButton(page, "출력 접기").click();
  await expect(mpwOutput(page)).toHaveCount(0);
  await expect(area(page)).toHaveValue(OUT);
  await expect.poll(() => observed.writes.some((write) => JSON.stringify(write).includes("outputCollapsed"))).toBe(true);
  await foldButton(page, "출력 보기").click();
  await expect(mpwOutput(page)).toHaveText(OUT);
  expect(observed.submits).toEqual([]);
});

test("a folded MPW node comes back folded after a reload, and an MPW node without a text-save link has no fold button", async ({ page }) => {
  const folded = { ...mpwNode(OUT), data: { ...mpwNode(OUT).data, outputCollapsed: true } };
  await serve(page, [TEXT_NODE, folded, txtNode()], [edge("text", "mpw"), edge("mpw", "txt")]);
  await expect(mpwOutput(page)).toHaveCount(0);
  await expect(area(page)).toHaveValue(OUT);
  await expect(foldButton(page, "출력 보기")).toBeVisible();
});

test("an MPW node that feeds only a generation node shows its output with no fold button", async ({ page }) => {
  await serve(page, [TEXT_NODE, mpwNode(OUT), genNode()], [edge("text", "mpw"), edge("mpw", "gen")]);
  await expect(mpwOutput(page)).toHaveText(OUT);
  await expect(foldButton(page, "출력 접기")).toHaveCount(0);
});
