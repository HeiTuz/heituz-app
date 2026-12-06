import { test, expect, type Page } from "@playwright/test";
import { colourOf, showViewer, solidPng } from "./libraryFixture";
import { E2E_ORIGIN } from "./_origin";

/**
 * What the library says when the list is short of results: results the server gained after the page booted (an import, another
 * window), a filter or range that leaves nothing. Imported results carry no
 * session and no prompt, so they are the ones a session range or a text filter drops.
 */

test.beforeEach(async ({ page }) => {
  // Never connect to providers, and use fresh browser preferences for each test.
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== E2E_ORIGIN) return route.abort();
    return route.continue();
  });
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  const health = await page.request.get("/api/health");
  expect((await health.json()).offlinePreview).toBe(true);
});

const positionText = (page: Page) => page.locator(".library-strip__position");
const meta = (page: Page) => page.locator(".library-stage__meta");
const viewer = (page: Page) => page.locator("#library-viewer");
const panel = (page: Page) => page.locator("#library-panel");
const tiles = (page: Page) => page.locator(".gallery__tile");

function importedEntries(count: number) {
  const now = Date.now();
  return Array.from({ length: count }, (_, i) => ({
    filename: `imported-${i}.png`, url: `/generated/imported-${i}.png`, thumb: null, mediaType: "image", createdAt: now - i * 1000,
    prompt: null, userPrompt: null, kind: "imported", sessionId: null, provider: "oauth", format: "png", isFavorite: false,
  }));
}

/** Serves the history from `list()` as it is when asked. A request scoped to one session gets nothing: imports have no session. */
async function serveHistory(page: Page, list: () => object[], grouped: () => object[] = list) {
  await page.route("**/api/history?*", route => {
    const url = new URL(route.request().url());
    const all = list() as Array<{ createdAt: number }>;
    if (url.searchParams.get("groupBy") === "session") {
      const loose = url.searchParams.has("sessionId") ? [] : grouped();
      return route.fulfill({ json: { sessions: [], loose, total: loose.length, nextCursor: null } });
    }
    const since = Number(url.searchParams.get("since") ?? 0);
    return route.fulfill({ json: { items: all.filter(item => item.createdAt > since) } });
  });
  await page.route("**/generated/*.png", route => {
    const index = Number(/imported-(\d+)/.exec(route.request().url())?.[1] ?? 0);
    return route.fulfill({ contentType: "image/png", body: solidPng(320, 320, colourOf(index)) });
  });
}

test("results the server gained after the page booted show when the library opens", async ({ page }) => {
  let served: object[] = [];
  await serveHistory(page, () => served);
  const booted = page.waitForResponse(response => response.url().includes("/api/history?"));
  await page.goto("/");
  await booted;
  // The in-flight poller merges new results by itself for a few ticks after boot; the library must not depend on it.
  await page.waitForFunction(() => !(window as unknown as { __imggen2InflightTimer?: number }).__imggen2InflightTimer);
  served = importedEntries(8);
  await page.getByRole("button", { name: "라이브러리" }).first().click();
  await expect(tiles(page), "the grid it opens on has all eight").toHaveCount(8);
  await showViewer(page);
  await expect(positionText(page)).toHaveText("1 / 8");
  await expect(page.locator(".library-strip__thumb")).toHaveCount(8);
  await expect(page.locator(".library-strip__thumb.is-current")).toHaveCount(1);
  await expect(meta(page)).toContainText("8");
});

test("with nothing made yet the library says so and offers the way to the create screen", async ({ page }) => {
  await serveHistory(page, () => []);
  await page.goto("/#library");
  await expect(panel(page)).toContainText("아직 생성된 이미지가 없습니다");
  await panel(page).getByRole("button", { name: "만들기", exact: true }).click();
  await expect(page).toHaveURL(/#create$/);
  await expect(page.locator(".create-workspace")).toBeVisible();
});

test("a filter that leaves nothing says so, keeps the count honest and offers the way back", async ({ page }) => {
  await serveHistory(page, () => importedEntries(3));
  await page.goto("/#library");
  await expect(tiles(page)).toHaveCount(3);
  await expect(meta(page)).toHaveText("전체 3장");
  await page.getByLabel("즐겨찾기 필터").selectOption({ label: "즐겨찾기" });
  await expect(panel(page), "the grid says it too").toContainText("즐겨찾기한 이미지가 없습니다");
  await panel(page).getByRole("button", { name: "필터 초기화" }).click();
  await expect(tiles(page)).toHaveCount(3);
  await showViewer(page);
  await expect(positionText(page)).toHaveText("1 / 3");
  await page.getByLabel("즐겨찾기 필터").selectOption({ label: "즐겨찾기" });
  await expect(viewer(page)).toContainText("즐겨찾기한 이미지가 없습니다");
  await expect(meta(page)).toHaveText("필터 결과 0장 / 전체 3장");
  await viewer(page).getByRole("button", { name: "필터 초기화" }).click();
  await expect(positionText(page)).toHaveText("1 / 3");
  await expect(meta(page)).toHaveText("전체 3장");
  await page.getByLabel("프롬프트나 파일명을 검색").fill("없는말");
  await expect(viewer(page)).toContainText("이 필터에 맞는 이미지가 없습니다");
  await expect(viewer(page)).not.toContainText("아직 생성된 이미지가 없습니다");
  await viewer(page).getByRole("button", { name: "필터 초기화" }).click();
  await expect(page.getByLabel("프롬프트나 파일명을 검색")).toHaveValue("");
  await expect(positionText(page)).toHaveText("1 / 3");
});

test("a range that hides every result says so and one press shows them", async ({ page }) => {
  // The newest result belongs to a session, which makes it "the current session"; its results are all hidden from the list
  // (canvas versions, say), so the server has nothing to give for that range.
  const entries = importedEntries(3).map((entry, i) => i === 0 ? { ...entry, sessionId: "session-one", kind: "generate" } : entry);
  await serveHistory(page, () => entries);
  await page.goto("/#library");
  await expect(tiles(page)).toHaveCount(3);
  await showViewer(page);
  await expect(positionText(page)).toHaveText("1 / 3");
  await page.getByLabel("정렬 기준").selectOption({ label: "세션" });
  await expect(viewer(page)).toContainText("이번 세션에는 아직 이미지가 없습니다");
  await expect(viewer(page)).not.toContainText("아직 생성된 이미지가 없습니다");
  await expect(meta(page)).toHaveText("현재 세션 0장");
  await viewer(page).getByRole("button", { name: "전체 이미지" }).click();
  await expect(positionText(page)).toHaveText("1 / 3");
  await expect(meta(page)).toHaveText("전체 3장");
});

test("a text filter typed in the date view is not claimed by the session view, which ignores it", async ({ page }) => {
  // The search box is off in the session view, so what was typed there before neither narrows the list nor names the header or
  // the empty text. The session list is longer than the history the app holds, so "all" is the session list's own count.
  const entries = importedEntries(3).map((entry, i) => i === 0 ? { ...entry, sessionId: "session-one", kind: "generate" } : entry);
  const sessionList = [...entries, ...importedEntries(5).map((entry, i) => ({ ...entry, filename: `older-${i}.png`, url: `/generated/older-${i}.png`, createdAt: entry.createdAt - 60_000 }))];
  await serveHistory(page, () => entries, () => sessionList);
  await page.goto("/#library");
  await expect(tiles(page)).toHaveCount(3);
  await showViewer(page);
  await expect(positionText(page)).toHaveText("1 / 3");
  await page.getByLabel("프롬프트나 파일명을 검색").fill("없는말");
  await expect(viewer(page)).toContainText("이 필터에 맞는 이미지가 없습니다");
  await page.getByLabel("정렬 기준").selectOption({ label: "세션" });
  await expect(viewer(page)).toContainText("이번 세션에는 아직 이미지가 없습니다");
  await expect(viewer(page)).not.toContainText("이 필터에 맞는 이미지가 없습니다");
  await expect(meta(page)).toHaveText("현재 세션 0장");
  await viewer(page).getByRole("button", { name: "전체 이미지" }).click();
  await expect(positionText(page)).toHaveText("1 / 8");
  await expect(meta(page)).toHaveText("전체 8장");
  await page.getByLabel("즐겨찾기 필터").selectOption({ label: "즐겨찾기" });
  await expect(meta(page)).toHaveText("필터 결과 0장 / 전체 8장");
  await expect(viewer(page).getByRole("button", { name: "필터 초기화" })).toBeVisible();
});

test("the range choice is there for the by-session list and not for the date list, which it would not change", async ({ page }) => {
  await serveHistory(page, () => importedEntries(3));
  await page.goto("/#library");
  await expect(tiles(page)).toHaveCount(3);
  await showViewer(page);
  await expect(positionText(page)).toHaveText("1 / 3");
  await expect(page.getByLabel("정렬 기준")).toBeVisible();
  await expect(page.getByLabel("라이브러리 범위")).toHaveCount(0);
  await page.getByLabel("정렬 기준").selectOption({ label: "세션" });
  await expect(page.getByLabel("라이브러리 범위")).toBeVisible();
  await page.getByLabel("정렬 기준").selectOption({ label: "날짜" });
  await expect(page.getByLabel("라이브러리 범위")).toHaveCount(0);
  await expect(positionText(page)).toHaveText("1 / 3");
});
