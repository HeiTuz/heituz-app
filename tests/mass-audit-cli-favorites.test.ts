import assert from "node:assert/strict";
import { test } from "node:test";
import history from "../bin/commands/history.js";
import list from "../bin/commands/ls.js";

test("CLI favorites registered on two pages remain visible through ls --all", async (t) => {
  const favorites = new Map<string, Set<string>>();
  const base = "http://127.0.0.1:31999";
  const flags = ["--json", "--server", base];
  t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, base);
    if (url.pathname === "/api/health") return Response.json({ app: "imggen2", ok: true });
    const browser = new Headers(init?.headers).get("x-imggen2-browser-id") ?? "";
    if (url.pathname === "/api/history/favorite") {
      assert.ok(browser);
      const { filename } = JSON.parse(String(init?.body));
      const entries = favorites.get(browser) ?? new Set<string>();
      entries.add(filename);
      favorites.set(browser, entries);
      return Response.json({ isFavorite: true });
    }
    assert.equal(url.pathname, "/api/history");
    const filename = url.searchParams.has("before") ? "second.png" : "first.png";
    const items = favorites.get(browser)?.has(filename) ? [{ filename, isFavorite: true }] : [];
    return Response.json({ items, nextCursor: filename === "first.png"
      ? { before: 100, beforeFilename: filename } : null });
  });
  let stdout = "";
  const originalWrite = process.stdout.write.bind(process.stdout);
  const capture = t.mock.method(process.stdout, "write", (chunk: string | Uint8Array) => {
    if (typeof chunk !== "string") return originalWrite(chunk);
    stdout += chunk;
    return true;
  });
  try {
    await history(["favorite", "first.png", ...flags]);
    await history(["favorite", "second.png", ...flags]);
    stdout = "";
    await list(["--favorites", "--all", "--count", "1", ...flags]);
    const result = JSON.parse(stdout);
    assert.deepEqual(result.items, [
      { filename: "first.png", isFavorite: true },
      { filename: "second.png", isFavorite: true },
    ]);
    assert.equal(result.nextCursor, null);
  } finally {
    capture.mock.restore();
  }
});
