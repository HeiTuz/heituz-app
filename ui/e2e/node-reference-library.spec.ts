import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { solidPng } from "./libraryFixture";
import { randomUUID } from "node:crypto";

const png = solidPng(160, 120, [104, 143, 171]);
async function seedFile(request: APIRequestContext) {
  const result = await request.post("/api/history/import-local", { data: png, headers: { "content-type": "image/png", "x-imggen2-original-filename": "library.png" } });
  expect(result.ok()).toBe(true);
  return (await result.json()).item.filename as string;
}
async function openLoader(page: Page, request: APIRequestContext) {
  const session = (await (await request.post("/api/sessions", { data: { title: "이미지 로드" } })).json()).session;
  const saved = await request.put(`/api/sessions/${session.id}/graph`, { headers: { "If-Match": "0" }, data: {
    nodes: [{ id: "load", x: 0, y: 0, data: { nodeType: "element-reference", elementId: null, refCount: 0, missing: true } }], edges: [],
  } });
  expect(saved.ok()).toBe(true);
  const origin = String(test.info().project.use.baseURL), assetWrites: string[] = [], imports: string[] = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (req.method() === "POST" && path.startsWith("/api/assets")) assetWrites.push(path);
    if (req.method() === "POST" && path === "/api/history/import-local") imports.push(path);
  });
  await page.route("**/*", route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() === "POST" && /\/(runs|generate|edit|login)(\/|$)/.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await page.addInitScript(id => {
    localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1"); localStorage.setItem("imggen2.activeSessionId", id);
  }, session.id);
  await page.goto("/#node");
  await expect(page.locator(".element-reference-node")).toBeVisible();
  return { assetWrites, imports, read: async () => (await (await request.get(`/api/sessions/${session.id}`)).json()).session.nodes[0].data };
}

for (const width of [1440, 390]) test(`library loading reuses files without creating assets at ${width}px`, async ({ page, request }) => {
  const filename = await seedFile(request);
  const assetName = `보관한 이미지 ${width} ${randomUUID().slice(0, 6)}`;
  const asset = await request.post("/api/assets", { data: { kind: "image", name: assetName, filePath: filename } });
  expect(asset.ok()).toBe(true);
  const assetsBefore = (await (await request.get("/api/assets?limit=500")).json()).assets.length;
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
  const fixture = await openLoader(page, request);
  const loader = page.locator(".element-reference-node");
  await loader.getByRole("button", { name: "라이브러리에서 선택", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "이미지 선택" });
  await expect(picker.getByRole("button", { name: filename, exact: true })).toBeVisible();
  await expect(picker).toHaveAttribute("aria-modal", "true");
  const first = picker.getByRole("button", { name: "취소", exact: true });
  await first.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(picker.locator("button:enabled").last()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(loader.getByRole("button", { name: "라이브러리에서 선택", exact: true })).toBeFocused();
  await loader.getByRole("button", { name: "라이브러리에서 선택", exact: true }).click();
  await expect(picker.getByRole("button", { name: filename, exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath(`picker-${width}.png`) });
  await picker.getByRole("button", { name: filename, exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect.poll(async () => (await fixture.read()).referencePaths).toEqual([filename]);
  expect((await fixture.read()).elementId).toBeNull();
  await page.reload();
  await expect(loader).toContainText(filename);
  await loader.getByRole("button", { name: "라이브러리에서 선택", exact: true }).click();
  await picker.getByRole("button", { name: "보관함", exact: true }).click();
  await picker.getByRole("button", { name: assetName, exact: true }).click();
  await expect.poll(async () => (await fixture.read()).elementName).toBe(assetName);
  await page.locator(".react-flow__controls-fitview").click();
  await page.screenshot({ path: test.info().outputPath(`loaded-${width}.png`) });
  await page.locator(".node-studio-sidebar").getByRole("button", { name: "노드", exact: true }).click();
  await expect(page.locator(".node-element-tray")).toHaveCount(0);
  expect(fixture.assetWrites).toEqual([]);
  expect(fixture.imports).toEqual([]);
  expect((await (await request.get("/api/assets?limit=500")).json()).assets.length).toBe(assetsBefore);
});

test("dropping files stores direct references, persists them, and rejects excess files atomically", async ({ page, request }) => {
  const fixture = await openLoader(page, request);
  const assetsBefore = (await (await request.get("/api/assets?limit=500")).json()).assets.length;
  const loader = page.locator(".element-reference-node");
  const transfer = await page.evaluateHandle(bytes => {
    const data = new DataTransfer();
    for (const name of ["drop-a.png", "drop-b.png"]) data.items.add(new File([Uint8Array.from(bytes)], name, { type: "image/png" }));
    return data;
  }, [...png]);
  await loader.dispatchEvent("drop", { dataTransfer: transfer });
  await expect.poll(async () => (await fixture.read()).referencePaths?.length).toBe(2);
  const bound = await fixture.read();
  expect(bound.elementId).toBeNull();
  for (const filename of bound.referencePaths) expect((await request.get(`/generated/${encodeURIComponent(filename)}`)).ok()).toBe(true);
  await page.reload();
  await expect(loader).toContainText("drop-a.png");
  const excess = await page.evaluateHandle(bytes => {
    const data = new DataTransfer();
    for (let i = 0; i < 7; i++) data.items.add(new File([Uint8Array.from(bytes)], `extra-${i}.png`, { type: "image/png" }));
    return data;
  }, [...png]);
  await loader.dispatchEvent("drop", { dataTransfer: excess });
  await expect(loader.getByRole("alert")).toContainText("1~6장");
  expect((await fixture.read()).referencePaths).toEqual(bound.referencePaths);
  expect(fixture.imports).toHaveLength(2);
  await page.route("**/api/history/import-local", route => route.fulfill({ status: 500, json: { error: "fixture import failure" } }));
  await loader.getByLabel("파일 선택", { exact: true }).setInputFiles({ name: "failed.png", mimeType: "image/png", buffer: png });
  await expect(loader.getByRole("alert")).toContainText("이미지를 불러오지 못했습니다");
  expect((await fixture.read()).referencePaths).toEqual(bound.referencePaths);
  expect(fixture.imports).toHaveLength(3);
  expect(fixture.assetWrites).toEqual([]);
  expect((await (await request.get("/api/assets?limit=500")).json()).assets.length).toBe(assetsBefore);
  await transfer.dispose(); await excess.dispose();
});

test("an existing library element is reused without creating a copy, and a pending choice can be canceled", async ({ page, request }) => {
  const filename = await seedFile(request), name = `기존 참조 ${randomUUID().slice(0, 6)}`;
  const created = await request.post("/api/assets", { data: { kind: "element", name, metadata: { elementKind: "scene", name, refs: [filename] } } });
  expect(created.ok()).toBe(true);
  const { asset } = await created.json();
  const fixture = await openLoader(page, request);
  const loader = page.locator(".element-reference-node"), open = loader.getByRole("button", { name: "라이브러리에서 선택", exact: true });
  const picker = page.getByRole("dialog", { name: "이미지 선택" });
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/assets/${asset.id}`, async route => { await held; await route.fulfill({ json: { asset } }); });
  await open.click();
  await picker.getByRole("button", { name: "보관함", exact: true }).click();
  const requested = page.waitForRequest(req => req.url().endsWith(`/api/assets/${asset.id}`));
  await picker.getByRole("button", { name, exact: true }).click();
  await requested;
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(open).toBeFocused();
  const finished = page.waitForResponse(response => response.url().endsWith(`/api/assets/${asset.id}`));
  release();
  await (await finished).finished();
  await open.click();
  await picker.getByRole("button", { name: "보관함", exact: true }).click();
  await picker.getByRole("button", { name, exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect.poll(async () => (await fixture.read()).elementId).toBe(asset.id);
  expect((await fixture.read()).referencePaths).toBeUndefined();
  expect(fixture.assetWrites).toEqual([]);
  expect(fixture.imports).toEqual([]);
});
