import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { registerAnnotationRoutes } from "../routes/annotations.ts";
import type { RouteRuntimeContext } from "../lib/runtimeContext.js";

// Express already decodes :filename; a second decode made "%" names throw URIError (500).
test("annotation routes accept a filename that contains a percent sign", async t => {
  const app = express();
  app.use(express.json());
  registerAnnotationRoutes(app, {} as unknown as RouteRuntimeContext);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/api/annotations/${encodeURIComponent("50% off.png")}`;
  const headers = { "content-type": "application/json", "x-imggen2-browser-id": "percent-test" };
  const put = await fetch(url, { method: "PUT", headers, body: JSON.stringify({ annotations: { paths: [], boxes: [], memos: [] } }) });
  assert.equal(put.status, 200);
  const got = await fetch(url, { headers });
  assert.equal(got.status, 200);
  assert.deepEqual(await got.json(), { annotations: { paths: [], boxes: [], memos: [] } });
  assert.equal((await fetch(url, { method: "DELETE", headers })).status, 200);
});
