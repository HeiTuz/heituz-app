import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { it } from "node:test";
import { startLocalFeedServer } from "../desktop/lib/local-feed.mjs";

it("D03 rejects malformed feed URLs and still serves the next manifest without sockets", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "imggen2-feed-d03-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  writeFileSync(join(dir, "latest-mac.yml"), "version: 3.26.2-local.1\n");
  let server: Server | undefined;
  t.mock.method(Server.prototype, "listen", function (this: Server, ...args: unknown[]) {
    server = this;
    const ready = args.at(-1);
    assert.equal(typeof ready, "function");
    if (typeof ready === "function") ready();
    return this;
  });
  t.mock.method(Server.prototype, "address", () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }));
  const feed = await startLocalFeedServer(dir);
  t.after(() => feed.close());
  assert.ok(server);
  for (const url of ["/%FF", "/%", "/%E0%A4%A", "http://[", "/latest-mac.yml"]) {
    const response = Object.assign(new PassThrough(), {
      statusCode: 0,
      writeHead(statusCode: number) { response.statusCode = statusCode; return response; },
    });
    assert.doesNotThrow(() => server.emit("request", { method: "GET", url }, response), url);
    assert.equal(response.statusCode, url === "/latest-mac.yml" ? 200 : 400, url);
    assert.equal(await text(response), url === "/latest-mac.yml" ? "version: 3.26.2-local.1\n" : "", url);
  }
});
