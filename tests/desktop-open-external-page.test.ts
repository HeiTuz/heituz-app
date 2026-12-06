import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import { openExternalPage } from "../desktop/lib/open-external-page.mjs";
import { isLocalServerUrl } from "../desktop/lib/window-open.mjs";

/** The payment page hand-off from the served UI to the system browser: the main process answers whether it worked. */
const SERVER = "http://127.0.0.1:47333";
const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
const { registerIpc } = runInNewContext(
  readFileSync("desktop/lib/ipc.mjs", "utf8").replace(/^import .*;$/gm, "").replace("export function", "function") + "; ({ registerIpc })",
  { URL, process: { env: {} }, BrowserWindow: {}, app: {}, shell: {}, isLocalServerUrl, ipcMain: { handle: (name: string, fn: (event: unknown) => unknown) => handlers.set(name, fn) } },
);
const served = { senderFrame: { url: SERVER + "/" } };

function register(shell: { openExternal(url: string): Promise<void> }) {
  handlers.clear();
  registerIpc({ settingsStore: {}, supervisor: { url: SERVER }, info: {}, actions: { openExternalPage: (url: string) => openExternalPage(shell, url) } });
  return handlers.get("desktop:open-external-page")!;
}

describe("desktop:open-external-page", () => {
  it("opens an https address and says it worked", async () => {
    const opened: string[] = [];
    const handle = register({ openExternal: async (url) => { opened.push(url); } });
    assert.equal(JSON.stringify(await handle(served, "https://pay.example.test/plan")), JSON.stringify({ ok: true }));
    assert.deepEqual(opened, ["https://pay.example.test/plan"]);
  });

  it("passes a failed openExternal on as ok: false", async () => {
    const handle = register({ openExternal: async () => { throw new Error("no handler"); } });
    assert.equal(JSON.stringify(await handle(served, "https://pay.example.test/plan")), JSON.stringify({ ok: false, reason: "open-failed" }));
  });

  it("refuses every address that is not https without touching the shell", async () => {
    let touched = 0;
    const handle = register({ openExternal: async () => { touched += 1; } });
    for (const url of ["http://pay.example.test/x", "file:///etc/passwd", "javascript:alert(1)", "slack://open", "not a url", "", null, undefined, 7]) {
      assert.equal(JSON.stringify(await handle(served, url)), JSON.stringify({ ok: false, reason: "not-https" }), String(url));
    }
    assert.equal(touched, 0);
  });

  it("answers the local server and bundled pages only, and stays off the offline preview allow list", () => {
    const handle = register({ openExternal: async () => undefined });
    assert.ok(handle({ senderFrame: { url: "file:///desktop/pages/settings.html" } }, "https://pay.example.test/x"));
    for (const url of ["https://example.com/", "http://127.0.0.1:4444/"]) {
      assert.throws(() => handle({ senderFrame: { url } }, "https://pay.example.test/x"), /untrusted sender/);
    }
    const ipc = readFileSync("desktop/lib/ipc.mjs", "utf8");
    const line = ipc.split(String.fromCharCode(10)).find((l) => l.includes('"desktop:open-external-page"') && l.includes("handle("));
    assert.ok(line?.includes("{ allowServed: true }"));
    const allowList = ipc.slice(ipc.indexOf("IMGGEN2_OFFLINE_PREVIEW"), ipc.indexOf("return fn(e"));
    assert.ok(!allowList.includes("open-external-page"), "not on the offline preview allow list");
  });

  it("is exposed to the served UI bridge only", () => {
    const preload = readFileSync("desktop/preload.cjs", "utf8");
    const [bundled, servedBridge] = preload.split("} else {");
    assert.ok(!bundled!.includes("open-external-page"));
    assert.ok(servedBridge!.includes('openExternalPage: (url) => ipcRenderer.invoke("desktop:open-external-page", url)'));
  });
});
