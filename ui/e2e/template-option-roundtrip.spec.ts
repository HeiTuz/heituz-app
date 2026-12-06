import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

for (const width of [1440, 390]) {
  test(`template file keeps seed and variation when reopened at ${width}px`, async ({ page, request }) => {
    const origin = String(test.info().project.use.baseURL), name = `옵션 왕복 ${width} ${randomUUID().slice(0, 6)}`;
    const submissions: string[] = [];
    await page.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (req.method() === "POST" && /\/(?:runs|generate|edit|login|prepare)(?:\/|$)/.test(url.pathname)) {
        if (req.postDataJSON()?.dryRun !== true) submissions.push(url.pathname);
        return route.abort();
      }
      return route.continue();
    });
    await page.addInitScript(() => {
      localStorage.setItem("imggen2.locale", "ko");
      localStorage.setItem("imggen2.onboardingDismissed", "1");
      localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    });
    const seed = await request.post("/api/node-templates", { data: { name, graph: { nodes: [
      { id: "writer", type: "mpwNode", position: { x: 0, y: 0 }, data: { nodeType: "mpw", prompt: "작은 항구", mpwVariation: { spread: "wide" } } },
      { id: "image", type: "imageNode", position: { x: 420, y: 0 }, data: { provider: "fal", model: "nano-banana-2.1", prompt: "작은 항구", n: 2,
        workflowDraft: { version: 1, presetIds: [], insertedPrompts: [], promptMode: "direct", requestOptions: { seed: 42, format: "png" } } } },
      { id: "second", type: "imageNode", position: { x: 840, y: 0 }, data: { provider: "grok", model: "grok-imagine-image-2.0", prompt: "작은 항구" } },
    ], edges: [
      { id: "prompt", source: "writer", target: "image", sourceHandle: "prompt-out", targetHandle: "prompt-in" },
      { id: "prompt2", source: "writer", target: "second", sourceHandle: "prompt-out", targetHandle: "prompt-in" },
    ] } } });
    expect(seed.status()).toBe(201);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.goto("/#node");
    await page.locator(".node-studio-sidebar").getByRole("button", { name: "템플릿", exact: true }).click();
    const picker = page.getByRole("dialog");
    const card = picker.locator(".node-template-picker__card", { hasText: name }).first();
    const downloaded = page.waitForEvent("download");
    await card.getByRole("button", { name: "내보내기", exact: true }).click();
    const path = await (await downloaded).path();
    if (!path) throw new Error("Template download missing");
    const bytes = await readFile(path);
    const exported = JSON.parse(bytes.toString("utf8"));
    expect(exported.graph.nodes[0].data.mpwVariation).toEqual({ spread: "wide" });
    expect(exported.graph.nodes[1].data.workflowDraft.requestOptions.seed).toBe(42);
    const chooser = page.waitForEvent("filechooser");
    await picker.getByRole("button", { name: "가져오기", exact: true }).click();
    await (await chooser).setFiles({ name: "options.imggen2-template.json", mimeType: "application/json", buffer: bytes });
    const imported = picker.locator(".node-template-picker__card", { hasText: `${name} (2)` });
    await expect(imported).toBeVisible();
    await imported.locator(".node-template-picker__card-main").press("Enter");
    await expect(picker).toBeHidden();
    await expect(page.getByTestId("mpw-variation")).toHaveValue("wide");
    await expect(page.locator('.image-node input[type="number"]')).toHaveValue("42");
    await page.reload();
    await expect(page.getByTestId("mpw-variation")).toHaveValue("wide");
    await expect(page.locator('.image-node input[type="number"]')).toHaveValue("42");
    await page.locator(".react-flow__controls-fitview").click();
    await page.screenshot({ path: test.info().outputPath(`template-options-${width}.png`) });
    expect(submissions).toEqual([]);
  });
}
