import { mkdtempSync, rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunCore, EngineHooks } from "../lib/engine/core.ts";
import type { RuntimeContext } from "../lib/runtimeContext.ts";
import { FakeProvider, tinyPng } from "./_fakeProvider.ts";

/**
 * A throwaway app home (database, generated dir) with a real RunCore on top. Every call to
 * `engineFixture` swaps the process config to its own directory, so tests do not share rows.
 */
export interface EngineFixture {
  readonly dir: string;
  readonly generatedDir: string;
  readonly ctx: RuntimeContext;
  readonly core: RunCore;
  readonly fake: FakeProvider;
  readonly modules: Awaited<ReturnType<typeof loadModules>>;
  /** A session with one image node; `graphVersion` is the saved version. */
  session(nodeId?: string, data?: Record<string, unknown>): { sessionId: string; graphVersion: number; nodeId: string };
  /** A second engine instance on the same database: what a restarted process looks like. */
  restart(hooks?: EngineHooks): RunCore;
  close(): Promise<void>;
}

async function loadModules() {
  const { config } = await import("../config.ts");
  return {
    config,
    db: await import("../lib/db.ts"),
    sessions: await import("../lib/sessionStore.ts"),
    core: await import("../lib/engine/core.ts"),
    service: await import("../lib/engine/service.ts"),
    submit: await import("../lib/engine/submit.ts"),
    ledger: await import("../lib/engine/ledger.ts"),
    runtime: await import("../lib/runtimeContext.ts"),
    inflight: await import("../lib/inflight.ts"),
  };
}

export async function engineFixture(options: { hooks?: EngineHooks; context?: Partial<RuntimeContext>; dir?: string } = {}): Promise<EngineFixture> {
  const modules = await loadModules();
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "imggen2-engine-"));
  const generatedDir = join(dir, "generated");
  await mkdir(generatedDir, { recursive: true });
  modules.db.closeDb();
  modules.config.storage.dbPath = join(dir, "sessions.db");
  modules.config.storage.generatedDir = generatedDir;
  modules.config.storage.recoveryDir = join(dir, "recovery");
  const core = new modules.core.RunCore({ ...(options.hooks ? { hooks: options.hooks } : {}) });
  modules.service.setRunCoreForTests(core);
  const ctx = modules.runtime.createTestRuntimeContext({
    apiKey: "sk-fixture", oauthReadyState: "ready", rootDir: dir, config: { ...modules.config, storage: { ...modules.config.storage, generatedDir } },
    ...options.context,
  });
  modules.inflight._resetForTests();
  return {
    dir, generatedDir, ctx, core, modules, fake: new FakeProvider(await tinyPng()),
    session(nodeId = "n1", data = {}) {
      const created = modules.sessions.createSession({ title: "engine fixture" });
      const saved = modules.sessions.saveGraph(created.id, { expectedVersion: 0,
        nodes: [{ id: nodeId, x: 0, y: 0, data: { prompt: "a quiet harbour", status: "empty", ...data } }], edges: [] }) as { graphVersion: number };
      return { sessionId: created.id, graphVersion: saved.graphVersion, nodeId };
    },
    restart(hooks?: EngineHooks) {
      modules.db.closeDb();
      const next = new modules.core.RunCore({ ...(hooks ? { hooks } : {}) });
      modules.service.setRunCoreForTests(next);
      return next;
    },
    async close() {
      modules.service.setRunCoreForTests(undefined);
      modules.db.closeDb();
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
