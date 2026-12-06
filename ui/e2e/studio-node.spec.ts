import { test, expect } from "@playwright/test";
import { useStudioNodeHarness, EMPTY_SESSION, RECENT_SESSION, serveNodeScreen, sidebar, sidebarTab, sidebarPanel, rightTab, type FixtureSession } from "./_studioNodeHarness";

/** Canvas, selection and run: the node screen's batch result, reference slot, viewports, selection actions, inspector and minimap. Shared setup is in _studioNodeHarness.ts. */
useStudioNodeHarness();

test("one batch node exposes its eighth stored image without starting another run", async ({ page }) => {
  const batchImages = Array.from({ length: 8 }, (_, index) => ({ nodeId: `out-${index}`, url: `/generated/variant-${index}.png` }));
  const submits = await serveNodeScreen(page, [{ id: "batch", title: "8개 변형", updatedAt: 1,
    nodes: [{ id: "grok-eight", x: 200, y: 150, data: { prompt: "fixture", provider: "grok", model: "grok-imagine-image-2.0",
      n: 8, status: "ready", imageUrl: batchImages[0].url, batchImages } }] }]);
  await page.route("**/generated/variant-*.png", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="navy"/></svg>' }));
  await page.goto("/#node");
  const batch = page.locator(".node-batch-results");
  await expect(batch).toContainText("결과 8/8");
  await batch.getByRole("combobox", { name: "크게 보기" }).selectOption("7");
  await batch.getByRole("button", { name: "크게 보기" }).click();
  await expect(page.getByRole("dialog").locator("img").first()).toHaveAttribute("src", "/generated/variant-7.png");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(submits).toEqual([]);
});

test("the node image count is checked, says so while it waits, and offers a retry when the limit cannot be read", async ({ page }) => {
  const submits = await serveNodeScreen(page, [RECENT_SESSION]);
  let mode: "hold" | "fail" | "ok" = "hold", release!: () => void;
  const answered = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/capabilities", async route => {
    if (mode === "hold") await answered;
    return mode === "ok" ? route.fulfill({ json: { limits: { maxGeneratedImages: 24 } } }) : route.fulfill({ status: 500, json: { error: "fixture" } });
  });
  await page.goto("/#node");
  const batch = page.locator(".node-batch-results");
  await expect(batch.getByText("장수 확인 중", { exact: true })).toBeVisible();
  await expect(batch.getByRole("combobox", { name: "장수", exact: true })).toBeDisabled();
  mode = "fail"; release();
  await expect(batch.getByText("장수를 확인하지 못했습니다", { exact: true })).toBeVisible();
  await expect(batch.getByText("장수 확인 중", { exact: true })).toHaveCount(0);
  await expect(batch.getByRole("combobox", { name: "장수", exact: true })).toBeDisabled();
  mode = "ok";
  await batch.getByRole("button", { name: "다시 시도", exact: true }).click();
  await expect(batch.getByRole("combobox", { name: "장수", exact: true })).toBeEnabled();
  await expect(batch.getByRole("combobox", { name: "장수", exact: true }).locator("option")).toHaveCount(24);
  await expect(batch.getByText("장수를 확인하지 못했습니다", { exact: true })).toHaveCount(0);
  expect(submits).toEqual([]);
});

test("the right panel offers the new-node defaults without a count, because the count belongs to each node", async ({ page }) => {
  const submits = await serveNodeScreen(page, [RECENT_SESSION]);
  await page.goto("/#node");
  // The panel is closed until a node is chosen (B7a); the new-node defaults are what it shows with none chosen, so the person opens it.
  await page.getByRole("button", { name: "패널 보기" }).click();
  const settings = page.locator("#right-panel-tab-settings");
  // The defaults for new nodes are folded: a node is what the panel is for.
  await settings.getByRole("button", { name: "새 노드 기본값", exact: true }).click();
  await expect(settings.getByRole("combobox", { name: "품질", exact: true })).toBeVisible();
  await expect(settings.getByRole("combobox", { name: "개수", exact: true })).toHaveCount(0);
  await expect(settings.locator(".cost-line")).toHaveCount(0);
  await expect(settings).toContainText("장수는 각 노드 안에서 고릅니다.");
  await expect(page.locator(".node-batch-results").getByRole("combobox", { name: "장수", exact: true })).toBeVisible();
  await expect(page.locator(".node-batch-results").getByRole("combobox", { name: "개수", exact: true })).toHaveCount(0);
  expect(submits).toEqual([]);
});

test("an empty reference slot imports a local image and binds its element without generating", async ({ page }) => {
  const submits = await serveNodeScreen(page, [{ id: "reference", title: "입력", updatedAt: 1,
    nodes: [{ id: "ref", x: 200, y: 150, data: { nodeType: "element-reference", elementId: null, missing: true, refCount: 0 } }] }]);
  await page.route("**/api/history/import-local", route => route.fulfill({ status: 201, json: { item: { filename: "local.png", image: "/generated/local.png" } } }));
  await page.route("**/api/assets", route => route.request().method() === "POST" ? route.fulfill({ status: 201, json: { asset: { id: "element-local" } } }) : route.fallback());
  await page.goto("/#node");
  await page.getByLabel("파일 선택", { exact: true }).setInputFiles({ name: "input.png", mimeType: "image/png", buffer: Buffer.from("local-fixture") });
  await expect(page.locator(".element-reference-node")).not.toHaveClass(/is-missing/);
  await expect(page.locator(".element-reference-node")).toContainText("input.png");
  expect(submits).toEqual([]);
});

test("tablet canvas uses the removed columns and opens settings only on request", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 600 });
  await serveNodeScreen(page, [EMPTY_SESSION]);
  await page.goto("/#node");
  await expect(sidebar(page)).toBeVisible();
  await expect(page.locator("#app-sidebar")).toHaveCount(0);
  await expect(page.locator(".app > .history-strip")).toHaveCount(0);
  await expect(page.locator(".right-panel")).toBeHidden();
  expect(await page.locator(".node-canvas").evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThanOrEqual(800);
  await page.locator(".panel-top__toggle").click();
  await expect(page.locator(".right-panel")).toBeVisible();
  await page.locator(".panel-top__toggle").click();
  await expect(page.locator(".right-panel")).toBeHidden();
});

test("phone properties keeps quality and size editable without the compose entry", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const submits = await serveNodeScreen(page, [EMPTY_SESSION]);
  await page.goto("/#node");
  await sidebarTab(page, "속성").click();
  await sidebarPanel(page).getByRole("button", { name: "새 노드 기본값", exact: true }).click();
  await sidebarPanel(page).getByRole("combobox", { name: "품질", exact: true }).selectOption("high");
  await expect(sidebarPanel(page).getByRole("combobox", { name: "품질", exact: true })).toHaveValue("high");
  await sidebarPanel(page).getByRole("combobox", { name: "크기", exact: true }).selectOption("1536x1024");
  await expect(sidebarPanel(page).getByRole("combobox", { name: "크기", exact: true })).toHaveValue("1536x1024");
  await expect(sidebar(page)).toHaveAttribute("aria-modal", "true");
  const lastControl = sidebarPanel(page).locator("button:not(:disabled), input:not(:disabled), select:not(:disabled)").last();
  await lastControl.focus();
  await page.keyboard.press("Tab");
  await expect(sidebarTab(page, "노드")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sidebarPanel(page)).toHaveCount(0);
  await expect(sidebarTab(page, "속성")).toBeFocused();
  expect(submits).toEqual([]);
});

test("run with no selection asks about the graph and cancel sends nothing", async ({ page }) => {
  const submits = await serveNodeScreen(page, [RECENT_SESSION]);
  await page.goto("/#node");
  await expect(page.locator(".image-node")).toHaveCount(1);
  await page.locator(".node-run-bar").getByRole("button", { name: "실행", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Recent graph prompt");
  expect(submits).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(submits).toEqual([]);
  await page.locator(".node-canvas").focus();
  await page.keyboard.press("Control+Enter");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  expect(submits).toEqual([]);
});

test("selection toolbox and node context actions share selection and deletion", async ({ page }) => {
  const submits = await serveNodeScreen(page, [RECENT_SESSION]);
  await page.goto("/#node");
  await expect(page.locator(".node-batch-bar")).toHaveCount(0);
  await page.locator(".image-node__id").click({ button: "right" });
  const menu = page.locator(".node-canvas-menu:not(.node-selection-toolbox)");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("button", { name: "속성", exact: true })).toBeVisible();
  // One selected node keeps only the generate button inside it and the top Run: no run buttons in the menu, no bottom bar.
  await expect(menu.getByRole("button", { name: "여기까지", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("button", { name: "바뀐 것만", exact: true })).toHaveCount(0);
  await expect(page.locator(".node-batch-bar")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(page.locator(".node-selection-toolbox")).toBeVisible();
  for (const name of ["여기까지", "바뀐 것만", "미생성", "재생성"]) await expect(page.locator(".node-selection-toolbox").getByRole("button", { name, exact: true })).toHaveCount(0);
  await expect(page.locator(".image-node__generate")).toBeVisible();
  await expect(page.locator(".node-run-bar").getByRole("button", { name: "실행", exact: true })).toBeVisible();
  await page.locator(".node-selection-toolbox").getByRole("button", { name: "속성", exact: true }).click();
  await expect(page.locator(".right-panel")).toBeVisible();
  await page.locator(".node-selection-toolbox").getByRole("button", { name: "삭제", exact: true }).click();
  await expect(page.locator(".image-node")).toHaveCount(0);
  expect(submits).toEqual([]);
});

test("multiple selection exposes missing and regenerate actions without submitting", async ({ page }) => {
  const submits = await serveNodeScreen(page, [{ ...RECENT_SESSION, nodes: [
    ...RECENT_SESSION.nodes, { id: "second-source", x: 540, y: 150, data: { prompt: "Second prompt", status: "empty" } },
  ] }]);
  await page.goto("/#node");
  await expect(page.locator(".image-node")).toHaveCount(2);
  await page.locator(".node-canvas").focus();
  await page.keyboard.press("Control+a");
  const bar = page.locator(".node-batch-bar");
  await expect(bar).toBeVisible();
  await expect(bar.locator(".node-batch-bar__meta")).toHaveText("선택 2 · 미생성 2 · 하류 0개");
  for (const name of ["전체", "미생성", "재생성", "해제"]) await expect(bar.getByRole("button", { name, exact: true })).toBeVisible();
  const toolbox = page.locator(".node-selection-toolbox");
  await expect(toolbox.getByRole("button", { name: "미생성", exact: true })).toBeVisible();
  await expect(toolbox.getByRole("button", { name: "재생성", exact: true })).toBeVisible();
  await toolbox.getByRole("button", { name: "미생성", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Second prompt");
  await page.keyboard.press("Escape");
  expect(submits).toEqual([]);
});

test("the multi-selection bar keeps every button whole and on screen from desktop to phone width", async ({ page }) => {
  await serveNodeScreen(page, [{ ...RECENT_SESSION, nodes: [
    ...RECENT_SESSION.nodes, { id: "second-source", x: 540, y: 150, data: { prompt: "Second prompt", status: "empty" } },
  ] }]);
  await page.goto("/#node");
  for (const [width, height] of [[1440, 1000], [1000, 800], [390, 800]] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.locator(".image-node")).toHaveCount(2);
    await page.locator(".node-canvas").focus();
    await page.keyboard.press("Control+a");
    const bar = page.locator(".node-batch-bar");
    await expect(bar).toBeVisible();
    const layout = await bar.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const parts = [...element.children].map((child) => {
        const rect = child.getBoundingClientRect();
        return { text: child.textContent, inside: rect.left >= box.left - 1 && rect.right <= box.right + 1 && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1, whole: child.scrollWidth <= child.clientWidth + 1 };
      });
      return { scrolls: element.scrollWidth > element.clientWidth + 1, onScreen: box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth, parts };
    });
    expect(layout.scrolls, `${width}px: the bar wraps instead of scrolling sideways`).toBe(false);
    expect(layout.onScreen, `${width}px: the bar is inside the window`).toBe(true);
    expect(layout.parts.filter((part) => !part.inside || !part.whole), `${width}px: every part sits whole inside the bar`).toEqual([]);
  }
});

test("inspector edits stay synchronized with the selected node controls", async ({ page }) => {
  await serveNodeScreen(page, [RECENT_SESSION]);
  await page.goto("/#node");
  await page.locator(".image-node__preview").click({ button: "right" });
  await page.locator(".node-canvas-menu:not(.node-selection-toolbox)").getByRole("button", { name: "속성", exact: true }).click();
  const selected = page.locator(".node-inspector").getByRole("region", { name: "선택한 노드" });
  await selected.getByRole("textbox", { name: "프롬프트", exact: true }).fill("Inspector prompt");
  await expect(page.locator(".image-node__prompt")).toHaveValue("Inspector prompt");
  await selected.getByRole("combobox", { name: "품질", exact: true }).selectOption("high");
  await expect(page.getByTestId("node-quality")).toHaveCount(1);
  await expect(page.getByTestId("node-quality")).toHaveValue("high");
  await page.getByTestId("node-format").selectOption("webp");
  await expect(selected.getByRole("combobox", { name: "형식", exact: true })).toHaveValue("webp");
  const body = page.locator("#right-panel-tab-settings");
  await body.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(rightTab(page, "생성 옵션")).toBeInViewport();
});

test("per-model control specs hide the quality combobox on fal nano-banana-2 but keep it on flare", async ({ page }) => {
  // Fixture nodes mirror RECENT_SESSION's data shape, with per-node provider/model overrides.
  const session: FixtureSession = { id: "per-model-spec", title: "Per-model fixture", updatedAt: 3, nodes: [
    { id: "nb2-node", x: 200, y: 150, data: { prompt: "NB2 fixture", provider: "fal", model: "nano-banana-2", status: "empty" } },
    { id: "flare-node", x: 540, y: 150, data: { prompt: "Flare fixture", provider: "fal", model: "gpt-image-2-5-flare", status: "empty" } },
  ] };
  await serveNodeScreen(page, [session]);
  await page.goto("/#node");
  await expect(page.locator(".image-node")).toHaveCount(2);

  // NB2: its registry controls restate qualities as null, so no quality combobox; format stays.
  await page.locator(".image-node").first().locator(".image-node__id").click({ button: "right" });
  await page.locator(".node-canvas-menu:not(.node-selection-toolbox)").getByRole("button", { name: "속성", exact: true }).click();
  const selected = page.locator(".node-inspector").getByRole("region", { name: "선택한 노드" });
  await expect(selected.getByRole("combobox", { name: "품질", exact: true })).toHaveCount(0);
  await expect(selected.getByRole("combobox", { name: "형식", exact: true })).toHaveCount(1);

  // Flare: keeps the lane's low/medium/high quality pick.
  await page.locator(".image-node").nth(1).locator(".image-node__id").click({ button: "right" });
  await page.locator(".node-canvas-menu:not(.node-selection-toolbox)").getByRole("button", { name: "속성", exact: true }).click();
  await expect(page.locator(".node-inspector").getByRole("region", { name: "선택한 노드" }).getByRole("combobox", { name: "품질", exact: true })).toHaveCount(1);
});

test("minimap stays optional on a phone and can be opened and closed", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await serveNodeScreen(page, [RECENT_SESSION]);
  await page.goto("/#node");
  const toggle = page.locator(".node-minimap-toggle").getByRole("button", { name: "미니맵" });
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0);
  await toggle.click();
  await expect(page.locator(".react-flow__minimap")).toBeVisible();
  await toggle.click();
  await expect(page.locator(".react-flow__minimap")).toHaveCount(0);
});
