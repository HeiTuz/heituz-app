import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import canvasVersionsCmd from "../bin/commands/canvas-versions.js";

describe("CLI canvas version unicode headers", () => {
  it("round-trips Korean source and prompt on save and update", async () => {
    const root = await mkdtemp(join(tmpdir(), "imggen2-cli-canvas-"));
    const imagePath = join(root, "canvas.png");
    const originalFetch = globalThis.fetch;
    const requests: Array<{ method: string; source: string | null; prompt: string | null; body: Uint8Array }> = [];
    await writeFile(imagePath, Buffer.from([1, 2, 3]));
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/api/health") return Response.json({ app: "imggen2", ok: true });
      const headers = new Headers(init?.headers);
      requests.push({
        method: init?.method ?? "GET",
        source: headers.get("x-imggen2-canvas-source-filename"),
        prompt: headers.get("x-imggen2-canvas-prompt"),
        body: new Uint8Array(init?.body as ArrayBuffer),
      });
      return Response.json({ item: { filename: "canvas-version.png" } });
    };
    try {
      const options = ["--server", "http://127.0.0.1:47333", "--source", "사진.png", "--prompt", "한글 프롬프트"];
      await canvasVersionsCmd(["save", imagePath, ...options, "--json"]);
      await canvasVersionsCmd(["update", "canvas-version.png", imagePath, ...options, "--json"]);
      assert.equal(requests.length, 2);
      for (const request of requests) {
        assert.equal(decodeURIComponent(request.source!), "사진.png");
        assert.equal(decodeURIComponent(request.prompt!), "한글 프롬프트");
        assert.deepEqual(request.body, new Uint8Array([1, 2, 3]));
      }
      assert.equal(requests[0]!.method, "POST");
      assert.equal(requests[1]!.method, "PUT");
    } finally {
      globalThis.fetch = originalFetch;
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
