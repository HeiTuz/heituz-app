import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";

// A stand-in for the person's own HeiTuz app server on loopback, for the end-to-end dry run of the live matrix only.
// Unlike fakeLiveServer.ts (rows steer it with a test tag), this one answers the way the app does from the request body alone:
// the P0 guards refuse with their codes, an image request is accepted and "renders" a solid PNG of the requested size times 1.225
// (the GPT lane factor of 2.2), and one size can be told to fail with a 502 to stand in for an unknown outcome.
// It has no `probe` field in /api/health and no echo in the job meta: the executor must work against such a server.
export const LANE_FACTOR = 1.225;
export interface FakeAppOptions { brokenSize?: string }
export interface AppCall { method: string; path: string; body: Record<string, any> }

const readBody = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
};

export const FAKE_GPT_REF_CAP = 16;
export const FAKE_GROK_REF_CAP = 5;

/** The refusal code an app guard gives to a body, or null when the app would take it. */
export function guardCode(path: string, body: Record<string, any>): string | null {
  if (path === "/api/video/generate") {
    if (body.aspectRatio === "21:9") return "INVALID_VIDEO_ASPECT_RATIO";
    return body.duration === 16 ? "INVALID_VIDEO_DURATION" : null;
  }
  if (body.backgroundPreset === "transparent" && body.format === "jpeg") return "TRANSPARENT_FORMAT_CONFLICT";
  if (body.backgroundPreset === "transparent" && body.provider === "grok") return "TRANSPARENT_PROVIDER_UNSUPPORTED";
  const refs = (body.references ?? []).length;
  if (body.provider === "grok" && refs > FAKE_GROK_REF_CAP) return "GROK_REF_TOO_MANY";
  if (refs > FAKE_GPT_REF_CAP) return "REF_TOO_MANY";
  return null;
}

export async function startFakeApp(options: FakeAppOptions = {}) {
  const calls: AppCall[] = [];
  const files = new Map<string, Buffer>();
  const terminal: Record<string, unknown>[] = [];
  const server: Server = createServer(async (req, res) => {
    const path = (req.url ?? "").split("?")[0]!;
    const body = req.method === "GET" ? {} : await readBody(req);
    const reply = (status: number, data: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    calls.push({ method: req.method ?? "GET", path, body });
    if (path === "/api/health") return reply(200, { ok: true, app: "imggen2", liveCheck: true, runtime: { oauth: { mode: "native" } } });
    if (path === "/api/oauth/status" || path === "/api/grok/status") return reply(200, { status: "ready", auth: { loggedIn: true, health: "healthy" } });
    if (path === "/api/capabilities") return reply(200, { defaultReferenceLimit: FAKE_GPT_REF_CAP, valid: { videoModels: { referenceAudio: { knownPresets: ["ara", "eve", "leo", "rex"] } } } });
    if (path === "/api/inflight") return reply(200, { jobs: [], terminalJobs: terminal });
    if (path.startsWith("/generated/")) {
      const file = files.get(decodeURIComponent(path.slice("/generated/".length)));
      if (!file) return reply(404, {});
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      return res.end(file);
    }
    if (req.method !== "POST") return reply(404, {});
    const code = guardCode(path, body);
    if (code) return reply(400, { code });
    if (body.size === options.brokenSize) { res.writeHead(502); return res.end("bad gateway"); }
    const [w, h] = String(body.size).split("x").map(Number);
    const name = `${body.requestId}.png`;
    files.set(name, await sharp({ create: { width: Math.round(w! * LANE_FACTOR), height: Math.round(h! * LANE_FACTOR), channels: 3, background: { r: 200, g: 200, b: 200 } } }).png().toBuffer());
    terminal.push({ requestId: body.requestId, kind: "image", status: "completed", phase: "done", durationMs: 1, meta: { filenames: [name], imageCount: 1 } });
    return reply(202, { requestId: body.requestId });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    posts: () => calls.filter((call) => call.method === "POST"),
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
