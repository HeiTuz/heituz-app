import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import sharp from "sharp";

/**
 * A real Express app with the real engine, and a loopback server standing in for the provider, for the
 * upstream and dirty run tests. The provider answers from a script: the next action in the queue, or
 * `success`. Every success is a different image, so an image's sha256 follows the call that made it.
 *
 * Call this once at the top of a test file (it sets the process environment before the app modules load).
 */

export type ProviderAction = "success" | "reject" | "drop" | "hold" | "hold-drop";

export interface ProviderEvent { jobId: string; event: string; data: Record<string, unknown> }

export interface GraphSpec {
  nodes: string[];
  /** Text nodes (id -> text) that feed the prompt port of an image node: `{ text: { t1: "a harbour" }, texts: [["t1", "x"]] }`. */
  text?: Record<string, string>;
  texts?: Array<[from: string, to: string]>;
  edges?: Array<{ from: string; to: string; port?: "source" | "refs"; index?: number }>;
}

export async function startHarness(tag: string) {
  const dir = mkdtempSync(join(tmpdir(), `imggen2-${tag}-`));
  process.env.IMGGEN2_CONFIG_DIR = dir;
  process.env.IMGGEN2_DB_PATH = join(dir, "sessions.db");
  process.env.IMGGEN2_GENERATED_DIR = join(dir, "generated");
  process.env.IMGGEN2_LOG_LEVEL = "silent";
  const { config } = await import("../config.ts");
  config.storage.dbPath = join(dir, "sessions.db");
  config.storage.generatedDir = join(dir, "generated");
  const { registerRunRoutes } = await import("../routes/runs.ts");
  const { createTestRuntimeContext } = await import("../lib/runtimeContext.ts");
  const sessions = await import("../lib/sessionStore.ts");
  const { subscribe } = await import("../lib/eventBus.ts");
  const inflight = await import("../lib/inflight.ts");
  const dbModule = await import("../lib/db.ts");
  const ledger = await import("../lib/engine/ledger.ts");
  const service = await import("../lib/engine/service.ts");
  const multiRun = await import("../lib/engine/multiRun.ts");

  const state = { planCalls: 0, renderCalls: 0, queue: [] as ProviderAction[], defaultAction: "success" as ProviderAction, released: [] as Array<() => void> };
  const prompts: string[] = [];
  const events: ProviderEvent[] = [];
  const arrivals = new Set<{ calls: number; arrived: () => void }>();

  const upstream = express();
  upstream.use(express.json({ limit: "8mb" }));
  upstream.post("/v1/responses", (_req, res) => {
    state.planCalls += 1;
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
    res.write(`data: ${JSON.stringify({ type: "response.output_item.done", item: { type: "function_call", call_id: "c0", name: "image_gen", arguments: JSON.stringify({ prompt: "p" }) } })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: "response.completed", response: { usage: { total_tokens: 7 } } })}\n\n`);
    res.end();
  });
  upstream.post(["/v1/images/generations", "/v1/images/edits"], async (req, res) => {
    state.renderCalls += 1;
    const n = state.renderCalls;
    for (const waiter of arrivals) if (n >= waiter.calls) { arrivals.delete(waiter); waiter.arrived(); }
    const action = state.queue.shift() ?? state.defaultAction;
    if (typeof req.body?.prompt === "string") prompts.push(req.body.prompt);
    if (action === "hold" || action === "hold-drop") await new Promise<void>((resolve) => { state.released.push(resolve); });
    if (action === "reject") { res.status(400).json({ error: { message: "bad request", code: "invalid_value" } }); return; }
    if (action === "drop" || action === "hold-drop") { res.socket?.destroy(); return; }
    const color = `#${((n * 37 + 20) % 200 + 30).toString(16).padStart(2, "0")}${((n * 71 + 10) % 200 + 30).toString(16).padStart(2, "0")}${((n * 13 + 50) % 200 + 30).toString(16).padStart(2, "0")}`;
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: color } }).png().toBuffer();
    res.json({ data: [{ b64_json: png.toString("base64") }], usage: { total_tokens: 3 } });
  });
  const provider = await new Promise<Server>((resolve) => { const server = upstream.listen(0, "127.0.0.1", () => resolve(server)); });
  const ctx = createTestRuntimeContext({
    apiKey: "sk-fixture", oauthReadyState: "ready", kieApiKey: "kie-fixture", rootDir: dir,
    oauthUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}`,
    config: { ...config, storage: { ...config.storage, generatedDir: join(dir, "generated") } },
  });
  const server = express();
  server.use(express.json({ limit: "16mb" }));
  registerRunRoutes(server, ctx);
  const app = await new Promise<Server>((resolve) => { const s = server.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const unsubscribe = subscribe((entry) => events.push({ jobId: entry.jobId, event: entry.event, data: entry.data }));

  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const get = async (path: string) => (await fetch(`${base}${path}`)).json() as Promise<any>;

  const harness = {
    dir, base, ctx, sessions, ledger, service, multiRun, state, events, prompts,
    core: () => service.getRunCore(),
    post: (body: unknown) => post("/api/runs", body),
    postTo: post,
    get,
    release() { for (const resolve of state.released.splice(0)) resolve(); },
    /** Between tests: no scripted answers left over, the counters at zero, no events from the one before. */
    reset() { harness.release(); state.queue.length = 0; state.defaultAction = "success"; state.renderCalls = 0; state.planCalls = 0; events.length = 0; prompts.length = 0; },
    script(...actions: ProviderAction[]) { state.queue.push(...actions); },
    /** Settles when the provider has received `calls` image requests: its own arrival is the signal, nothing is polled. */
    rendered(calls = 1, timeoutMs = 8000): Promise<void> {
      if (state.renderCalls >= calls) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const waiter = { calls, arrived: () => { clearTimeout(timer); resolve(); } };
        const timer = setTimeout(() => { arrivals.delete(waiter); reject(new Error(`the provider got ${state.renderCalls} of ${calls} image requests`)); }, timeoutMs);
        arrivals.add(waiter);
      });
    },

    /** A saved session shaped like `spec`. Edges are explicit about their port, as a saved graph has them. */
    graph(spec: GraphSpec) {
      const created = sessions.createSession({ title: "multi-step" });
      const into = new Map<string, number>(); // edges per target, and per target and port
      const perPort = new Map<string, number>();
      const textEdges = (spec.texts ?? []).map(([from, to], index) => ({ id: `t${index}`, source: from, target: to, data: { toPort: "prompt", toIndex: 0, sourceHandle: "prompt-out", targetHandle: "prompt-in" } }));
      const saved = sessions.saveGraph(created.id, { expectedVersion: 0,
        nodes: [...spec.nodes.map((id, index) => ({ id, x: index * 120, y: 0, data: { prompt: `prompt of ${id}`, status: "empty" } })),
          ...Object.entries(spec.text ?? {}).map(([id, text], index) => ({ id, type: "textNode", x: index * 120, y: 200, data: { nodeType: "text-input", prompt: text } }))],
        edges: [...textEdges, ...(spec.edges ?? []).map((edge, index) => {
          const port = edge.port ?? ((into.get(edge.to) ?? 0) === 0 ? "source" : "refs");
          const toIndex = edge.index ?? (port === "refs" ? (perPort.get(`${edge.to}/refs`) ?? 0) : 0);
          into.set(edge.to, (into.get(edge.to) ?? 0) + 1);
          perPort.set(`${edge.to}/${port}`, (perPort.get(`${edge.to}/${port}`) ?? 0) + 1);
          return { id: `e${index}`, source: edge.from, target: edge.to, data: { toPort: port, toIndex, sourceHandle: "source-right", targetHandle: "target-left" } };
        })] }) as { graphVersion: number };
      return { sessionId: created.id, graphVersion: saved.graphVersion };
    },

    /**
     * The run request the app sends. A run names its graph; the engine builds every request from it. So what the user typed
     * into the nodes (prompt, lane, model, size) is saved to the graph first - as the app does before it runs - and
     * what the panel holds (quality, format, ...) goes in `settings`. `requests[id]` says what a node holds; a key that is not a
     * node's own is a panel value; `references` are the images the app holds for the node.
     */
    submission(sess: { sessionId: string; graphVersion: number }, mode: "node" | "upstream" | "dirty", target: string, requestId: string,
      nodes: string[], requests: Record<string, Record<string, unknown>> = {}, over: Record<string, unknown> = {}) {
      const NODE_KEYS = new Set(["prompt", "provider", "model", "size"]);
      const session = sessions.getSession(sess.sessionId)!;
      const settings: Record<string, unknown> = { quality: "low", format: "png", moderation: "low" };
      const nodeInputs: Record<string, Record<string, unknown>> = {};
      let changed = false;
      const saved = session.nodes.map((node) => {
        if (!nodes.includes(node.id)) return { id: node.id, x: node.x, y: node.y, data: node.data };
        const own = { prompt: `prompt of ${node.id}`, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", ...(requests[node.id] ?? {}) };
        const data = { ...node.data };
        for (const [key, value] of Object.entries(own)) {
          if (NODE_KEYS.has(key)) { if (data[key] !== value) { data[key] = value; changed = true; } }
          else if (key === "references") nodeInputs[node.id] = { ...(nodeInputs[node.id] ?? {}), references: value };
          else if (!["parentNodeId", "extraParentNodeIds"].includes(key)) settings[key] = value;
        }
        return { id: node.id, x: node.x, y: node.y, data };
      });
      let version = session.graphVersion;
      if (changed) {
        version = (sessions.saveGraph(sess.sessionId, { expectedVersion: session.graphVersion, nodes: saved,
          edges: session.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, data: edge.data })) }) as { graphVersion: number }).graphVersion;
      }
      return { sessionId: sess.sessionId, graphVersion: version, targets: [target], mode, requestId, settings,
        ...(Object.keys(nodeInputs).length ? { nodeInputs } : {}), ...over };
    },

    async waitFor(requestId: string, event: string, timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const found = events.find((entry) => entry.jobId === requestId && entry.event === event);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`no ${event} event for ${requestId}; saw ${events.filter((entry) => entry.jobId === requestId).map((entry) => entry.event).join(",")}`);
    },

    /** The run once it has stopped moving. */
    async settled(requestId: string, timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const view = await get(`/api/runs/${requestId}`);
        if (!["planned", "running"].includes(view.state)) { await multiRun.settleRunExecutorsForTests(); return get(`/api/runs/${requestId}`); }
        if (Date.now() > deadline) throw new Error(`run ${requestId} did not settle: ${JSON.stringify(view.steps?.map((step: any) => [step.nodeId, step.state]))}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },

    /** The app's side of a finished run: each node now shows the result its step produced or took. Returns the new graph version. */
    commitResults(sess: { sessionId: string }, view: any): { sessionId: string; graphVersion: number } {
      const session = sessions.getSession(sess.sessionId)!;
      const results = new Map<string, { nodeId: string; filename: string }>();
      for (const step of view.steps) {
        const attempt = step.attempts.find((entry: any) => entry.result);
        if (attempt) results.set(step.nodeId, { nodeId: attempt.result.nodeId, filename: attempt.result.filename });
        else if (step.reuse?.applied && step.reuse.candidate) results.set(step.nodeId, { nodeId: step.reuse.candidate.resultNodeId, filename: step.reuse.candidate.resultFilename });
      }
      const saved = sessions.saveGraph(sess.sessionId, { expectedVersion: session.graphVersion,
        nodes: session.nodes.map((node) => {
          const result = results.get(node.id);
          return { id: node.id, x: node.x, y: node.y, data: result ? { ...node.data, serverNodeId: result.nodeId, imageUrl: `/generated/${result.filename}`, status: "ready" } : node.data };
        }),
        edges: session.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target, data: edge.data })) }) as { graphVersion: number };
      return { sessionId: sess.sessionId, graphVersion: saved.graphVersion };
    },

    async fileSha(filename: string): Promise<string> {
      const { createHash } = await import("node:crypto");
      return createHash("sha256").update(await readFile(join(dir, "generated", filename))).digest("hex");
    },

    async stop() {
      unsubscribe();
      harness.release();
      await multiRun.settleRunExecutorsForTests();
      await new Promise<void>((resolve) => app.close(() => resolve()));
      provider.closeAllConnections?.();
      await new Promise<void>((resolve) => provider.close(() => resolve()));
      inflight._resetForTests?.();
      dbModule.closeDb();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
  return harness;
}

export type Harness = Awaited<ReturnType<typeof startHarness>>;
