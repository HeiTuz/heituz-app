import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import express, { type Request, type Response } from "express";
import type { GrokLiveStatus } from "../lib/grokStatus.ts";
import type { RuntimeContext } from "../lib/runtimeContext.ts";
import { z } from "zod";
import type { NodeInput, EdgeInput } from "../lib/graphPayload.ts";

const dir = mkdtempSync(join(tmpdir(), "imggen2-account-readiness-"));
process.env.IMGGEN2_CONFIG_DIR = dir;
process.env.IMGGEN2_DB_PATH = join(dir, "sessions.db");
process.env.IMGGEN2_GENERATED_DIR = join(dir, "generated");
process.env.IMGGEN2_LOG_LEVEL = "silent";
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("Unexpected fetch in account admission fixture"); };
export const probe = { live: { status: "ready" } as GrokLiveStatus, calls: 0, starts: 0 };
const grokExports = { grokLiveStatus: async () => { probe.calls++; return probe.live; } };
// Production imports use .js even when the entry point is TypeScript.
const grokMock = mock.module(new URL("../lib/grokStatus.js", import.meta.url).href, { namedExports: grokExports });
const { config } = await import("../config.js");
config.storage.dbPath = join(dir, "sessions.db");
config.storage.generatedDir = join(dir, "generated");
const multiRun = await import("../lib/engine/multiRun.js");
// Admission ends at engine dispatch: keep the real planner/ledger, never start a provider task.
const executionMock = mock.module(new URL("../lib/engine/multiRun.js", import.meta.url).href, {
  namedExports: { ...multiRun, startPlannedRun: () => { probe.starts++; } },
});
const engineService = await import("../lib/engine/service.js");
const maintenanceMock = mock.module(new URL("../lib/engine/service.js", import.meta.url).href, {
  namedExports: { ...engineService, startEngineMaintenance: async () => null },
});
const { registerRunRoutes } = await import("../routes/runs.ts");
const { createTestRuntimeContext } = await import("../lib/runtimeContext.js");
const { MpwService } = await import("../lib/mpw/service.js");
const sessions = await import("../lib/sessionStore.js");
const { closeDb } = await import("../lib/db.js");
export const { getRunCore, ledgerRecoveryDone } = await import("../lib/engine/service.js");
const { stopEngineMaintenanceForTests } = await import("../lib/engine/service.js");
export const { planRun, commitPlannedRun } = await import("../lib/engine/runPlanner.js");
export const { getRunByJobRequestId, listAttempts } = await import("../lib/engine/ledger.js");
export const attemptCount = () => getRunCore().db.prepare("SELECT COUNT(*) FROM attempts").pluck().get();
const { saveGrokCredentials, loadGrokCredentials } = await import("../lib/xaiCredentialStore.js");

const account = z.object({ account: z.enum(["chatgpt", "grok"]), ready: z.boolean(), reason: z.string().optional() });
export const responseSchema = z.object({
  accounts: z.array(account).optional(), planHash: z.string().optional(), runId: z.string().optional(),
  deduplicated: z.boolean().optional(),
  steps: z.array(z.object({ disposition: z.string(), lane: z.object({ provider: z.string() }) }).passthrough()).optional(),
  error: z.object({ code: z.string(), details: z.object({ accounts: z.array(account).optional() }).passthrough().optional() }).optional(),
}).passthrough();
type Handler = (req: Request, res: Response) => unknown;

export function routeFixture(state: RuntimeContext["oauthReadyState"] = "ready") {
  let mpwCalls = 0;
  const enhancer = { async enhance() { mpwCalls++; return { finalPrompt: "fixture prompt" }; } };
  const ctx = createTestRuntimeContext({ rootDir: dir, oauthReadyState: state, config,
    grokAuthConfigDir: dir, mpwService: new MpwService({ codex: enhancer, grok: enhancer }) });
  const posts = new Map<string, Handler>();
  const app = express();
  mock.method(app, "post", (path: string, handler: Handler) => { posts.set(path, handler); return app; });
  registerRunRoutes(app, ctx);
  const handler = posts.get("/api/runs");
  assert.ok(handler);
  async function post(body: unknown) {
    let status = 200;
    let responseBody: unknown;
    const res = { status(value: number) { status = value; return this; }, json(value: unknown) { responseBody = value; } };
    await handler({ body } as Request, res as Response);
    return { status, body: responseSchema.parse(responseBody) };
  }
  return { ctx, post, mpwCalls: () => mpwCalls };
}

let sequence = 0;
export function graph(options: { provider?: string; mpw?: "codex" | "grok" } = {}) {
  const id = ++sequence;
  const created = sessions.createSession({ title: `readiness ${id}` });
  const provider = options.provider ?? "oauth";
  const nodes: NodeInput[] = [{ id: "image", x: 0, y: 0, data: { prompt: `readiness ${id}`, provider,
    model: provider === "grok" ? "grok-imagine-image" : "gpt-6-luna", size: "1024x1024", status: "empty" } }];
  const edges: EdgeInput[] = [];
  if (options.mpw) {
    nodes.push({ id: "text", x: 0, y: 0, data: { nodeType: "text-input", prompt: `readiness ${id}` } },
      { id: "mpw", x: 0, y: 0, data: { nodeType: "mpw", mpwEnabled: true, mpwEngine: options.mpw, mpwModel: "fixture-writer" } });
    edges.push({ id: "text-mpw", source: "text", target: "mpw", data: { targetHandle: "prompt" } },
      { id: "mpw-image", source: "mpw", target: "image", data: { targetHandle: "prompt" } });
  }
  const saved = sessions.saveGraph(created.id, { expectedVersion: 0, nodes, edges });
  assert.ok("graphVersion" in saved);
  return { sessionId: created.id, graphVersion: saved.graphVersion, targets: ["image"], mode: "node" as const,
    requestId: `account-readiness-${id}`, settings: { quality: "low", format: "png", moderation: "low" } };
}

export function storedGrokLogin() {
  saveGrokCredentials({ accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresAt: Date.now() + 60_000 }, dir);
  assert.equal(loadGrokCredentials(dir)?.accessToken, "fixture-access");
}

export function dispose() {
  stopEngineMaintenanceForTests();
  closeDb();
  executionMock.restore();
  maintenanceMock.restore();
  grokMock.restore();
  globalThis.fetch = originalFetch;
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
