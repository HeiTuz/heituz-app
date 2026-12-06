/**
 * codexCatalog (lib/codexBackend/client.ts): concurrent roster lookups for one account share one
 * /models call, different accounts do not share, and the failure cache still answers afterwards.
 * The fake Codex backend holds each /models reply until the test releases it, so the callers
 * really overlap. No real credentials or network: sessions are stubbed, the upstream is loopback.
 */
import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter, once } from "node:events";
import { createServer, type ServerResponse, type Server } from "node:http";
import type { AddressInfo } from "node:net";

process.env.IMGGEN2_CODEX_CLIENT_VERSION = "0.157.0";

const accountScope = new AsyncLocalStorage<string>();
const modelsRequests: Array<{ accountId: string | undefined }> = [];
const held: ServerResponse[] = [];
const arrivals = new EventEmitter();
let modelsStatus = 200;
let upstream: Server;
let client: typeof import("../lib/codexBackend/client.ts");

async function holdUntil(count: number): Promise<void> {
  while (held.length < count) await once(arrivals, "arrived");
}

function releaseFirst(): void {
  const res = held.shift();
  if (!res) return;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ models: [{ slug: "gpt-6-luna" }] }));
}

function releaseAll(): void {
  for (const res of held.splice(0)) {
    if (modelsStatus === 200) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ slug: "gpt-6-luna", use_responses_lite: true }, { slug: "gpt-5.5" }] }));
    } else {
      res.writeHead(modelsStatus).end();
    }
  }
}

describe("codexCatalog concurrent lookups", () => {
  before(async () => {
    upstream = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        modelsRequests.push({ accountId: req.headers["chatgpt-account-id"] as string | undefined });
        held.push(res);
        arrivals.emit("arrived");
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    process.env.IMGGEN2_CODEX_BASE_URL = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/backend-api/codex`;
    client = await import("../lib/codexBackend/client.ts");
    const session = (accountId: string) => ({ accessToken: `token-${accountId}`, accountId, isFedRamp: false, refreshToken: undefined, path: "stub" });
    client.setCodexSessionStoreForTests({
      get: async () => session(accountScope.getStore() ?? "acct-a"),
      refresh: async () => session(accountScope.getStore() ?? "acct-a"),
    });
  });

  beforeEach(() => {
    mock.restoreAll();
    held.length = 0;
    modelsRequests.length = 0;
    modelsStatus = 200;
    client.resetCodexCaches();
  });

  after(async () => {
    client.setCodexSessionStoreForTests(null);
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  });

  it("sends one /models call for five concurrent lookups of the same account", async () => {
    const lookups = Array.from({ length: 5 }, () => accountScope.run("acct-a", () => client.codexCatalog()));
    await holdUntil(1);
    await new Promise((resolve) => setImmediate(resolve));
    releaseAll();
    const rosters = await Promise.all(lookups);
    assert.equal(modelsRequests.length, 1);
    for (const roster of rosters) assert.deepEqual(roster, [{ slug: "gpt-6-luna", lite: true }, { slug: "gpt-5.5", lite: false }]);
    // The roster is now cached: a later call does not look it up again.
    await accountScope.run("acct-a", () => client.codexCatalog());
    assert.equal(modelsRequests.length, 1);
  });

  it("sends one /models call per account when two accounts look up at the same time", async () => {
    const lookups = ["acct-a", "acct-b", "acct-a", "acct-b", "acct-a"].map((id) => accountScope.run(id, () => client.codexCatalog()));
    await holdUntil(2);
    await new Promise((resolve) => setImmediate(resolve));
    releaseAll();
    await Promise.all(lookups);
    assert.deepEqual(modelsRequests.map((entry) => entry.accountId).sort(), ["acct-a", "acct-b"]);
  });

  it("shares a failed lookup, then answers from the 30 second failure cache", async () => {
    modelsStatus = 500;
    const lookups = Array.from({ length: 5 }, () => accountScope.run("acct-a", () => client.codexCatalog()));
    await holdUntil(1);
    await new Promise((resolve) => setImmediate(resolve));
    releaseAll();
    assert.deepEqual(await Promise.all(lookups), [[], [], [], [], []]);
    assert.equal(modelsRequests.length, 1);
    assert.deepEqual(await accountScope.run("acct-a", () => client.codexCatalog()), []);
    assert.equal(modelsRequests.length, 1, "the failure cache answers instead of a new /models call");
  });

  it("lets a later lookup retry after the shared one settles with a session error", async () => {
    modelsStatus = 401;
    const first = accountScope.run("acct-a", () => client.codexCatalog());
    const second = accountScope.run("acct-a", () => client.codexCatalog());
    const settled = Promise.allSettled([first, second]);
    await holdUntil(1);
    await new Promise((resolve) => setImmediate(resolve));
    releaseAll();
    for (const result of await settled) {
      assert.equal(result.status, "rejected");
      assert.equal((result as PromiseRejectedResult).reason.code, "OAUTH_SESSION_EXPIRED");
    }
    assert.equal(modelsRequests.length, 1);
    modelsStatus = 200;
    const retry = accountScope.run("acct-a", () => client.codexCatalog());
    await holdUntil(1);
    releaseAll();
    assert.equal((await retry).length, 2);
    assert.equal(modelsRequests.length, 2);
  });

  it("keeps answering with the expired roster when the refresh fails", async () => {
    const first = accountScope.run("acct-a", () => client.codexCatalog());
    await holdUntil(1);
    releaseAll();
    const roster = await first;
    assert.equal(roster.length, 2);
    const realNow = Date.now();
    mock.method(Date, "now", () => realNow + 11 * 60 * 1000);
    modelsStatus = 500;
    const refresh = accountScope.run("acct-a", () => client.codexCatalog());
    await holdUntil(1);
    releaseAll();
    assert.deepEqual(await refresh, roster, "a failed refresh falls back to the roster cached before it expired");
    assert.equal(modelsRequests.length, 2);
    assert.deepEqual(await accountScope.run("acct-a", () => client.codexCatalog()), roster);
    assert.equal(modelsRequests.length, 2, "and that fallback sits in the failure cache");
  });

  it("starts a new lookup after a reset mid-flight and the old one does not drop the new entry", async () => {
    const old = accountScope.run("acct-a", () => client.codexCatalog());
    await holdUntil(1);
    client.resetCodexCaches();
    const fresh = accountScope.run("acct-a", () => client.codexCatalog());
    await holdUntil(2);
    assert.equal(modelsRequests.length, 2, "the reset forgot the in-flight lookup, so the later caller sends its own");
    releaseFirst();
    await old;
    // The old lookup settled; the newer one is still in flight and a third caller must join it.
    // The old lookup also wrote the cache, so move the clock past its TTL to make the joiner reach the in-flight check.
    // A stray extra request would be answered at once, so it shows up in the count instead of hanging.
    const realNow = Date.now();
    mock.method(Date, "now", () => realNow + 11 * 60 * 1000);
    arrivals.on("arrived", releaseFirst);
    try {
      const joiner = accountScope.run("acct-a", () => client.codexCatalog());
      releaseFirst();
      await Promise.all([fresh, joiner]);
    } finally {
      arrivals.off("arrived", releaseFirst);
    }
    assert.equal(modelsRequests.length, 2, "the old lookup's cleanup left the newer entry in place");
  });
});
