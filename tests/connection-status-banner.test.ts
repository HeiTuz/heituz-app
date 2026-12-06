import assert from "node:assert/strict";
import test from "node:test";
import type { Plugin } from "esbuild";
import { loadUiModule } from "./_renderUi.ts";

/**
 * The event stream's state as a band (plan v2 P4 B2a): a lost connection is a blocking error (inverted band, an alert) whose one action is the filled
 * "reconnect" button; a connection coming back is a warning band with nothing to press; nothing is drawn while connected.
 */
const noCss: Plugin = { name: "no-css", setup(build) { build.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })); } };

const load = () => loadUiModule<{ markup(state: string, locale?: string): string }>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { useAppStore } from "./ui/src/store/useAppStore";
  import { ConnectionStatusBanner } from "./ui/src/components/ConnectionStatusBanner.tsx";
  export const markup = (state, locale = "ko") => { Object.assign(useAppStore.getState(), { locale }); return renderToStaticMarkup(createElement(ConnectionStatusBanner, { state, onReconnect() {} })); };
`, [noCss]);

test("connected draws nothing", async () => {
  assert.equal((await load()).markup("connected"), "");
});

test("a lost connection is a blocking error band with a filled reconnect button, and no old toast frame", async () => {
  const html = (await load()).markup("failed");
  assert.match(html, /connection-status--failed/);
  assert.match(html, /data-tone="error"[^>]*data-blocking="true"|data-blocking="true"[^>]*data-tone="error"/, "an inverted band");
  assert.match(html, /role="alert"/, "an error is an alert");
  assert.match(html, /서버 연결이 끊겼어요/);
  assert.match(html, /<button[^>]*data-variant="primary"[^>]*>[\s\S]*?다시 연결/, "the one action is the filled button");
  assert.equal((html.match(/<button/g) ?? []).length, 1);
  assert.doesNotMatch(html, /trash-undo-toast/, "the band no longer borrows the undo toast's frame");
});

test("a connection coming back is a warning band that is not blocking and has nothing to press", async () => {
  const html = (await load()).markup("reconnecting");
  assert.match(html, /connection-status--reconnecting/);
  assert.match(html, /role="status"/);
  assert.match(html, /data-tone="warning"/);
  assert.doesNotMatch(html, /data-blocking/);
  assert.equal((html.match(/<button/g) ?? []).length, 0);
});

test("the band speaks every language of the app", async () => {
  const { markup } = await load();
  const words = new Set<string>();
  for (const locale of ["ko", "en", "zh-Hans", "zh-Hant"]) {
    const html = markup("failed", locale);
    const text = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    assert.ok(text.length > 4, locale);
    words.add(text);
  }
  assert.equal(words.size, 4, "four different texts");
});
