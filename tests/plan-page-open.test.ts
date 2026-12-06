import assert from "node:assert/strict";
import { test } from "node:test";
import { httpsAddressOf, openPlanPageWith, type PlanPageDeps } from "../ui/src/lib/planPageOpen.ts";

/** Opening the web payment page with the browser and the cloud answer handed in: what the app may conclude from each. */
const REQUEST = { intent: "addon" } as const;
const URL_OK = "https://pay.example.test/account/plan";
const deps = (over: Partial<PlanPageDeps> = {}): PlanPageDeps => ({ requestLink: async () => ({ url: URL_OK }), openWindow: () => ({ closed: false }), ...over });

test("a window that came back is opened, and the address is the one the server gave", async () => {
  const seen: string[] = [];
  const result = await openPlanPageWith(deps({ openWindow: (url) => { seen.push(url); return { closed: false }; } }), REQUEST);
  assert.deepEqual(result, { kind: "opened" }); assert.deepEqual(seen, [URL_OK]);
});

test("no window back (a blocked pop-up, or the desktop shell) is unconfirmed, not failed, and keeps the address", async () => {
  assert.deepEqual(await openPlanPageWith(deps({ openWindow: () => null }), REQUEST), { kind: "unconfirmed", url: URL_OK });
  assert.deepEqual(await openPlanPageWith(deps({ openWindow: () => ({ closed: true }) }), REQUEST), { kind: "unconfirmed", url: URL_OK });
});

test("a window call that throws is a failure that still carries the address", async () => {
  const result = await openPlanPageWith(deps({ openWindow: () => { throw new Error("blocked"); } }), REQUEST);
  assert.deepEqual(result, { kind: "failed", url: URL_OK });
});

test("no address, a request that fails, or a non-https address fails without opening anything", async () => {
  let opened = 0;
  const open = () => { opened += 1; return { closed: false }; };
  for (const requestLink of [async () => ({}), async () => null, async () => ({ url: "" }), async () => ({ url: "http://pay.example.test/x" }),
    async () => ({ url: "javascript:alert(1)" }), async () => ({ url: "not a url" }), async () => { throw new Error("502"); }]) {
    assert.deepEqual(await openPlanPageWith(deps({ requestLink, openWindow: open }), REQUEST), { kind: "failed" });
  }
  assert.equal(opened, 0);
});

test("only an https address passes the check", () => {
  assert.equal(httpsAddressOf(URL_OK), URL_OK);
  for (const value of ["http://a.test", "file:///etc/passwd", "ftp://a.test", "", undefined, 3]) assert.equal(httpsAddressOf(value), null);
});

test("with the desktop shell's answer, that answer decides and no window is opened by the page", async () => {
  let windows = 0;
  const openWindow = () => { windows += 1; return null; };
  const shellSays = (answer: () => Promise<{ ok: boolean }>) => deps({ openWindow, openExternalPage: answer });
  assert.deepEqual(await openPlanPageWith(shellSays(async () => ({ ok: true })), REQUEST), { kind: "opened" });
  assert.deepEqual(await openPlanPageWith(shellSays(async () => ({ ok: false })), REQUEST), { kind: "failed", url: URL_OK });
  assert.deepEqual(await openPlanPageWith(shellSays(async () => { throw new Error("ipc"); }), REQUEST), { kind: "failed", url: URL_OK });
  assert.equal(windows, 0);
});

test("the shell is not asked about an address that is not https", async () => {
  let asked = 0;
  const result = await openPlanPageWith(deps({ requestLink: async () => ({ url: "http://pay.example.test/x" }), openExternalPage: async () => { asked += 1; return { ok: true }; } }), REQUEST);
  assert.deepEqual(result, { kind: "failed" }); assert.equal(asked, 0);
});
