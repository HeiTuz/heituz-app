import { test, expect, type Page, type Route } from "@playwright/test";
import { colourOf, serveLibraryResults, solidPng } from "./libraryFixture";
import { E2E_ORIGIN } from "./_origin";
import { serveImageAccounts } from "./fixtures/flow";

/**
 * Home's style presets from the feed, the presets screen (#presets) and "create with this style". The server of the studio suite
 * has no feed, so the feed routes are answered by the page (`serveFeed`); the real route is checked once, against the offline
 * preview itself. Nothing here may send a generation: every POST under /api is recorded and must stay empty.
 */

/** What starting a generation looks like on the wire (the same list as studio-home.spec.ts): a run, a classic generate or edit, MPW preparation, a login. */
const NO_SUBMIT = /\/(?:generate|edit|login)(?:$|[/?])|\/api\/runs(?!\/[^/]+\/reconcile(?:$|\?))(?:$|[/?])|\/mpw\/prepare/;

const FAMILIES = ["coastal vacation portrait", "rear-flash night snap", "nostalgic digicam editorial", "travel film portrait"];
const ASPECTS = ["4:5", "1:1", "3:4", "3:2"];

interface FakePreset {
  id: string; title: string; family: string; date: string; slot: string; publishedAt: string; cover: string; images: string[];
  prompt: string; aspect: string | null; modelLabel: string; source: { kind: "threads"; permalink?: string };
  /** The ratio of the picture files themselves, when it is not the preset's (the file is the truth the details dialog shows). */
  fileAspect?: string;
}

/** A picture of the given ratio: an SVG with that width and height, served under the thumbnail's address (the browser reads its natural size from it). */
function pictureOf(aspect: string | null): Buffer {
  const [w, h] = (aspect ?? "4:5").split(":").map(Number) as [number, number];
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w * 40}" height="${h * 40}"><rect width="100%" height="100%" fill="#8aa"/><circle cx="50%" cy="50%" r="${Math.min(w, h) * 12}" fill="#fff"/></svg>`);
}

/** Thirty presets, newest first: `n` 30 is the newest. */
function fakeFeed(count = 30): FakePreset[] {
  return Array.from({ length: count }, (_, index) => {
    const n = count - index;
    const day = String(((n - 1) % 28) + 1).padStart(2, "0");
    const images = [1, 2, 3, 4].map((k) => `/api/presets/feed/thumb/${String(n).padStart(8, "0")}${String(k).repeat(8)}.webp`);
    return {
      id: `2026-10-${day}-p${n}`, title: `프리셋 ${n}번 ${FAMILIES[n % 4]!.split(" ")[0]}`, family: FAMILIES[n % 4]!, date: `2026-10-${day}`, slot: n % 2 ? "lunch" : "dinner",
      publishedAt: `2026-10-${day}T03:00:00.000Z`, cover: images[0]!, images,
      prompt: `Photograph number ${n} with a unique-word-${n} look.\n\nSecond paragraph about light ${n}.`,
      aspect: ASPECTS[n % 4]!, modelLabel: "Test Model", source: { kind: "threads", permalink: `https://www.threads.com/@someone/post/p${n}` },
    };
  });
}

/** Answers GET /api/presets/feed like the server does: newest first, `limit`, `cursor`, `family`, `q`, families of the whole feed. */
async function serveFeed(page: Page, presets: FakePreset[], posts: string[]): Promise<void> {
  page.on("request", (request) => { if (request.method() === "POST" && NO_SUBMIT.test(request.url())) posts.push(request.url()); });
  await page.route("**/api/presets/feed?*", (route) => answer(route, presets));
  await page.route("**/api/presets/feed", (route) => answer(route, presets));
  // Registered last, so it is asked first: its address would also match the list's pattern.
  const aspectOf = new Map<string, string | null>();
  for (const preset of presets) for (const image of [preset.cover, ...preset.images]) aspectOf.set(image, preset.fileAspect ?? preset.aspect);
  await page.route("**/api/presets/feed/thumb/*", (route) => route.fulfill({ contentType: "image/svg+xml", body: pictureOf(aspectOf.get(new URL(route.request().url()).pathname) ?? null) }));
}

async function answer(route: Route, presets: FakePreset[]) {
  const url = new URL(route.request().url());
  const limit = Number(url.searchParams.get("limit") ?? 24);
  const family = url.searchParams.get("family");
  const words = (url.searchParams.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const found = presets.filter((preset) => (!family || preset.family === family)
    && words.every((word) => `${preset.title}\n${preset.family}\n${preset.prompt}`.toLowerCase().includes(word)));
  const start = Number(Buffer.from(url.searchParams.get("cursor") ?? "", "base64url").toString("utf8") || 0);
  const page = found.slice(start, start + limit);
  const counts = new Map<string, number>();
  for (const preset of presets) counts.set(preset.family, (counts.get(preset.family) ?? 0) + 1);
  await route.fulfill({ json: {
    ok: true, status: presets.length ? "ready" : "none", feedVersion: presets.length ? "0123456789abcdef" : null, generatedAt: presets[0]?.publishedAt ?? null,
    total: found.length, families: [...counts].map(([name, count]) => ({ family: name, count })), presets: page,
    nextCursor: start + limit < found.length ? Buffer.from(String(start + limit)).toString("base64url") : null,
  } });
}

test.beforeEach(async ({ page }) => {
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

const cards = (page: Page) => page.locator(".home-preset--feed");

/** The number of cards that share the first card's top edge: how many columns the grid has. */
async function columnsOf(page: Page): Promise<number> {
  const tops = await cards(page).evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().top)));
  return tops.filter((top) => top === tops[0]).length;
}

/** Every card's picture is a square cropped around its centre (the files are not squares), whatever the width of the screen. */
async function expectSquareCards(page: Page) {
  const pictures = await cards(page).locator(".home-preset__visual").evaluateAll((nodes) => nodes.map((node) => {
    const box = node.getBoundingClientRect();
    const image = node.querySelector("img")!;
    const shown = image.getBoundingClientRect();
    return { w: box.width, h: box.height, iw: shown.width, ih: shown.height, fit: getComputedStyle(image).objectFit, natural: image.naturalWidth / image.naturalHeight };
  }));
  expect(pictures.length).toBeGreaterThan(0);
  for (const picture of pictures) {
    expect(Math.abs(picture.w - picture.h), "the picture box is square").toBeLessThanOrEqual(1);
    expect(Math.abs(picture.iw - picture.ih), "and so is the image in it").toBeLessThanOrEqual(1);
    expect(picture.fit).toBe("cover");
  }
  expect(pictures.some((picture) => Math.abs(picture.natural - 1) > 0.05), "most files are not squares, so the crop is real").toBe(true);
}

test("the offline preview serves the feed route: no feed there means status none, and only reads are let through", async ({ page }) => {
  const feed = await page.request.get("/api/presets/feed");
  expect(feed.status()).toBe(200);
  expect(await feed.json()).toMatchObject({ ok: true, status: "none", total: 0, presets: [], feedVersion: null });
  expect((await page.request.get("/api/presets/feed/thumb/aaaaaaaaaaaaaaaa.webp")).status()).toBe(404);
  expect((await page.request.get("/api/presets/feed?limit=0")).status()).toBe(400);
  expect((await page.request.post("/api/presets/feed", { data: {} })).status()).toBe(503);
});

test("home shows the eight newest presets of the feed as cards, in four columns on a wide screen and two on a phone", async ({ page }, testInfo) => {
  const posts: string[] = [];
  await serveFeed(page, fakeFeed(), posts);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#home");
  await expect(cards(page)).toHaveCount(8);
  const first = cards(page).first();
  await expect(first).toContainText("프리셋 30번");
  await expect(first.locator(".preset-chip")).toHaveText(FAMILIES[30 % 4]!);
  await expect(first.locator("time")).toHaveAttribute("datetime", /^2026-10-\d\d$/);
  await expect(first.locator("img")).toHaveAttribute("src", /\/api\/presets\/feed\/thumb\//);
  await expect(first).toHaveAccessibleName("프리셋 30번 nostalgic 프리셋 보기");
  expect(await columnsOf(page)).toBe(4);
  await expectSquareCards(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("home-feed-1280.png") });
  await page.setViewportSize({ width: 960, height: 600 });
  expect(await columnsOf(page)).toBeGreaterThanOrEqual(3);
  await expectSquareCards(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await columnsOf(page)).toBe(2);
  await expectSquareCards(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("home-feed-375.png") });
  expect(posts).toEqual([]);
});

test("with no feed home says there is nothing yet; with a feed that cannot be loaded it says so and offers to try again", async ({ page }) => {
  const posts: string[] = [];
  await serveFeed(page, [], posts);
  await page.goto("/#home");
  const styles = page.locator(".home-presets");
  await expect(styles.locator("[role=status]")).toBeVisible();
  await expect(styles).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".home-preset")).toHaveCount(0);
  await expect(styles.locator("[role=alert]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "더보기" })).toHaveCount(0);
  const broken = await page.context().newPage();
  await broken.route("**/api/presets/feed*", (route) => route.fulfill({ status: 500, json: { error: { code: "X", message: "down" } } }));
  await broken.addInitScript(() => { localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1"); localStorage.setItem("imggen2.workSettingsSeen.v1", "1"); });
  await broken.goto("/#home");
  await expect(broken.locator(".home-presets [role=alert]")).toBeVisible();
  await expect(broken.locator(".home-presets [role=alert] button")).toHaveCount(1);
  await expect(broken.locator(".home-preset")).toHaveCount(0);
  await broken.close();
  expect(posts).toEqual([]);
});

test("'more' opens the presets screen: family filter, search, load more, and back to home", async ({ page }) => {
  const posts: string[] = [];
  await serveFeed(page, fakeFeed(), posts);
  await page.goto("/#home");
  await expect(cards(page)).toHaveCount(8);
  await page.getByRole("button", { name: "프리셋 더보기" }).click();
  await expect(page).toHaveURL(/#presets$/);
  await expect(page.locator(".app")).toHaveAttribute("data-ui-mode", "home");
  await expect(page.getByRole("heading", { name: "프리셋", level: 1 })).toBeVisible();
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect(cards(page)).toHaveCount(24);
  await expectSquareCards(page);
  await expect(page.getByText("30개", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "더 보기", exact: true }).click();
  await expect(cards(page)).toHaveCount(30);
  await expect(page.getByRole("button", { name: "더 보기", exact: true })).toHaveCount(0);
  // family filter
  const family = FAMILIES[1]!;
  await page.getByRole("combobox", { name: "계열" }).selectOption(family);
  await expect(cards(page).first().locator(".preset-chip")).toHaveText(family);
  const filtered = await cards(page).count();
  expect(filtered).toBeGreaterThan(0);
  expect(filtered).toBeLessThan(30);
  for (const chip of await cards(page).locator(".preset-chip").allTextContents()) expect(chip).toBe(family);
  // search by words of the prompt, then nothing matches, then clear
  await page.getByRole("combobox", { name: "계열" }).selectOption({ label: "전체" });
  await page.getByRole("searchbox", { name: "프리셋 검색" }).fill("unique-word-17");
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).first()).toContainText("프리셋 17번");
  await page.getByRole("searchbox", { name: "프리셋 검색" }).fill("zzz-nothing");
  await expect(page.getByText("결과 없음")).toBeVisible();
  await page.getByRole("button", { name: "필터 지우기" }).click();
  await expect(cards(page)).toHaveCount(24);
  // back, from the screen and by the rail
  await page.getByRole("button", { name: "홈으로" }).click();
  await expect(page).toHaveURL(/#home$/);
  await expect(page.getByRole("heading", { name: "홈", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "프리셋 더보기" }).click();
  await page.locator(".nav-rail").getByRole("button", { name: "홈", exact: true }).click();
  await expect(page).toHaveURL(/#home$/);
  expect(posts).toEqual([]);
});

test("#presets is an address: a link or a reload opens the screen, and with no feed it says so and lists nothing", async ({ page }) => {
  const posts: string[] = [];
  await serveFeed(page, fakeFeed(), posts);
  await page.goto("/#presets");
  await expect(page.getByRole("heading", { name: "프리셋", level: 1 })).toBeVisible();
  await expect(cards(page)).toHaveCount(24);
  await page.reload();
  await expect(cards(page)).toHaveCount(24);
  await expect(page).toHaveURL(/#presets$/);
  const bare = await page.context().newPage();
  await serveFeed(bare, [], posts);
  await bare.addInitScript(() => { localStorage.setItem("imggen2.locale", "ko"); localStorage.setItem("imggen2.onboardingDismissed", "1"); localStorage.setItem("imggen2.workSettingsSeen.v1", "1"); });
  await bare.goto("/#presets");
  await expect(bare.locator(".preset-screen__state")).toBeVisible();
  await expect(bare.locator(".preset-screen__state button")).toHaveCount(0);
  await expect(bare.locator(".home-preset")).toHaveCount(0);
  await bare.close();
  expect(posts).toEqual([]);
});

test("a card opens the preset in full; 'create with this style' fills the prompt and the ratio and sends nothing", async ({ page }, testInfo) => {
  const posts: string[] = [];
  await serveFeed(page, fakeFeed(), posts);
  await page.goto("/#home");
  await cards(page).first().click();
  await expect(page).toHaveURL(/#presets$/);
  const dialog = page.getByRole("dialog", { name: "프리셋 30번 nostalgic" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".preset-detail__images img")).toHaveCount(4);
  await expect(dialog.getByRole("region", { name: "프롬프트" })).toContainText("Photograph number 30 with a unique-word-30 look.");
  await expect(dialog.getByRole("region", { name: "프롬프트" })).toContainText("Second paragraph about light 30.");
  await expect(dialog).toContainText("3:4");
  await expect(dialog.locator(".preset-detail__meta")).toContainText("원본 모델");
  await expect(dialog.locator(".preset-detail__meta")).toContainText("Test Model");
  await dialog.getByRole("button", { name: "적용 설명", exact: true }).click();
  // The explanation is astryx's tooltip, in the top layer (not inside the dialog's markup): found by role, not by where it sits.
  await expect(page.getByRole("tooltip")).toContainText("GPT로 만들어요 · 원본과 결과가 다를 수 있어요");
  // An open tip is never covered by the dialog that holds its button (info-tip-layer-contract): what is under the middle of the tip is the tip itself.
  const tipOnTop = await page.getByRole("tooltip").evaluate((tip) => {
    const box = tip.getBoundingClientRect();
    return tip.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  });
  expect(tipOnTop).toBe(true);
  // Escape closes the tip first and leaves the dialog open.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  const source = dialog.getByRole("link", { name: "원본 보기" });
  await expect(source).toHaveAttribute("href", "https://www.threads.com/@someone/post/p30");
  await expect(source).toHaveAttribute("target", "_blank");
  await expect(source).toHaveAttribute("rel", /noopener/);
  await page.screenshot({ path: testInfo.outputPath("preset-detail.png") });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/#presets$/);
  await cards(page).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "적용", exact: true }).click();
  await expect(page).toHaveURL(/#create$/);
  await expect(page.getByRole("textbox", { name: /원하는 이미지를 설명/ })).toHaveValue(/^Photograph number 30 with a unique-word-30 look\.\n\nSecond paragraph about light 30\.$/);
  const defaults = await page.evaluate(() => JSON.parse(localStorage.getItem("imggen2.generationDefaults") || "{}"));
  expect(defaults.sizePreset).toBe("1024x1360");
  expect(defaults.presetIds ?? []).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("create-after-apply.png") });
  expect(posts, "choosing a style never sends a request").toEqual([]);
});

/** Each picture of the open details dialog: the box it takes in the dialog and the image's own ratio. */
async function detailPictures(page: Page) {
  return page.getByRole("dialog").locator(".preset-detail__images li").evaluateAll((nodes) => nodes.map((node) => {
    const box = node.getBoundingClientRect();
    const image = node.querySelector("img")!;
    const shown = image.getBoundingClientRect();
    return { x: Math.round(box.x), y: Math.round(box.y), w: box.width, h: box.height, ratio: box.width / box.height, natural: image.naturalWidth / image.naturalHeight,
      fit: getComputedStyle(image).objectFit, shownRatio: shown.width / shown.height, right: box.right, left: box.left };
  }));
}
const detailLoaded = (page: Page) => expect.poll(() => page.getByRole("dialog").locator(".preset-detail__images img").evaluateAll(
  (images) => images.length === 4 && images.every((image) => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);

test("the details dialog shows the pictures at their own ratio, uncropped: portrait pictures in one row of equal height, landscape ones two to a row, the file's ratio over the preset's", async ({ page }, testInfo) => {
  const posts: string[] = [];
  const presets = fakeFeed(4); // newest first: 4 is 4:5, 3 is 3:2, 2 is 3:4 on paper, 1 is 1:1
  presets[2]!.fileAspect = "3:2";
  await serveFeed(page, presets, posts);
  // The details slide in from the side (desktop) or up from the bottom (phone): the boxes are measured once they are in place.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#presets");
  await expect(cards(page)).toHaveCount(4);
  const dialog = page.getByRole("dialog");
  const open = async (index: number) => {
    await cards(page).nth(index).click();
    await expect(dialog).toBeVisible();
    await detailLoaded(page);
    // The drawer slides in: the boxes are read once every animation of the page has ended.
    await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished)));
  };
  const close = async () => { await page.keyboard.press("Escape"); await expect(dialog).toBeHidden(); };

  // 4:5: one row, four pictures of the same height, each box has the file's ratio.
  await open(0);
  let pictures = await detailPictures(page);
  expect(pictures).toHaveLength(4);
  for (const picture of pictures) {
    expect(picture.ratio).toBeCloseTo(0.8, 1);
    expect(picture.natural).toBeCloseTo(0.8, 2);
    expect(picture.shownRatio).toBeCloseTo(picture.natural, 1);
    expect(picture.fit).toBe("contain");
    expect(picture.y).toBe(pictures[0]!.y);
    expect(Math.abs(picture.h - pictures[0]!.h)).toBeLessThanOrEqual(1);
  }
  const dialogBox = (await dialog.boundingBox())!;
  expect(pictures[3]!.right).toBeLessThanOrEqual(dialogBox.x + dialogBox.width);
  await page.screenshot({ path: testInfo.outputPath("detail-portrait-1280.png") });
  await close();

  // 3:2: landscape pictures are large enough to read two to a row.
  await open(1);
  pictures = await detailPictures(page);
  for (const picture of pictures) expect(picture.ratio).toBeCloseTo(1.5, 1);
  expect(new Set(pictures.map((picture) => picture.y)).size).toBe(2);
  expect(pictures[0]!.w).toBeGreaterThan(250); // two across in the drawer
  await page.screenshot({ path: testInfo.outputPath("detail-landscape-1280.png") });
  await close();

  // The preset says 3:4 but its files are 3:2: the files win, as soon as they have loaded.
  await open(2);
  await expect.poll(async () => (await detailPictures(page))[0]!.ratio).toBeCloseTo(1.5, 1);
  await close();

  // A phone: one row that scrolls sideways, every picture still at its own ratio.
  await page.setViewportSize({ width: 375, height: 812 });
  await open(0);
  pictures = await detailPictures(page);
  expect(new Set(pictures.map((picture) => picture.y)).size).toBe(1);
  for (const picture of pictures) { expect(picture.ratio).toBeCloseTo(0.8, 1); expect(picture.fit).toBe("contain"); }
  expect(pictures[0]!.left).toBeGreaterThanOrEqual(0);
  expect(pictures[0]!.right).toBeLessThanOrEqual(375);
  expect(pictures[3]!.right, "the later pictures are reached by swiping").toBeGreaterThan(375);
  const strip = dialog.getByRole("list", { name: "결과 이미지" });
  expect(await strip.evaluate((node) => node.scrollWidth > node.clientWidth && getComputedStyle(node).overflowX === "auto")).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("detail-portrait-375.png") });
  await close();
  expect(posts).toEqual([]);
});

/** The form's model and size as the app keeps them: what the next generation would send. */
const formOf = (page: Page) => page.evaluate(() => {
  const defaults = JSON.parse(localStorage.getItem("imggen2.generationDefaults") || "{}");
  return { provider: defaults.provider, model: localStorage.getItem("imggen2.imageModel"), sizePreset: defaults.sizePreset, customW: defaults.customW, customH: defaults.customH };
});

test("'create with this style' sets the model to GPT (the ChatGPT account lane at its default model), whatever model made the original, and the connect step stays in the generate slot", async ({ page }) => {
  const posts: string[] = [];
  const presets = fakeFeed(3);
  presets[0]!.modelLabel = "Nano Banana 2";
  await serveFeed(page, presets, posts);
  // No account is connected (the offline preview cannot read the key status, which the form would call "could not check").
  await serveImageAccounts(page, "none");
  // The offline preview serves no capability list, and the connect hint is read from it: this is what the server's list says of the GPT lane.
  await page.route("**/api/capabilities/models", (route) => route.fulfill({ json: {
    schema: "imggen2.model-capabilities/1", runtimeLanes: [],
    capabilities: [{ lane: "oauth", model: "gpt-6.1-terra", renderer: null, kind: "image", billing: "subscription", supportsReconcile: false, supportsCancel: false,
      operations: { generate: true, edit: true, mask: true, streaming: false }, referenceLimits: { image: 5, edit: 5, video: 0 }, outputSize: "unverified",
      options: { fields: ["quality", "size", "format", "moderation", "reasoningEffort", "webSearchEnabled"], sizeContract: "unverified-output" } }],
  } }));
  // The form starts on another lane and model.
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.generationDefaults", JSON.stringify({ provider: "grok", sizePreset: "1024x1024" }));
    localStorage.setItem("imggen2.imageModel", "grok-imagine-image-2.0");
  });
  await page.goto("/#presets");
  expect(await formOf(page)).toMatchObject({ provider: "grok", model: "grok-imagine-image-2.0" });
  await cards(page).first().click();
  const dialog = page.getByRole("dialog", { name: /프리셋 3번/ });
  await expect(dialog.locator(".preset-detail__meta")).toContainText("원본 모델");
  await expect(dialog.locator(".preset-detail__meta")).toContainText("Nano Banana 2");
  await dialog.getByRole("button", { name: "적용", exact: true }).click();
  await expect(page).toHaveURL(/#create$/);
  expect(await formOf(page)).toMatchObject({ provider: "oauth", model: "gpt-6.1-terra", sizePreset: "1536x1024" }); // 3:2
  // The model select shows GPT, and an account that is not connected is told so; nothing was sent.
  await expect(page.getByRole("combobox", { name: /모델/ }).first()).toContainText("GPT-6.1 Terra");
  await expect(page.locator("#create-inputs .generate-btn--entry")).toHaveText("계정 연결");
  expect(posts, "choosing a style never sends a request").toEqual([]);
});

test("the ratio of a preset is mapped to a size the GPT lane takes: a listed size within 2%, else the custom size, and 3:1 at the widest", async ({ page }) => {
  const posts: string[] = [];
  const presets = fakeFeed(5);
  presets[0]!.aspect = "16:9"; // listed
  presets[1]!.aspect = "5:4"; // custom, short side 1024
  presets[2]!.aspect = "4:1"; // wider than 3:1: the closest supported ratio
  presets[3]!.aspect = "1:5"; // taller than 1:3
  presets[4]!.aspect = "4:5"; // listed: the form's own 4:5 size, not a custom one
  await serveFeed(page, presets, posts);
  const expected = [
    { sizePreset: "1824x1024" },
    { sizePreset: "custom", customW: 1280, customH: 1024 },
    { sizePreset: "custom", customW: 3072, customH: 1024 },
    { sizePreset: "custom", customW: 1024, customH: 3072 },
    { sizePreset: "1024x1280" },
  ];
  await page.goto("/#presets");
  for (const [index, size] of expected.entries()) {
    if (index > 0) { await page.goto("/#presets"); await expect(cards(page)).toHaveCount(5); }
    await cards(page).nth(index).click();
    await page.getByRole("dialog").getByRole("button", { name: "적용", exact: true }).click();
    if (index > 0) await page.getByRole("dialog", { name: "이 프리셋으로 만들기", exact: true }).getByRole("button", { name: "바꾸기" }).click();
    await expect(page).toHaveURL(/#create$/);
    expect(await formOf(page), `preset ${index}`).toMatchObject({ provider: "oauth", model: "gpt-6.1-terra", ...size });
  }
  expect(posts).toEqual([]);
});

test("a ratio the form does not list becomes a custom size, and a preset without a ratio leaves the size alone", async ({ page }) => {
  const posts: string[] = [];
  const presets = fakeFeed(3);
  presets[0]!.aspect = "5:7";
  presets[1]!.aspect = null;
  await serveFeed(page, presets, posts);
  await page.goto("/#presets");
  await cards(page).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "적용", exact: true }).click();
  const sizeOf = () => page.evaluate(() => { const d = JSON.parse(localStorage.getItem("imggen2.generationDefaults") || "{}"); return { sizePreset: d.sizePreset, customW: d.customW, customH: d.customH }; });
  const custom = await sizeOf();
  expect(custom).toEqual({ sizePreset: "custom", customW: 1024, customH: 1440 });
  await page.goto("/#presets");
  await cards(page).nth(1).click();
  await expect(page.getByRole("dialog").getByText("비율", { exact: true })).toHaveCount(0);
  await page.getByRole("dialog").getByRole("button", { name: "적용", exact: true }).click();
  // The first style's prompt is in the form now, so this one asks before it replaces it.
  await page.getByRole("dialog", { name: "이 프리셋으로 만들기", exact: true }).getByRole("button", { name: "바꾸기" }).click();
  await expect(page).toHaveURL(/#create$/);
  await expect(page.getByRole("textbox", { name: /원하는 이미지를 설명/ })).toHaveValue(/^Photograph number 2 with/);
  expect(await sizeOf()).toEqual(custom);
  expect(posts).toEqual([]);
});

test("over a draft the user is writing, the style asks before it replaces it; no keeps the draft, yes replaces only the prompt", async ({ page }) => {
  const posts: string[] = [];
  await serveFeed(page, fakeFeed(), posts);
  await page.goto("/#create");
  const prompt = page.getByRole("textbox", { name: /원하는 이미지를 설명/ });
  await prompt.fill("작성 중인 내 프롬프트");
  await page.getByRole("button", { name: "홈", exact: true }).click();
  await cards(page).first().click();
  await page.getByRole("dialog", { name: /프리셋 30번/ }).getByRole("button", { name: "적용", exact: true }).click();
  const ask = page.getByRole("dialog", { name: "이 프리셋으로 만들기", exact: true });
  await expect(ask).toBeVisible();
  await expect(ask).toContainText("작성 중인 프롬프트가 이 프리셋의 프롬프트로 바뀝니다.");
  await expect(ask).toContainText("Photograph number 30");
  await expect(ask).toContainText("GPT-6.1 Terra");
  await ask.getByRole("button", { name: "취소" }).click();
  await expect(ask).toBeHidden();
  await expect(page).toHaveURL(/#presets$/);
  await expect(page.getByRole("dialog", { name: /프리셋 30번/ })).toBeVisible();
  await page.getByRole("dialog", { name: /프리셋 30번/ }).getByRole("button", { name: "적용", exact: true }).click();
  await page.getByRole("dialog", { name: "이 프리셋으로 만들기", exact: true }).getByRole("button", { name: "바꾸기" }).click();
  await expect(page).toHaveURL(/#create$/);
  await expect(prompt).toHaveValue(/^Photograph number 30/);
  expect(posts).toEqual([]);
});

test("on a phone the presets screen and the details fit the width, and the controls are touch sized", async ({ page }, testInfo) => {
  const posts: string[] = [];
  await serveFeed(page, fakeFeed(), posts);
  await page.emulateMedia({ reducedMotion: "reduce" }); // the sheet slides up; the boxes below are measured once it is in place
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/#presets");
  await expect(cards(page)).toHaveCount(24);
  expect(await columnsOf(page)).toBe(2);
  await expectSquareCards(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  for (const target of [page.getByRole("button", { name: "홈으로" }), page.getByRole("searchbox", { name: "프리셋 검색" }),
    page.getByRole("combobox", { name: "계열" })]) {
    expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await page.screenshot({ path: testInfo.outputPath("presets-375.png") });
  await cards(page).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  expect(box.y + box.height).toBeLessThanOrEqual(812);
  for (const button of await dialog.getByRole("button").all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const apply = dialog.getByRole("button", { name: "적용", exact: true });
  await expect(apply).toBeInViewport();
  // Nothing may sit over it: the phone's bottom navigation is a fixed bar above the default modal layer.
  expect(await apply.evaluate((button) => {
    const box = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("preset-detail-375.png") });
  expect(posts).toEqual([]);
});

test("the library shows every thumbnail as a square too, whatever the file's ratio: result grid and viewer strip, on a laptop and a phone", async ({ page }) => {
  await serveLibraryResults(page, 24, { sessionSize: 10 });
  // Small files that are not squares (portrait and landscape alternate): a tile that followed its picture would be as narrow as it.
  const picture = (index: number, seed: number) => index % 2 ? solidPng(120, 180, colourOf(index + seed)) : solidPng(180, 120, colourOf(index + seed));
  await page.route("**/generated/thumb-lib-*.png", (route) => route.fulfill({ contentType: "image/png", body: picture(Number(/lib-(\d+)\.png/.exec(route.request().url())?.[1] ?? 0), 0) }));
  const squares = (selector: string) => page.locator(selector).evaluateAll((nodes) => nodes.slice(0, 12).map((node) => { const box = node.getBoundingClientRect(); return { w: Math.round(box.width), h: Math.round(box.height) }; }));
  for (const [width, height] of [[1280, 800], [375, 812]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/#library");
    await expect(page.locator(".gallery__tile").first()).toBeVisible();
    await expect.poll(() => page.locator(".gallery__tile img").evaluateAll((images) => images.length > 0 && images.every((image) => (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
    const tiles = await squares(".gallery__tile");
    expect(tiles.length).toBeGreaterThan(6);
    for (const tile of tiles) expect(tile.w, `a result tile at ${width}px`).toBe(tile.h);
    expect(new Set(tiles.map((tile) => tile.w)).size, "one tile size in the grid, not one per picture").toBe(1);
    for (const fit of await page.locator(".gallery__tile img").evaluateAll((images) => images.map((image) => getComputedStyle(image).objectFit))) expect(fit).toBe("cover");
    if (width > 800) await page.locator(".gallery__tile").first().dblclick(); else await page.locator(".gallery__tile").first().click();
    await expect(page.locator(".library-strip__thumb").first()).toBeVisible();
    for (const thumb of await squares(".library-strip__thumb")) expect(thumb.w, `a strip thumbnail at ${width}px`).toBe(thumb.h);
  }
});
