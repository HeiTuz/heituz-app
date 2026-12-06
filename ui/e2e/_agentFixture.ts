import { expect, type Page } from "@playwright/test";
import { E2E_ORIGIN } from "./_origin";

// What the "talk to create" specs share: one stored conversation served from the test, and every write recorded.

export const SESSION = { id: "fixture", title: "패널 검수", imageCount: 0, compacted: false, webSearchEnabled: false, updatedAt: 1, generationSettings: {} };

/** What the stored conversation holds: its turns, the server's queue for it, and its results. Empty unless a test says otherwise. */
export type Stored = {
  turns?: unknown[]; queue?: unknown[]; images?: { id: string }[]; run?: unknown; editTarget?: string;
  /** The server has no conversation at all. */
  empty?: boolean;
  /** A change of the conversation's settings is stored and answered instead of refused. */
  acceptSettings?: boolean;
  /** The server also creates a conversation when asked ("made") and takes a photo for it. */
  acceptCreate?: boolean;
};
const carried = new WeakMap<string[], unknown[]>();
/** What each recorded write carried, in the same order as the list `fixture` returned. */
export const bodiesOf = (writes: string[]): unknown[] => carried.get(writes) ?? [];

const OPTIONS = { provider: "oauth", model: "gpt-6-sol", generationStrategy: "auto", variants: 1, maxAutoVariants: 4 };
export const queued = (id: string, status: string, createdAt: number, more: Record<string, unknown> = {}) => ({
  id, sessionId: "fixture", requestId: `r-${id}`, prompt: id, status, position: 1, resultImageIds: [], createdAt, startedAt: null, finishedAt: null,
  options: OPTIONS, plan: { mode: "single", prompts: [id], requestedVariants: 1, plannedVariants: 1, plannedParallelism: 1, source: "auto-default", reason: "" }, ...more,
});
export const said = (id: string, role: string, createdAt: number, more: Record<string, unknown> = {}) => ({ id, role, text: `${role} ${id}`, status: "complete", createdAt, ...more });

type Served = { settings: Record<string, unknown>; made: { title: string; photos: { id: string }[] } | null };

/** What the server answers with: the stored conversation (unless there is none) and, ahead of it, one created during the test. */
function conversationsOf(stored: Stored, served: Served) {
  const images = [...(stored.empty ? [] : stored.images ?? []), ...(served.made?.photos ?? [])];
  const kept = stored.empty ? [] : [{ ...SESSION, imageCount: (stored.images ?? []).length, generationSettings: served.settings }];
  const made = served.made ? [{ ...SESSION, id: "made", title: served.made.title, imageCount: served.made.photos.length, generationSettings: served.settings }] : [];
  const ids = (list: { id: string }[]) => list.map(image => image.id);
  return {
    allowedTools: [], manifest: null,
    sessions: [...made, ...kept],
    turnsBySession: { ...(stored.empty ? {} : { fixture: stored.turns ?? [] }), ...(served.made ? { made: [] } : {}) },
    imagesById: Object.fromEntries(images.map(image => [image.id, image])),
    imageIdsBySession: { ...(stored.empty ? {} : { fixture: ids(stored.images ?? []) }), ...(served.made ? { made: ids(served.made.photos) } : {}) },
    selectedSessionId: served.made ? "made" : stored.empty ? null : "fixture",
    currentImageId: served.made ? served.made.photos.at(-1)?.id ?? null : stored.editTarget ?? null,
    queueBySession: stored.empty ? {} : { fixture: stored.queue ?? [] }, runSummaryBySession: !stored.empty && stored.run ? { fixture: stored.run } : {},
  };
}

/** Whether the stand-in server takes this write, changing what it serves from then on. */
function taken(stored: Stored, served: Served, method: string, body: { title?: string; generationSettings?: Record<string, unknown>; currentImage?: { id: string } } | null): boolean {
  if (stored.acceptCreate && method === "POST") served.made = { title: body?.title ?? "", photos: [] };
  else if (stored.acceptCreate && method === "PATCH" && body?.currentImage && served.made) served.made.photos.push(body.currentImage);
  else if ((stored.acceptSettings || stored.acceptCreate) && method === "PATCH" && body?.generationSettings) served.settings = { ...served.settings, ...body.generationSettings };
  else return false;
  return true;
}

/** Reads are answered from `stored`. Every other request is recorded, then refused unless the test asked for it to be taken. */
async function serveConversations(page: Page, stored: Stored, writes: string[], bodies: unknown[]): Promise<void> {
  type Routed = Parameters<Parameters<Page["route"]>[1]>[0];
  const served: Served = { settings: {}, made: null };
  const record = (route: Routed) => {
    writes.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    bodies.push(route.request().postDataJSON());
  };
  await page.route("**/api/agent/queue/**", route => { record(route); return route.abort(); });
  await page.route("**/api/agent/sessions**", route => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: conversationsOf(stored, served) });
    record(route);
    const isQueue = new URL(request.url()).pathname.endsWith("/queue");
    if (isQueue || !taken(stored, served, request.method(), request.postDataJSON())) return route.abort();
    return route.fulfill({ json: conversationsOf(stored, served) });
  });
  // A photo picked from the disk becomes a picture in the library first.
  if (stored.acceptCreate) await page.route("**/api/history/import-local", route => route.fulfill({ json: { item: { filename: "photo-drawn-512x512.png", url: "/generated/photo-drawn-512x512.png", createdAt: 1 } } }));
}

/**
 * Opens "talk to create" on one stored conversation, with the ChatGPT account connected or signed out. Every request that
 * is not a read of the conversations is refused and recorded.
 */
export async function fixture(page: Page, account: "ready" | "auth_required" = "ready", stored: Stored = {}): Promise<string[]> {
  const writes: string[] = [];
  const bodies: unknown[] = [];
  carried.set(writes, bodies);
  await page.route("**/*", route => new URL(route.request().url()).origin === E2E_ORIGIN ? route.fallback() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("imggen2.locale", "ko");
    localStorage.setItem("imggen2.onboardingDismissed", "1");
    localStorage.setItem("imggen2.workSettingsSeen.v1", "1");
  });
  await page.route("**/api/oauth/status", route => route.fulfill({ json: { status: account } }));
  // A result named "drawn-<width>x<height>" is a picture of that size; any other file is missing, as before.
  await page.route("**/generated/**", route => {
    const size = /drawn-(\d+)x(\d+)/.exec(route.request().url());
    if (!size) return route.fallback();
    return route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${size[1]}" height="${size[2]}"><rect width="100%" height="100%" fill="#7a9"/></svg>` });
  });
  await serveConversations(page, stored, writes, bodies);
  expect((await (await page.request.get("/api/health")).json()).offlinePreview).toBe(true);
  await page.goto("/#agent");
  await expect(page.locator(".agent-chat")).toBeVisible();
  return writes;
}

export const settingsButton = (page: Page) => page.locator(".agent-chat-header").getByRole("button", { name: "설정 열기" });
export const newConversationButton = (page: Page) => page.locator(".agent-chat-header").getByRole("button", { name: "새 대화", exact: true });

export const drawn = (id: string, width: number, height: number) => ({ id, filename: `${id}-drawn-${width}x${height}.png`, url: `/generated/${id}-drawn-${width}x${height}.png`, prompt: `request ${id}`, createdAt: 1 });
/** Three requests answered with one picture, a tall one and a set of two. */
export const TALK: Stored = {
  images: [drawn("i1", 1024, 1024), drawn("i2", 1024, 1536), drawn("i3", 1024, 1024), drawn("i4", 1024, 1024)],
  turns: [
    said("u1", "user", 100), said("a1", "assistant", 150, { imageIds: ["i1"] }),
    said("u2", "user", 200), said("a2", "assistant", 250, { imageIds: ["i2"] }),
    said("u3", "user", 300), said("a3", "assistant", 350, { imageIds: ["i3", "i4"] }),
  ],
  queue: [
    queued("q1", "succeeded", 100, { startedAt: 101, finishedAt: 151, resultImageIds: ["i1"] }),
    queued("q2", "succeeded", 200, { startedAt: 201, finishedAt: 251, resultImageIds: ["i2"] }),
    queued("q3", "succeeded", 300, { startedAt: 301, finishedAt: 351, resultImageIds: ["i3", "i4"] }),
  ],
  editTarget: "i1",
};
export const PHONE = { width: 375, height: 812 };
export const tabBarTop = async (page: Page) => (await page.locator(".nav-rail--mobile").boundingBox())!.y;
