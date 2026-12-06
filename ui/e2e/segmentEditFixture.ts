import { deflateSync } from "node:zlib";
import { expect, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./_origin";
import { serveLibraryResults } from "./libraryFixture";

/**
 * A made-up picture and made-up cut-outs for the partial edit dialog. Nothing here is a person's photo: the picture is a flat scene of shapes and the
 * cut-outs are ellipses and a frame with a hole, so a screenshot shows what was picked and a test knows where to press. The server is answered by routes.
 */
export const FRAME = { width: 640, height: 480 };
export const SOURCE = "lib-0.png";

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const chunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
};

/** An RGBA PNG whose pixel at (x, y) is `pixel(x, y)`. */
export function rgbaPng(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const at = y * (width * 4 + 1) + 1 + x * 4;
    raw.set(pixel(x, y), at);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export interface Shape { index: number; name: string; x: number; y: number; width: number; height: number; areaRatio?: number; placed: boolean; inside: (u: number, v: number) => boolean }
const ellipse = (u: number, v: number): boolean => (u - 0.5) ** 2 + (v - 0.5) ** 2 <= 0.25;
const WOMAN = { x: 200, y: 60, width: 240, height: 400 };
const womanHas = (px: number, py: number): boolean => ellipse((px - WOMAN.x) / WOMAN.width, (py - WOMAN.y) / WOMAN.height);

/** The cut-outs: a woman, the nose inside her, two ears, the background around her (a frame with a hole), a tree, a bird whose place is unknown and a speck. */
export const SHAPES: Shape[] = [
  { index: 1, name: "woman", ...WOMAN, areaRatio: 0.25, placed: true, inside: ellipse },
  { index: 2, name: "nose", x: 305, y: 190, width: 30, height: 36, areaRatio: 0.0028, placed: true, inside: ellipse },
  { index: 3, name: "ears", x: 188, y: 170, width: 26, height: 50, areaRatio: 0.0034, placed: true, inside: ellipse },
  { index: 4, name: "ears", x: 426, y: 170, width: 26, height: 50, areaRatio: 0.0034, placed: true, inside: ellipse },
  { index: 5, name: "background", x: 0, y: 0, width: 640, height: 480, areaRatio: 0.7, placed: true, inside: (u, v) => !womanHas(u * 640, v * 480) },
  { index: 6, name: "tree", x: 24, y: 170, width: 110, height: 270, areaRatio: 0.07, placed: true, inside: ellipse },
  { index: 7, name: "bird", x: 0, y: 0, width: 60, height: 40, placed: false, inside: ellipse },
  { index: 8, name: "speck", x: 500, y: 40, width: 20, height: 20, areaRatio: 0.001, placed: true, inside: ellipse },
];

export const listItem = (shape: Shape, overrides: Record<string, unknown> = {}) => ({
  index: shape.index, name: shape.name, width: shape.width, height: shape.height, file: `segments/fake/${shape.index}.png`,
  url: `/generated/segments/fake/${shape.index}.png`,
  ...(shape.placed ? { place: { x: shape.x, y: shape.y, method: "exact", score: 1 }, areaRatio: shape.areaRatio } : { place: null }), ...overrides,
});

/** The segments answer with positions. */
export const placedView = (shapes: Shape[] = SHAPES) => ({
  state: "ready", sourceHash: "f".repeat(64), createdAt: "2026-11-13T00:00:00.000Z", frame: FRAME, source: FRAME, placementVersion: 1, items: shapes.map(shape => listItem(shape)),
});

/** The answer of an older cache: the same cut-outs without positions. */
export const oldView = () => ({
  state: "ready", sourceHash: "f".repeat(64), createdAt: "2026-11-13T00:00:00.000Z",
  items: SHAPES.map(shape => ({ index: shape.index, name: shape.name, width: shape.width, height: shape.height, file: `segments/fake/${shape.index}.png`,
    url: `/generated/segments/fake/${shape.index}.png` })),
});

const scenePng = (): Buffer => rgbaPng(FRAME.width, FRAME.height, (x, y) => {
  const sky = 150 + Math.round((y / FRAME.height) * 60);
  if (womanHas(x, y)) return [214, 196, 184, 255];
  if (y > 400) return [112, 124, 104, 255];
  return [sky - 30, sky - 10, sky + 20, 255];
});

const shapePngs = new Map<number, Buffer>();
const shapePng = (shape: Shape): Buffer => {
  const cached = shapePngs.get(shape.index);
  if (cached) return cached;
  const png = rgbaPng(shape.width, shape.height, (x, y) => shape.inside((x + 0.5) / shape.width, (y + 0.5) / shape.height) ? [128, 132, 140, 255] : [0, 0, 0, 0]);
  shapePngs.set(shape.index, png);
  return png;
};

export interface EditCalls { bodies: Array<Record<string, unknown>>; cancels: string[]; locates: number }

/** The page as the dialog needs it: a library of two results, the made-up picture and cut-outs, and the server's answers to `/api/edit`. */
export async function preparePartialEdit(page: Page, width: number, theme: string, options: {
  view?: () => unknown; edit?: (body: Record<string, unknown>) => { status: number; json: unknown } | Promise<{ status: number; json: unknown }>; locate?: () => unknown;
  /** What the two status polls answer (default: both accounts connected). */
  accounts?: { chatgpt?: unknown; grok?: unknown };
  /** The cut-outs of the picture (default: `SHAPES`). */
  shapes?: Shape[];
} = {}): Promise<EditCalls> {
  // The dialog is a Modal that scales in; a point measured on the picture while it does would be a point of nothing when it has settled.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const shapes = options.shapes ?? SHAPES;
  const calls: EditCalls = { bodies: [], cancels: [], locates: 0 };
  await page.route("**/*", route => new URL(route.request().url()).origin === E2E_ORIGIN ? route.fallback() : route.abort());
  await page.addInitScript(({ theme }) => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
    localStorage.setItem("imggen2.themeMode", theme);
  }, { theme });
  await serveLibraryResults(page, 2);
  await page.route("**/generated/lib-0.png", route => route.fulfill({ contentType: "image/png", body: scenePng() }));
  await page.route("**/generated/segments/**", route => {
    const index = Number(/\/(\d+)\.png/.exec(route.request().url())?.[1] ?? 0);
    const shape = shapes.find(entry => entry.index === index);
    return shape ? route.fulfill({ contentType: "image/png", body: shapePng(shape) }) : route.fulfill({ status: 404 });
  });
  await page.route(/\/api\/oauth\/status$/, route => route.fulfill({ json: options.accounts?.chatgpt ?? { status: "ready" } }));
  await page.route(/\/api\/grok\/status$/, route => route.fulfill({ json: options.accounts?.grok ?? { status: "ready" } }));
  await page.route(/\/api\/segments\/locate$/, route => { calls.locates += 1; return route.fulfill({ json: options.locate ? options.locate() : placedView(shapes) }); });
  await page.route(/\/api\/segments(\?.*)?$/, route => route.fulfill({ json: options.view ? options.view() : placedView(shapes) }));
  await page.route(/\/api\/inflight\/[^/?]+$/, route => {
    if (route.request().method() === "DELETE") calls.cancels.push(decodeURIComponent(route.request().url().split("/").pop() ?? ""));
    return route.fulfill({ json: { requestId: "x", active: true, aborted: true } });
  });
  await page.route(/\/api\/edit$/, async route => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    calls.bodies.push(body);
    const answer = options.edit ? await options.edit(body) : { status: 200, json: editAnswer(body) };
    return route.fulfill({ status: answer.status, json: answer.json });
  });
  await page.setViewportSize({ width, height: width < 800 ? 844 : 1000 });
  return calls;
}

/** What the server answers to a successful partial edit: a new library file and what it did with the selection. */
export const editAnswer = (body: Record<string, unknown>) => ({
  image: "/generated/lib-9.png", filename: "lib-9.png", elapsed: "3.2", provider: body.provider, model: "gpt-6-luna", quality: "medium", size: "640x480",
  selection: { mode: "mask", indexes: (body.selection as { indexes: number[] }).indexes, names: ["woman"], editedFraction: 0.27, width: 640, height: 480,
    alignment: { mapping: "fill", score: 0.93, doubtful: false, searched: false } },
});

/** Opens the newest library result in the result screen (from the home screen's recent results), where the segments panel is. */
export async function openResultScreen(page: Page, width: number) {
  await page.goto("/#home");
  // The quick-action overlay of a card covers most of it on a phone; the corner of the card is the card's own button.
  await page.getByRole("button", { name: "최근 결과 열기: 라이브러리 결과 0", exact: true }).click({ position: { x: 4, y: 4 } });
  await expect(page).toHaveURL(/#create$/);
  const panel = page.locator(".segments-panel");
  await expect(panel).toBeVisible();
  if (width < 1180) await panel.getByRole("button", { name: "세그먼트 펼치기", exact: true }).click();
  return panel;
}

/** The dialog has taken the keyboard: the shared modal hook moves the focus inside in the same step that starts listening for Escape and Tab. */
export async function expectDialogFocused(dialog: ReturnType<Page["locator"]>): Promise<void> {
  await expect.poll(() => dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
}

/** Opens the result and the dialog behind the panel's "부분 수정" button. */
export async function openDialog(page: Page, width: number) {
  const panel = await openResultScreen(page, width);
  const open = panel.getByRole("button", { name: "부분 수정", exact: true });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "부분 수정" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".segment-edit__body")).toHaveAttribute("aria-busy", "false");
  await expectDialogFocused(dialog);
  return { open, dialog, stage: dialog.locator(".segment-edit__stage") };
}

/** The page position of a point given as a fraction of the picture. */
export async function pointOn(stage: ReturnType<Page["locator"]>, u: number, v: number): Promise<{ x: number; y: number }> {
  const box = await stage.boundingBox();
  if (!box) throw new Error("the picture is not on screen");
  return { x: box.x + box.width * u, y: box.y + box.height * v };
}
