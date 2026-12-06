import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import express from "express";
import { registerProductBoundaryPage } from "../routes/productBoundary.ts";
import { PRODUCT_BOUNDARY_META } from "../ui/src/lib/productBoundaryPage.ts";

async function treeWith(manifest: object): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "imggen2-boundary-page-"));
  await mkdir(join(root, "ui", "dist"), { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify(manifest));
  await writeFile(join(root, "ui", "dist", "index.html"), "<!doctype html><html><head><title>x</title></head><body></body></html>");
  return root;
}

async function fetchPaths(rootDir: string, distribution: "product" | "development", seen: string[]): Promise<Array<{ status: number; body: string }>> {
  const app = express();
  registerProductBoundaryPage(app, { distribution, rootDir }, (_res, filePath) => { seen.push(filePath); });
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  try {
    const { port } = server.address() as { port: number };
    return await Promise.all(["/", "/index.html"].map(async path => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`);
      return { status: res.status, body: await res.text() };
    }));
  } finally { server.close(); }
}

describe("product boundary page marker", () => {
  it("is added when a development tree runs at the product boundary, and the UI reads the same name", async () => {
    const root = await treeWith({ name: "x" });
    const seen: string[] = [];
    for (const res of await fetchPaths(root, "product", seen)) {
      assert.equal(res.status, 200);
      assert.ok(res.body.includes(`<meta name="${PRODUCT_BOUNDARY_META}" content="product">`));
    }
    assert.deepEqual(seen, [join(root, "ui", "dist", "index.html"), join(root, "ui", "dist", "index.html")]);
  });

  it("is not registered for a development boundary or a real product package", async () => {
    const dev = await fetchPaths(await treeWith({ name: "x" }), "development", []);
    const product = await fetchPaths(await treeWith({ imggen2: { distribution: "product" } }), "product", []);
    for (const res of [...dev, ...product]) assert.equal(res.status, 404);
  });
});
