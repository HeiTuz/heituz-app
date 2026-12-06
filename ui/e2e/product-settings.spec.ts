import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "en");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  expect((await (await page.request.get("/api/health")).json()).offlinePreview).toBe(true);
});

test("customer settings omit external connections and start with the lane default (None) reasoning at three widths", async ({ page }, info) => {
  const connections: string[] = [];
  page.on("request", request => { if (new URL(request.url()).pathname.startsWith("/api/mcp/providers")) connections.push(request.url()); });
  for (const viewport of [{ width: 1280, height: 800 }, { width: 960, height: 600 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/#settings");
    const effort = page.locator("#settings-reasoning-effort");
    await expect(effort).toHaveValue("none");
    await expect(page.locator("#mcp-provider-connections-title")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Connected tools", exact: true })).toHaveCount(0);
    await effort.scrollIntoViewIfNeeded();
    await expect(effort).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath(`settings-${viewport.width}.png`) });
  }
  expect(connections).toEqual([]);
});

test("an explicitly saved reasoning choice survives reload", async ({ page }) => {
  await page.goto("/#settings");
  const effort = page.locator("#settings-reasoning-effort");
  await expect(effort).toHaveValue("none");
  await effort.selectOption("medium");
  await page.reload();
  await expect(effort).toHaveValue("medium");
  await effort.selectOption("none");
  await page.reload();
  await expect(effort).toHaveValue("none");
});

test("KakaoTalk connects only the selected chat after a successful response and can disconnect", async ({ page }) => {
  let connected = false, refuse = true, reads = 0;
  const requests: unknown[] = [];
  const state = () => ({ status: connected ? "connected" : "disconnected", enabled: connected,
    chatId: connected ? "123456789" : null, sessionId: connected ? "qa-agent" : null, error: null });
  await page.route("**/api/agent/kakaotalk**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/chats")) {
      reads++;
      return route.fulfill({ json: { chats: [{ id: "123456789", name: "QA private chat", type: "OM" }] } });
    }
    if (path.endsWith("/connect")) {
      requests.push(route.request().postDataJSON());
      if (refuse) return route.fulfill({ status: 409, json: { error: "Authentication expired" } });
      connected = true;
    }
    if (path.endsWith("/disconnect")) connected = false;
    return route.fulfill({ json: state() });
  });
  await page.goto("/#settings");
  const row = page.locator(".settings-row").filter({ has: page.getByRole("heading", { name: "Use the agent from KakaoTalk", exact: true }) });
  await expect(row.getByTestId("kakaotalk-status")).toHaveText("Disconnected");
  expect(reads).toBe(0);
  await row.getByRole("button", { name: "Load chats", exact: true }).click();
  await row.getByLabel("Chat to connect", { exact: true }).selectOption("123456789");
  await row.getByRole("button", { name: "Connect selected chat", exact: true }).click();
  await expect(row.getByRole("alert")).toBeVisible();
  await expect(row.getByRole("button", { name: "Disconnect", exact: true })).toHaveCount(0);
  refuse = false;
  await row.getByRole("button", { name: "Connect selected chat", exact: true }).click();
  await expect(row.getByTestId("kakaotalk-status")).toHaveText("Connected");
  expect(requests).toEqual([{ chatId: "123456789" }, { chatId: "123456789" }]);
  await row.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(row.getByTestId("kakaotalk-status")).toHaveText("Disconnected");
});

test("KakaoTalk setup stays readable on desktop and phone in both themes without pretending to be connected", async ({ page }, info) => {
  await page.route("**/api/agent/kakaotalk", route => route.fulfill({ json: {
    status: "not-installed", enabled: false, chatId: null, sessionId: null, error: null,
  } }));
  await page.addInitScript(() => localStorage.setItem("imggen2.locale", "ko"));
  for (const theme of ["light", "dark"]) for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#settings");
    await page.getByRole("combobox", { name: "테마", exact: true }).selectOption(theme);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const row = page.locator(".settings-row").filter({ has: page.getByRole("heading", { name: "카카오톡으로 에이전트 사용", exact: true }) });
    await expect(row.getByTestId("kakaotalk-status")).toHaveText("연결 도구 필요");
    await expect(row.getByRole("button", { name: "선택한 방 연결", exact: true })).toHaveCount(0);
    await row.scrollIntoViewIfNeeded();
    expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`kakaotalk-${theme}-${width}.png`) });
  }
});

test("the settings tabs jump to their blocks, follow the reader down the page, and a browser session has no external AI tools tab", async ({ page }) => {
  const tab = (id: string) => page.getByTestId(`settings-tab-${id}`);
  const content = page.locator(".settings-content");
  for (const viewport of [{ width: 1280, height: 800, touch: 32 }, { width: 375, height: 812, touch: 44 }]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/#settings");
    await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
    await expect(tab("account")).toHaveAttribute("aria-current", "true");
    await expect(tab("external")).toHaveCount(0);
    expect((await tab("credits").boundingBox())?.height).toBeGreaterThanOrEqual(viewport.touch);
    // The credit plan is on the first screen, right under the image accounts.
    const title = await page.locator("#settings-account-plan-title").boundingBox();
    if (viewport.width >= 1280) expect(title!.y + title!.height).toBeLessThan(viewport.height);
    for (const [id, anchor] of [["credits", "#settings-account-plan"], ["defaults", "#providers"], ["app", "#workspace"], ["account", "#settings-account-connections"]] as const) {
      await tab(id).click();
      await expect(tab(id)).toHaveAttribute("aria-current", "true");
      const offset = await page.evaluate((selector) => {
        const root = document.querySelector(".settings-content")!, target = document.querySelector(selector)!;
        return target.getBoundingClientRect().top - root.getBoundingClientRect().top;
      }, anchor);
      expect(offset).toBeLessThan(80);
    }
    // Reading down the page moves the current tab: the observer, not a click.
    await content.evaluate((root) => {
      const gap = root.querySelector("#providers")!.getBoundingClientRect().top - root.getBoundingClientRect().top;
      root.scrollTo({ top: root.scrollTop + gap });
    });
    await expect(tab("defaults")).toHaveAttribute("aria-current", "true");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});

test("settings keyboard: the tab bar follows the close button in the focus order, and Escape on a tab closes the settings", async ({ page }) => {
  await page.goto("/#settings");
  await page.locator(".settings-close").focus();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest(".settings-tabbar")))).toBe(true);
  await page.getByTestId("settings-tab-credits").focus();
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-workspace")).toHaveCount(0);
});
