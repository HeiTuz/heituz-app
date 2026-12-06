import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { config } from "../config.ts";
import { createTestRuntimeContext } from "../lib/runtimeContext.ts";
import { buildApp } from "../server.ts";
import { getDb } from "../lib/db.ts";
import { nodeTemplateStore } from "../lib/nodeTemplateStore.ts";
import { normalizeTemplateThumbnail } from "../shared/workflow/templateThumbnail.ts";

const graph = () => ({
  nodes: [
    { id: "prompt", type: "prompt", position: { x: 10, y: 20 }, data: { prompt: "a red kite" } },
    { id: "image", type: "image", position: { x: 200, y: 20 }, data: { status: "pending" } },
  ],
  edges: [{ id: "prompt-image", source: "prompt", target: "image" }],
});

describe("normalizeTemplateThumbnail", () => {
  it("accepts a simple /generated png path", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/abc.png"), "/generated/abc.png");
  });

  it("accepts a nested folder path (multi segment)", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/2026/10/abc.png"), "/generated/2026/10/abc.png");
  });

  it("round-trips a korean filename through encode+decode", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/%EC%9D%B4%EB%AF%B8%EC%A7%80.png"), "/generated/%EC%9D%B4%EB%AF%B8%EC%A7%80.png");
    assert.equal(normalizeTemplateThumbnail("/generated/이미지.png"), "/generated/%EC%9D%B4%EB%AF%B8%EC%A7%80.png");
  });

  it("re-encodes after a single decode round-trip", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/f%20o.png"), "/generated/f%20o.png");
  });

  it("returns null for non-string values", () => {
    assert.equal(normalizeTemplateThumbnail(undefined), null);
    assert.equal(normalizeTemplateThumbnail(null), null);
    assert.equal(normalizeTemplateThumbnail(123), null);
    assert.equal(normalizeTemplateThumbnail({}), null);
    assert.equal(normalizeTemplateThumbnail(["/generated/a.png"]), null);
  });

  it("returns null for paths longer than 512 chars", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/" + "a".repeat(500) + ".png"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/" + "a".repeat(497) + ".png"), "/generated/" + "a".repeat(497) + ".png");
  });

  it("returns null for absolute URLs and schemes", () => {
    assert.equal(normalizeTemplateThumbnail("https://cdn.example/generated/a.png"), null);
    assert.equal(normalizeTemplateThumbnail("http://localhost:3000/generated/a.png"), null);
    assert.equal(normalizeTemplateThumbnail("data:image/png;base64,AAAA"), null);
    assert.equal(normalizeTemplateThumbnail("blob:http://localhost/abc"), null);
    assert.equal(normalizeTemplateThumbnail("//host/generated/a.png"), null);
    assert.equal(normalizeTemplateThumbnail("ftp://files/a.png"), null);
    assert.equal(normalizeTemplateThumbnail("/uploads/photo.png"), null);
    assert.equal(normalizeTemplateThumbnail(""), null);
  });

  it("returns null for query strings and fragments", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/a.png?v=2"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a.png#section"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a.png?x=1#y"), null);
  });

  it("returns null for empty segments (double slash or trailing slash)", () => {
    assert.equal(normalizeTemplateThumbnail("/generated//a.png"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a/"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/"), null);
  });

  it("returns null for dot and dotdot segments (before and after decode)", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/../a.png"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/./a.png"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/%2e%2e/a.png"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/%2e/a.png"), null);
  });

  it("returns null for %2f and %5c encoding in any case", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/a%2fb.png"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a%2Fb.png"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a%5cb.png"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a%5Cb.png"), null);
  });

  it("returns null for backslash, NUL and control chars after decode", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/a%00b.png"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a%01b.png"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a%1fb.png"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a%7fb.png"), null);
  });

  it("returns null for invalid % encodings", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/a%zz.png"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a%2.png"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a%.png"), null);
  });

  it("returns null for double-encoded percent left after decode", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/a%252fb.png"), null);
  });

  it("allows a filename containing dots like a..b.png", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/a..b.png"), "/generated/a..b.png");
  });

  it("returns null for non-image extensions in the last segment", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/a.gif"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a.svg"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a.json"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a.txt"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a.pdf"), null);
    assert.equal(normalizeTemplateThumbnail("/generated/a.PNG"), "/generated/a.PNG");
    assert.equal(normalizeTemplateThumbnail("/generated/a.JPG"), "/generated/a.JPG");
    assert.equal(normalizeTemplateThumbnail("/generated/a.WEBP"), "/generated/a.WEBP");
    assert.equal(normalizeTemplateThumbnail("/generated/a.jpeg"), "/generated/a.jpeg");
  });

  it("accepts uppercase variants and re-encodes with uppercase percent encoding", () => {
    assert.equal(normalizeTemplateThumbnail("/generated/%ec%9d%B4.png"), "/generated/%EC%9D%B4.png");
  });
});

describe("normalizeTemplateThumbnail stored length", () => {
  it("refuses a name that only fits before re-encoding, so what is stored always reads back", () => {
    const long = `/generated/${"가".repeat(60)}.png`;
    assert.ok(long.length <= 512);
    assert.equal(normalizeTemplateThumbnail(long), null);
    const fits = `/generated/${"가".repeat(20)}.png`;
    const stored = normalizeTemplateThumbnail(fits);
    assert.ok(stored && stored.length <= 512);
    assert.equal(normalizeTemplateThumbnail(stored), stored, "normalizing the stored value again changes nothing");
  });
});

describe("nodeTemplateStore thumbnail and description handling", () => {
  it("create stores a valid thumbnail as-is", async () => {
    const template = await nodeTemplateStore.create({
      name: `Thumb ok ${Date.now()}`,
      graph: graph(),
      thumbnail: "/generated/cover.png",
    });
    try {
      assert.equal(template.thumbnail, "/generated/cover.png");
    } finally {
      await nodeTemplateStore.remove(template.id);
    }
  });

  it("create rejects an invalid thumbnail with 400 INVALID_TEMPLATE_THUMBNAIL and does not write to db", async () => {
    let error: unknown;
    try {
      await nodeTemplateStore.create({
        name: `Thumb bad ${Date.now()}`,
        graph: graph(),
        thumbnail: "https://cdn.example/generated/cover.png",
      });
    } catch (err) {
      error = err;
    }
    assert.ok(error instanceof Error);
    assert.equal((error as { code?: string }).code, "INVALID_TEMPLATE_THUMBNAIL");
    assert.equal((error as { status?: number }).status, 400);
    const list = await nodeTemplateStore.list();
    assert.ok(!list.some((entry) => entry.name.startsWith("Thumb bad")));
  });

  it("create with undefined or null thumbnail means no cover", async () => {
    const missing = await nodeTemplateStore.create({ name: `Thumb none ${Date.now()}`, graph: graph() });
    try { assert.equal(missing.thumbnail, undefined); } finally { await nodeTemplateStore.remove(missing.id); }

    const explicitNull = await nodeTemplateStore.create({
      name: `Thumb null ${Date.now()}`,
      graph: graph(),
      thumbnail: null,
    });
    try { assert.equal(explicitNull.thumbnail, undefined); } finally { await nodeTemplateStore.remove(explicitNull.id); }
  });

  it("update omits thumbnail to keep the existing value", async () => {
    const template = await nodeTemplateStore.create({
      name: `Thumb keep ${Date.now()}`,
      graph: graph(),
      thumbnail: "/generated/first.png",
    });
    try {
      assert.equal(template.thumbnail, "/generated/first.png");
      const renamed = await nodeTemplateStore.update(template.id, { name: `Thumb keep renamed ${Date.now()}` });
      assert.equal(renamed.thumbnail, "/generated/first.png");
    } finally {
      await nodeTemplateStore.remove(template.id);
    }
  });

  it("update with null removes the thumbnail", async () => {
    const template = await nodeTemplateStore.create({
      name: `Thumb clear ${Date.now()}`,
      graph: graph(),
      thumbnail: "/generated/first.png",
    });
    try {
      const cleared = await nodeTemplateStore.update(template.id, { thumbnail: null });
      assert.equal(cleared.thumbnail, undefined);
    } finally {
      await nodeTemplateStore.remove(template.id);
    }
  });

  it("update with an invalid thumbnail rejects and leaves the old value untouched", async () => {
    const template = await nodeTemplateStore.create({
      name: `Thumb invalid update ${Date.now()}`,
      graph: graph(),
      thumbnail: "/generated/original.png",
    });
    try {
      let error: unknown;
      try {
        await nodeTemplateStore.update(template.id, { thumbnail: "javascript:alert(1)" });
      } catch (err) {
        error = err;
      }
      assert.ok(error instanceof Error);
      assert.equal((error as { code?: string }).code, "INVALID_TEMPLATE_THUMBNAIL");
      const after = await nodeTemplateStore.get(template.id);
      assert.equal(after?.thumbnail, "/generated/original.png");
    } finally {
      await nodeTemplateStore.remove(template.id);
    }
  });

  it("create with a 2001 character description rejects with INVALID_TEMPLATE_DESCRIPTION", async () => {
    let error: unknown;
    try {
      await nodeTemplateStore.create({ name: `Desc too long ${Date.now()}`, graph: graph(), description: "가".repeat(2001) });
    } catch (err) {
      error = err;
    }
    assert.ok(error instanceof Error);
    assert.equal((error as { code?: string }).code, "INVALID_TEMPLATE_DESCRIPTION");
    assert.equal((error as { status?: number }).status, 400);
    const list = await nodeTemplateStore.list();
    assert.ok(!list.some((entry) => entry.name.startsWith("Desc too long")));
  });

  it("create with a 2000 character description is accepted", async () => {
    const template = await nodeTemplateStore.create({
      name: `Desc 2000 ${Date.now()}`,
      graph: graph(),
      description: "가".repeat(2000),
    });
    try {
      assert.equal(Array.from(template.description).length, 2000);
    } finally {
      await nodeTemplateStore.remove(template.id);
    }
  });

  it("update with a 2001 character description rejects with INVALID_TEMPLATE_DESCRIPTION and leaves the old value intact", async () => {
    const template = await nodeTemplateStore.create({
      name: `Desc update ${Date.now()}`,
      graph: graph(),
      description: "원래 설명",
    });
    try {
      let error: unknown;
      try {
        await nodeTemplateStore.update(template.id, { description: "가".repeat(2001) });
      } catch (err) {
        error = err;
      }
      assert.ok(error instanceof Error);
      assert.equal((error as { code?: string }).code, "INVALID_TEMPLATE_DESCRIPTION");
      const after = await nodeTemplateStore.get(template.id);
      assert.equal(after?.description, "원래 설명");
    } finally {
      await nodeTemplateStore.remove(template.id);
    }
  });

  it("create rejects description over 2000 code points counted via Array.from", async () => {
    let error: unknown;
    try {
      await nodeTemplateStore.create({ name: `Desc code point ${Date.now()}`, graph: graph(), description: "🎨".repeat(2001) });
    } catch (err) {
      error = err;
    }
    assert.ok(error instanceof Error);
    assert.equal((error as { code?: string }).code, "INVALID_TEMPLATE_DESCRIPTION");
  });

  it("create accepts description under 2000 code points when surrogate pairs count as one", async () => {
    const template = await nodeTemplateStore.create({
      name: `Desc code point ok ${Date.now()}`,
      graph: graph(),
      description: "🎨".repeat(2000),
    });
    try {
      assert.equal(Array.from(template.description).length, 2000);
    } finally {
      await nodeTemplateStore.remove(template.id);
    }
  });

  it("create with a corrupt thumbnail in db reads back as undefined but the template stays listed", async () => {
    const template = await nodeTemplateStore.create({
      name: `Thumb corrupt ${Date.now()}`,
      graph: graph(),
      thumbnail: "/generated/ok.png",
    });
    try {
      getDb()
        .prepare("UPDATE assets SET metadata = ? WHERE id = ?")
        .run(JSON.stringify({ graph: template.graph, thumbnail: "not-a-generated-path", tags: [] }), template.id);
      const after = await nodeTemplateStore.get(template.id);
      assert.ok(after);
      assert.equal(after.thumbnail, undefined);
      assert.equal(after.source, "user");
      const list = await nodeTemplateStore.list();
      assert.ok(list.some((entry) => entry.id === template.id));
    } finally {
      await nodeTemplateStore.remove(template.id);
    }
  });
});

describe("node template thumbnail routes", () => {
  it("GET /api/node-templates summary exposes thumbnail only for templates that have one, and POST rejects invalid thumbnails with 400 INVALID_TEMPLATE_THUMBNAIL", async () => {
    const server = createServer(buildApp(createTestRuntimeContext({ config })));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const base = `http://127.0.0.1:${port}`;

    let createdId: string | null = null;
    try {
      const post = await fetch(`${base}/api/node-templates`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: `Thumb route ${Date.now()}`, graph: graph(), thumbnail: "/generated/route.png" }),
      });
      assert.equal(post.status, 201);
      const created = (await post.json()) as { template: { id: string; thumbnail?: string } };
      createdId = created.template.id;
      assert.equal(created.template.thumbnail, "/generated/route.png");

      const listed = (await (await fetch(`${base}/api/node-templates`)).json()) as { templates: Array<{ id: string; source: string; thumbnail?: string }> };
      assert.equal(listed.templates.find((item) => item.id === createdId)?.thumbnail, "/generated/route.png", "the list carries the cover");
      assert.ok(listed.templates.filter((item) => item.source === "seed").every((item) => !("thumbnail" in item)), "a template without a cover sends no thumbnail key");

      const patched = await fetch(`${base}/api/node-templates/${encodeURIComponent(createdId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ thumbnail: "https://cdn.example/cover.png" }),
      });
      assert.equal(patched.status, 400);
      assert.equal(JSON.parse(await patched.text()).error.code, "INVALID_TEMPLATE_THUMBNAIL");
      assert.equal((await nodeTemplateStore.get(createdId))?.thumbnail, "/generated/route.png", "a refused patch leaves the cover");

      const invalid = await fetch(`${base}/api/node-templates`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: `Thumb route invalid ${Date.now()}`, graph: graph(), thumbnail: "data:image/png;base64,AAAA" }),
      });
      assert.equal(invalid.status, 400);
      assert.equal(JSON.parse(await invalid.text()).error.code, "INVALID_TEMPLATE_THUMBNAIL");
    } finally {
      if (createdId) await nodeTemplateStore.remove(createdId).catch(() => undefined);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("GET summary omits thumbnail when the template has no cover and POST stores a normalized path", async () => {
    const server = createServer(buildApp(createTestRuntimeContext({ config })));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const base = `http://127.0.0.1:${port}`;

    let createdId: string | null = null;
    try {
      const post = await fetch(`${base}/api/node-templates`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: `Thumb route bare ${Date.now()}`, graph: graph() }),
      });
      assert.equal(post.status, 201);
      const created = (await post.json()) as { template: { id: string; thumbnail?: string } };
      createdId = created.template.id;
      assert.equal(created.template.thumbnail, undefined);

      const listed = await fetch(`${base}/api/node-templates`);
      assert.equal(listed.status, 200);
      const listBody = (await listed.json()) as { templates: Array<{ id: string; thumbnail?: string }> };
      const found = listBody.templates.find((entry) => entry.id === createdId);
      assert.ok(found, "template should appear in the list");
      assert.equal(found.thumbnail, undefined);
    } finally {
      if (createdId) await nodeTemplateStore.remove(createdId).catch(() => undefined);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("POST persists a valid thumbnail and GET summary round-trips it after db write", async () => {
    const server = createServer(buildApp(createTestRuntimeContext({ config })));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const base = `http://127.0.0.1:${port}`;

    let createdId: string | null = null;
    try {
      const name = `Thumb roundtrip ${Date.now()}`;
      const post = await fetch(`${base}/api/node-templates`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, graph: graph(), thumbnail: "/generated/%EC%9D%B4%EB%AF%B8%EC%A7%80.png" }),
      });
      assert.equal(post.status, 201);
      const created = (await post.json()) as { template: { id: string; thumbnail?: string } };
      createdId = created.template.id;
      assert.equal(created.template.thumbnail, "/generated/%EC%9D%B4%EB%AF%B8%EC%A7%80.png");

      const listed = await fetch(`${base}/api/node-templates`);
      assert.equal(listed.status, 200);
      const listBody = (await listed.json()) as { templates: Array<{ id: string; thumbnail?: string }> };
      const found = listBody.templates.find((entry) => entry.id === createdId);
      assert.ok(found);
      assert.equal(found.thumbnail, "/generated/%EC%9D%B4%EB%AF%B8%EC%A7%80.png");
    } finally {
      if (createdId) await nodeTemplateStore.remove(createdId).catch(() => undefined);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
