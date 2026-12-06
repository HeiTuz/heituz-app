import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

// A stand-in for the person's own HeiTuz server on loopback, for the live matrix executor tests only.
// It never talks to anything else: rows say what they want through `body.testTag`, and `scenario` answers per tag.
export interface Spec {
  /** POST answer. Default 202 {requestId}. */
  postStatus?: number;
  postBody?: Record<string, unknown>;
  postHeaders?: Record<string, string>;
  /** Terminal job written for an accepted POST. `null` leaves the job running forever. Default: completed with one file. */
  job?: Record<string, unknown> | null;
}
export interface Call { method: string; path: string; tag: string | null; body: Record<string, any> }
export interface FakeOptions {
  scenario?: (tag: string, nth: number) => Spec | undefined;
  health?: Record<string, unknown>;
  capabilities?: Record<string, unknown>;
  patchStatus?: number;
  /** PATCH answers 200 but changes nothing when this returns true for the requested model. */
  patchIgnored?: (model: string) => boolean;
  /** Saved results of `GET /api/history?requestId=`. Absent: the route answers 404. */
  history?: (requestId: string) => Record<string, unknown>[];
  /** Result files served at `GET /generated/<name>` (the judge downloads them). A name not listed answers 404. */
  files?: Record<string, Buffer>;
}

const readBody = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
};

export async function startFakeServer(options: FakeOptions = {}) {
  const calls: Call[] = [];
  const perTag = new Map<string, number>();
  const terminal: Record<string, unknown>[] = [];
  let planner = "grok-4.3"; const server: Server = createServer(async (req, res) => {
    const path = (req.url ?? "").split("?")[0]!;
    const body = req.method === "GET" ? {} : await readBody(req);
    const reply = (status: number, data: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(data));
    };
    calls.push({ method: req.method ?? "GET", path, tag: body.testTag ?? null, body });
    if (path === "/api/health") return reply(200, { ok: true, app: "imggen2", liveCheck: true, runtime: { oauth: { mode: "native" } }, ...options.health });
    if (path === "/api/oauth/status" || path === "/api/grok/status") return reply(200, { status: "ready", auth: { loggedIn: true, health: "healthy" } });
    if (path === "/api/capabilities") return reply(200, options.capabilities ?? { defaultReferenceLimit: 16, valid: { videoModels: { referenceAudio: { knownPresets: ["ara", "eve", "leo", "rex"] } } } });
    if (path === "/api/inflight") return reply(200, { jobs: [], terminalJobs: terminal });
    if (path === "/api/history" && options.history) return reply(200, { items: options.history(new URL(req.url ?? "", "http://x").searchParams.get("requestId") ?? "") });
    if (path.startsWith("/generated/")) {
      const file = options.files?.[decodeURIComponent(path.slice("/generated/".length))];
      if (!file) return reply(404, {});
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      return res.end(file);
    }
    if (path === "/api/config/grok-planner") {
      if (req.method === "PATCH") {
        if (options.patchStatus) return reply(options.patchStatus, { error: "no" });
        if (!options.patchIgnored?.(body.model)) planner = body.model;
      }
      return reply(200, { model: planner });
    }
    if (req.method !== "POST") return reply(404, {});
    const tag = String(body.testTag);
    const nth = (perTag.get(tag) ?? 0) + 1;
    perTag.set(tag, nth);
    const spec = options.scenario?.(tag, nth) ?? {};
    const status = spec.postStatus ?? 202;
    if (status === 202 && spec.job !== null) {
      terminal.push({ requestId: body.requestId, kind: "image", status: "completed", startedAt: 0, finishedAt: 1, durationMs: 1, phase: "done", meta: { filenames: ["r.png"], imageCount: 1 }, ...spec.job });
    }
    return reply(status, spec.postBody ?? { requestId: body.requestId }, spec.postHeaders);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    calls,
    posts: (tag?: string) => calls.filter((call) => call.method === "POST" && (tag === undefined || call.tag === tag)),
    patches: () => calls.filter((call) => call.method === "PATCH"),
    planner: () => planner,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

/** A synthetic matrix row with the fields the executor reads. */
export const row = (id: string, over: Record<string, any> = {}) => ({
  id, group: "A", section: "S", lane: "gpt-oauth", endpoint: "/api/generate", label: `row ${id}`,
  body: { provider: "oauth", n: 1, async: true, testTag: id }, fixtures: [], fixtureRole: null, judge: { methods: ["accepted"] },
  costUnits: 1, costMin: 1, costUnit: "image", textCalls: 0, requires: [], condition: null, ladder: null, probe: false, probeEnv: null, config: null, ...over,
});

export const matrixOf = (rows: Record<string, any>[], extra: Record<string, any> = {}) => ({
  ladders: {}, groupGates: {}, promptRefs: { TILE_PROMPT: "tile prompt" }, rows, ...extra,
});
