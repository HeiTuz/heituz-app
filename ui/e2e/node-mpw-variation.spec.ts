import { test, expect, type Page } from "@playwright/test";

/**
 * U3c, per image, in the real canvas: a writer feeding one image node asked for
 * three images offers the variation pick; the MPW node lists the three texts it wrote; the save node shows, under the slide, the
 * prompt the shown image was sent with. The graph is served as a stored session; nothing may be submitted.
 */

type Node = { id: string; x: number; y: number; data: Record<string, unknown> };
type Edge = { id: string; source: string; target: string; data: Record<string, unknown> };

const PROMPTS = ["close-up at the pier, low angle", "wide shot from the lighthouse", "over the shoulder at the harbour lights"];
const NODES: Node[] = [
  { id: "text", x: 0, y: 0, data: { nodeType: "text-input", prompt: "a harbour at dusk", status: "empty" } },
  { id: "mpw", x: 360, y: 0, data: { nodeType: "mpw", prompt: "", status: "empty", mpwVariation: { spread: "wide" },
    workflowPhase: "ready", workflowOutput: PROMPTS[0], workflowOutputs: PROMPTS } },
  { id: "gen", x: 760, y: 0, data: { provider: "oauth", model: "gpt-6-luna", prompt: "", status: "ready", n: 3, batchTotal: 3,
    batchImages: PROMPTS.map((prompt, index) => ({ nodeId: `r${index + 1}`, url: `/generated/u3c-${index + 1}.png`, prompt })) } },
  { id: "save", x: 1160, y: 0, data: { nodeType: "image-save", status: "idle" } },
];
const EDGES: Edge[] = [
  { id: "e1", source: "text", target: "mpw", data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } },
  { id: "e2", source: "mpw", target: "gen", data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } },
  { id: "e3", source: "gen", target: "save", data: { sourceHandle: "images-out", targetHandle: "images-in" } },
];

async function serve(page: Page) {
  const origin = String(test.info().project.use.baseURL), submits: string[] = [];
  const session = { id: "u3c", title: "변형 폭", graphVersion: 0, createdAt: 1, updatedAt: 1, nodes: NODES, edges: EDGES };
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1"); localStorage.setItem("imggen2.activeSessionId", "u3c");
  });
  await page.route("**/*", (route) => (new URL(route.request().url()).origin === origin ? route.continue() : route.abort()));
  await page.route("**/api/sessions**", (route) => {
    if (route.request().method() === "PUT") return route.fulfill({ json: { ok: true, graphVersion: 1 } });
    return route.fulfill({ json: new URL(route.request().url()).pathname === "/api/sessions" ? { sessions: [{ ...session, nodeCount: NODES.length }] } : { session } });
  });
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const estimate = (request.postData() ?? "").includes('"requestId":"qp_'); // the screen's size-of-the-run question is not a submission
    if (request.method() === "POST" && /\/api\/(?:generate|edit)(?:$|[/?])|\/api\/runs(?:$|\?)/.test(request.url())) { if (!estimate) submits.push(request.url()); return route.abort(); }
    return route.fallback();
  });
  await page.goto("/#node");
  return submits;
}

test("one node asked for three images: the writer offers the spread, lists its three texts, and each slide shows its own prompt", async ({ page }, info) => {
  const submits = await serve(page);
  const writer = page.locator('.react-flow__node[data-id="mpw"]');
  await expect(writer.getByTestId("mpw-variation")).toHaveValue("wide");
  const list = writer.locator(".workflow-node__outputs");
  await expect(list.locator("summary")).toHaveText("문장 3개");
  await list.locator("summary").click();
  await expect(list.locator("li")).toHaveText(PROMPTS);

  const save = page.locator('.react-flow__node[data-id="save"]');
  const prompt = save.locator(".image-save-node__prompt p");
  await expect(prompt).toHaveText(PROMPTS[0]!);
  await save.getByRole("button", { name: "문장 펼치기" }).click();
  await expect(save.getByRole("button", { name: "문장 접기" })).toHaveAttribute("aria-expanded", "true");
  await page.screenshot({ path: info.outputPath("u3c-canvas.png"), fullPage: false });
  expect(submits).toEqual([]);
});
