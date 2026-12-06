import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { FakeFalQueue } from "./_fakeFalQueue.ts";
import { tinyPng } from "./_fakeProvider.ts";

/**
 * The run routes over a real HTTP server with a fal lane that runs on an in-memory fake queue port. The credit-invariant tests use it for dry
 * runs (a plan and what the server says about a ceiling) and look at `fake.posts` to see that nothing was sent. Call it once per test file:
 * it sets the storage environment before the app modules load.
 */

export interface RunServer {
  readonly fake: FakeFalQueue;
  /** A saved one-node graph on a fal model; returns the body a run request for it starts from. */
  readonly graphOf: (model: string, size: string) => (requestId: string, extra?: Record<string, unknown>) => Record<string, unknown>;
  readonly post: (body: Record<string, unknown>) => Promise<{ status: number; body: any }>;
  readonly close: () => Promise<void>;
}

export async function startRunServer(): Promise<RunServer> {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-credit-run-"));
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
  const dbModule = await import("../lib/db.ts");
  const service = await import("../lib/engine/service.ts");
  const fake = await FakeFalQueue.start(await tinyPng());
  const ctx = createTestRuntimeContext({ rootDir: dir, falPort: fake.port(), falPollDelayMs: 0, config: { ...config, storage: { ...config.storage, generatedDir: join(dir, "generated") } } });
  const app = express();
  app.use(express.json({ limit: "4mb" }));
  registerRunRoutes(app, ctx);
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    fake,
    graphOf(model, size) {
      const created = sessions.createSession({ title: "credit invariant " + model });
      const node = { id: "n1", x: 0, y: 0, data: { prompt: "a blue square", provider: "fal", model, size, quality: "low", status: "empty" } };
      const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes: [node], edges: [] }) as { graphVersion: number };
      return (requestId, extra = {}) => ({ sessionId: created.id, graphVersion: saved.graphVersion, targets: ["n1"], mode: "node", requestId, settings: { format: "png", quality: "low" }, ...extra });
    },
    async post(body) {
      const res = await fetch(`${base}/api/runs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    },
    async close() {
      service.stopEngineMaintenanceForTests();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fake.close();
      dbModule.closeDb();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
