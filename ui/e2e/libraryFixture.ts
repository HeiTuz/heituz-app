import { deflateSync } from "node:zlib";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}

/** A solid-colour PNG of the given size; the fixture gives each result its own colour so a screenshot shows which one is up. */
export function solidPng(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export const colourOf = (i: number): [number, number, number] => [(i * 53) % 200 + 40, (i * 91) % 200 + 40, (i * 37) % 200 + 40];

/**
 * The library opens on its grid; the header's "보기" switch brings up the viewer on the selected item (the first one when none
 * is). The switch keeps the keyboard focus it was pressed with, so this hands the keyboard to the picture the way a double click does.
 */
export async function showViewer(page: Page): Promise<void> {
  await page.getByRole("button", { name: "뷰어", exact: true }).click();
  await expect(page.locator("#library-viewer")).toBeVisible();
  await page.locator("#library-viewer").focus();
}

/** What the library's fixture served and what the page asked the server to start. */
export interface LibraryFixture {
  /** Every thumbnail the page fetched. */
  readonly thumbnails: string[];
  /** Any request that would start a generation, an edit or a run. */
  readonly generations: string[];
}

/**
 * Serves `count` saved results, newest first (`lib-0.png` is the newest), each with a thumbnail of its own, and records the
 * thumbnails the page fetched and any request that would start a generation (which it refuses). `videos` are the indexes served
 * as clips (`lib-<i>.mp4`, no thumbnail). The by-session list holds the first `sessionSize` results in one session and the rest loose.
 * `pixels` gives an image result the width and height its sidecar would record (the requested size stays 1024x1024).
 */
export async function serveLibraryResults(
  page: Page, count: number,
  options: { videos?: readonly number[]; sessionSize?: number; pixels?: (index: number) => { width: number; height: number } | null } = {},
): Promise<LibraryFixture> {
  const fixture: LibraryFixture = { thumbnails: [], generations: [] };
  const now = Date.now();
  const items = Array.from({ length: count }, (_, i) => options.videos?.includes(i)
    ? { filename: `lib-${i}.mp4`, url: `/generated/lib-${i}.mp4`, mediaType: "video", prompt: `라이브러리 영상 ${i}`, userPrompt: `라이브러리 영상 ${i}`,
      provider: "grok", model: "grok-imagine-video", size: "1024x1024", createdAt: now - i * 60_000 }
    : { filename: `lib-${i}.png`, url: `/generated/lib-${i}.png`, thumb: `/generated/thumb-lib-${i}.png`,
      prompt: `라이브러리 결과 ${i}`, userPrompt: `라이브러리 결과 ${i}`, provider: "oauth", model: "gpt-6-luna",
      size: "1024x1024", createdAt: now - i * 60_000, ...options.pixels?.(i) });
  const sessionSize = options.sessionSize ?? 0;
  await page.route("**/api/history?*", route => route.fulfill({ json: route.request().url().includes("groupBy=session")
    ? { sessions: [{ sessionId: "session-one", title: "첫 세션", label: null, items: items.slice(0, sessionSize), lastUsedAt: now }],
      loose: items.slice(sessionSize), total: count, nextCursor: null }
    : { items } }));
  await page.route("**/generated/*.mp4", route => route.fulfill({ contentType: "video/mp4", body: Buffer.alloc(0) }));
  await page.route("**/generated/*.png", route => {
    const url = route.request().url();
    const thumb = /thumb-lib-/.test(url);
    if (thumb) fixture.thumbnails.push(url);
    const index = Number(/lib-(\d+)\.png/.exec(url)?.[1] ?? 0);
    return route.fulfill({ contentType: "image/png", body: thumb ? solidPng(256, 256, colourOf(index)) : solidPng(640, 480, colourOf(index)) });
  });
  await page.route("**/api/**", route => {
    const request = route.request();
    if (request.method() === "POST" && /\/(generate|edit|mpw\/prepare|runs)(?:$|[/?])/.test(request.url())) {
      fixture.generations.push(request.url());
      return route.fulfill({ status: 400, json: { error: "Unexpected generation" } });
    }
    return route.fallback();
  });
  return fixture;
}

/**
 * Serves `count` saved assets (`자산 0`, `자산 1`, ... as images under `assets/`) with no folders and no tags, and refuses any
 * request that would start a generation. Returns the generation requests the page made.
 */
export async function serveLibraryAssets(page: Page, count: number): Promise<string[]> {
  const generations: string[] = [];
  const assets = Array.from({ length: count }, (_, i) => ({
    id: `asset-${i}`, kind: "image", name: `자산 ${i}`, filePath: `assets/as-${i}.png`, folderId: null, notes: null,
    metadata: { prompt: `자산 프롬프트 ${i}` }, tags: [], createdAt: Date.now() - i * 1000, updatedAt: Date.now() - i * 1000,
  }));
  await page.route(/\/api\/assets(?:\?.*)?$/, route => route.request().method() === "GET"
    ? route.fulfill({ json: { assets, nextCursor: null } }) : route.fallback());
  await page.route("**/api/assets/folders", route => route.fulfill({ json: { folders: [] } }));
  await page.route("**/api/assets/tags", route => route.fulfill({ json: { tags: [] } }));
  await page.route("**/generated/assets/*.png", route => {
    const index = Number(/as-(\d+)\.png/.exec(route.request().url())?.[1] ?? 0);
    return route.fulfill({ contentType: "image/png", body: solidPng(320, 320, colourOf(index + 20)) });
  });
  await page.route("**/api/**", route => {
    const request = route.request();
    if (request.method() === "POST" && /\/(generate|edit|mpw\/prepare|runs)(?:$|[/?])/.test(request.url())) {
      generations.push(request.url());
      return route.fulfill({ status: 400, json: { error: "Unexpected generation" } });
    }
    return route.fallback();
  });
  return generations;
}

/** Presses at the centre of `target` with a finger and does not lift; the returned function lifts it. Real touch events, so the browser times the hold. */
export async function holdFinger(page: Page, target: Locator): Promise<() => Promise<unknown>> {
  const cdp = await page.context().newCDPSession(page);
  const box = (await target.boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  return () => cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** Saves a named screenshot into `IMGGEN2_SHOTS_DIR` when a run sets it (the captures kept under ~/results); otherwise does nothing. */
export async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.IMGGEN2_SHOTS_DIR;
  if (dir) await page.screenshot({ path: join(dir, name) });
}
