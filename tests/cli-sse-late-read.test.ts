import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { openSse } from "../bin/lib/sse.js";
import { fetchServerUrl } from "../bin/lib/client.js";

// A job consumer opens /api/events first and only iterates it after the job POST returns.
// Without a pending body read, Node's fetch ended that response cleanly in about 6% of
// parallel runs, so the first stream looked empty and forced a reconnect.
describe("CLI SSE stream opened before a POST", () => {
  let server: Server;
  let base = "";
  const PARALLEL = 24;
  const ROUNDS = 25;

  before(async () => {
    server = createServer((req, res) => {
      if (req.method === "POST") {
        req.resume();
        req.on("end", () => res.writeHead(200, { "content-type": "application/json" }).end("{}"));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.flushHeaders();
      res.on("close", () => res.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  async function emptyEnds(): Promise<boolean> {
    const stream = await openSse(`${base}/api/events`);
    try {
      await (await fetchServerUrl(`${base}/api/jobs`, { method: "POST", body: "{}" })).text();
      const iterator = stream.events[Symbol.asyncIterator]();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const outcome = await Promise.race([
        iterator.next().then((step) => (step.done ? "ended" : "frame")),
        new Promise<string>((resolve) => { timer = setTimeout(() => resolve("open"), 300); }),
      ]);
      clearTimeout(timer);
      return outcome === "ended";
    } finally {
      stream.close();
    }
  }

  it("keeps the stream open while the job POST is in flight", async () => {
    let ended = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const results = await Promise.all(Array.from({ length: PARALLEL }, emptyEnds));
      ended += results.filter(Boolean).length;
    }
    assert.equal(ended, 0, `${ended}/${PARALLEL * ROUNDS} streams ended before any frame`);
  });
});
