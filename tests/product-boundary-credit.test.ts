import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { config } from "../config.js";
import { createTestRuntimeContext } from "../lib/runtimeContext.js";
import { registerProductBoundaryRoutes } from "../routes/productBoundary.js";

type Distribution = "product" | "development";

async function withVideoStub(distribution: Distribution, run: (call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>) => Promise<void>): Promise<string[]> {
  const reached: string[] = [];
  const app = express();
  app.use(express.json());
  registerProductBoundaryRoutes(app, createTestRuntimeContext({ config, distribution }));
  const stub = (label: string, status: number, body: unknown) => (_req: express.Request, res: express.Response) => { reached.push(label); res.status(status).json(body); };
  app.post("/api/video/generate", stub("generate", 202, {}));
  app.post("/api/video/edit", stub("edit", 202, {}));
  app.post("/api/video/extend", stub("extend", 202, {}));
  app.post("/api/video/extend/native", stub("extend-native", 202, {}));
  const server = createServer(app);
  const base = await new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve("http://127.0.0.1:" + String((server.address() as { port: number }).port))));
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, json: await response.json() };
  };
  try { await run(call); } finally { await new Promise((resolve) => server.close(resolve)); }
  return reached;
}

test("a product passes Grok subscription video to the handler on every submission path and stops the other lanes before it", async () => {
  const paths = [["/api/video/generate", "generate"], ["/api/video/edit", "edit"], ["/api/video/extend", "extend"], ["/api/video/extend/native", "extend-native"]] as const;
  const reached = await withVideoStub("product", async (call) => {
    for (const [path] of paths) {
      for (const body of [{ provider: "grok" }, { provider: "auto" }, {}]) {
        assert.equal((await call("POST", path, body)).status, 202, path + " " + JSON.stringify(body));
      }
      for (const [provider, code] of [["grok-api", "PRODUCT_VIDEO_UNAVAILABLE"], ["fal", "PRODUCT_CREDIT_UNAVAILABLE"]] as const) {
        const r = await call("POST", path, { provider });
        assert.equal(r.status, 409, path + " " + provider);
        assert.equal(r.json.code, code, path + " " + provider);
      }
    }
  });
  assert.deepEqual(reached, paths.flatMap(([, label]) => [label, label, label]));
});
