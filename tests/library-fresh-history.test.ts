import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadRealStorePage } from "./_realStorePage.ts";
import { countKind, emptyReason } from "../ui/src/components/library/emptyReason.ts";
import { loadUiModule } from "./_renderUi.ts";

/**
 * What the library lists comes from the history the app read at launch. A result the server saved afterwards (an import, another
 * window, the CLI) was missing until a reload; opening the library now asks the server for what is newer. Also, the library's
 * words for an empty list and for its count.
 */

interface Page {
  /** The store's history filenames after the library asked the server, given what the server answers (newest first). */
  refreshed(opts: { known: string[]; server: string[]; failing?: boolean }): Promise<{ filenames: string[]; urls: string[] }>;
}

const load = (): Promise<Page> => loadRealStorePage<Page>(`
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { refreshHistoryFromServer } from "./ui/src/store/storeHistoryRefresh";
  const entry = (filename, createdAt) => ({ filename, url: "/generated/" + filename, createdAt, kind: "imported", sessionId: null, provider: "oauth" });
  export async function refreshed({ known, server, failing }) {
    const at = (name) => 1_000_000 + Number(name.replace(/\\D/g, "")) * 1000;
    useAppStore.setState({ history: known.map((name) => ({ image: "/generated/" + name, url: "/generated/" + name, filename: name, createdAt: at(name) })) });
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      if (failing) return new Response("{}", { status: 503, headers: { "content-type": "application/json" } });
      const since = Number(new URL(String(url), "http://app.invalid").searchParams.get("since") ?? 0);
      const items = server.map((name) => entry(name, at(name))).filter((item) => item.createdAt > since);
      return new Response(JSON.stringify({ items, nextCursor: null }), { status: 200, headers: { "content-type": "application/json" } });
    };
    await refreshHistoryFromServer(useAppStore.setState, useAppStore.getState);
    return { filenames: useAppStore.getState().history.map((item) => item.filename), urls };
  }
`);

test("opening the library brings in results the server saved after the app read its history", async () => {
  const page = await load();
  const empty = await page.refreshed({ known: [], server: ["r-3.png", "r-2.png", "r-1.png"] });
  assert.deepEqual(empty.filenames, ["r-3.png", "r-2.png", "r-1.png"], "an app that started with nothing lists all of them");
  assert.match(empty.urls[0]!, /since=0/);
  const some = await page.refreshed({ known: ["r-2.png", "r-1.png"], server: ["r-4.png", "r-3.png", "r-2.png", "r-1.png"] });
  assert.deepEqual(some.filenames, ["r-4.png", "r-3.png", "r-2.png", "r-1.png"], "only the newer ones are added, in front, once");
  assert.match(some.urls[0]!, /since=\d+/);
  const same = await page.refreshed({ known: ["r-1.png"], server: ["r-1.png"] });
  assert.deepEqual(same.filenames, ["r-1.png"], "nothing new changes nothing");
});

test("a server that does not answer leaves the history as it was", async () => {
  const page = await load();
  const failed = await page.refreshed({ known: ["r-1.png"], server: ["r-2.png", "r-1.png"], failing: true });
  assert.deepEqual(failed.filenames, ["r-1.png"]);
});

test("an empty list names what emptied it: nothing made, a filter, the favourites filter, the session range", () => {
  const base = { hasAny: true, rangeHasAny: true, query: "", favoritesOnly: false, scopeLimited: false, bySession: false };
  assert.equal(emptyReason({ ...base, hasAny: false, rangeHasAny: false }), "none");
  assert.equal(emptyReason({ ...base, query: " 고양이 " }), "filter");
  assert.equal(emptyReason({ ...base, favoritesOnly: true }), "favorites");
  assert.equal(emptyReason({ ...base, query: "a", favoritesOnly: true }), "filter", "the text filter is named first");
  assert.equal(emptyReason({ ...base, bySession: true, scopeLimited: true, rangeHasAny: false }), "scope");
  assert.equal(emptyReason({ ...base, bySession: true, scopeLimited: true, favoritesOnly: true }), "favorites", "the range has results, so the favourites filter emptied it");
  assert.equal(emptyReason({ ...base, bySession: true }), "sessions");
});

test("a range with nothing in it is named before a filter, since lifting the filter would not help", () => {
  const base = { hasAny: true, rangeHasAny: false, query: "", favoritesOnly: false, scopeLimited: true, bySession: true };
  assert.equal(emptyReason({ ...base, favoritesOnly: true }), "scope");
  assert.equal(emptyReason({ ...base, query: "a" }), "scope");
});

test("the empty-shelf hint does not name removed result actions, in every language", () => {
  const dir = new URL("../ui/src/i18n/", import.meta.url);
  for (const locale of ["en", "ko", "zh-Hans", "zh-Hant"]) {
    const messages = JSON.parse(readFileSync(new URL(`${locale}.json`, dir), "utf8")) as { result: { more: string }; chain: { saveToAssets: string }; assets: { emptyBody: string } };
    const hint = messages.assets.emptyBody;
    assert.ok(!hint.includes(messages.result.more), `${locale}: the hint does not name the removed menu path`);
    assert.ok(!hint.includes(messages.chain.saveToAssets), `${locale}: the hint does not name the removed save button`);
    assert.ok(hint.trim().length > 0, `${locale}: the retained empty state still has an explanation`);
  }
});

test("the header count says what it counts", () => {
  assert.equal(countKind({ filtered: false, scopeLimited: false }), "all");
  assert.equal(countKind({ filtered: true, scopeLimited: false }), "filtered");
  assert.equal(countKind({ filtered: false, scopeLimited: true }), "scope");
  assert.equal(countKind({ filtered: true, scopeLimited: true }), "filtered", "a filter is the more specific thing to say");
});

test("the range choice is offered only for sessions and falls back to all without a current session", async () => {
  // The range narrows what the server is asked for in the by-session view and nothing else. In the date view the same control
  // would change nothing while its label claimed a range, so it is not drawn there.
  const nav = await loadUiModule<{ draw(groupBy: "date" | "session", sessionId: string | null, scope: string): string }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { ResultsNav } from "./ui/src/components/library/ResultsNav.tsx";
    const noop = () => {};
    export const draw = (groupBy, sessionId, scope) => renderToStaticMarkup(createElement(ResultsNav, { results: {
      groupBy, setGroupBy: noop, currentSessionId: sessionId, activeScope: scope,
      filters: { query: "", setQuery: noop, favoritesOnly: false, setFavoritesOnly: noop },
    } }));
  `);
  const byDate = nav.draw("date", "s-1", "current-session");
  assert.ok(byDate.includes("gallery__group-toggle"), "the grouping choice is there");
  assert.ok(!byDate.includes("gallery__scope"), "the date view has no range choice");
  const bySession = nav.draw("session", "s-1", "current-session");
  assert.match(bySession, /value="current-session" selected=""/, "the current session is selected when it exists");
  const imported = nav.draw("session", null, "all");
  assert.match(imported, /value="current-session" disabled=""/, "the missing session is unavailable");
  assert.match(imported, /value="all" selected=""/, "the full list remains selectable");
});
