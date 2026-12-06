import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";
import { PERSISTED_KEYS, SIGN_IN_NUDGE_DISMISSED_STORAGE_KEY } from "../ui/src/store/persistenceRegistry.ts";

// The HeiTuz sign-in suggestion on the home screen: only a credit answer of signedOut asks for it, under the connect action when no
// account is connected and as one dismissible line when one is. The component and the answer branch are the real ones.
interface Rendered {
  account(connection: unknown, plan: unknown): string;
}

const NONE = { state: "disconnected" };
const CONNECTED = { state: "connected", lanes: ["ChatGPT"] };
const SIGNED_OUT = { state: "signedOut" };
const ready = { state: "ready", accountId: "acct_1" };

async function load(): Promise<Rendered> {
  return loadUiModule<Rendered>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { HomeConnectCards } from "./ui/src/components/home/HomeAccount.tsx";
    import { statusOfConnection } from "./tests/_homeStatus.ts";
    export const account = (connection, plan) => renderToStaticMarkup(createElement(HomeConnectCards, { connection, credits: null, plan, status: statusOfConnection(connection) }));`);
}

const nudgeOf = (html: string): string | null => html.match(/data-sign-in-nudge="(\w+)"/)?.[1] ?? null;

test("no account connected and signed out: the line sits inside the connect card, after the connect action", async () => {
  const html = (await load()).account(NONE, SIGNED_OUT);
  assert.equal(nudgeOf(html), "connect");
  assert.ok(html.indexOf("home-connect__action") < html.indexOf("data-sign-in-nudge"), "the connect action stays first");
  assert.equal((html.match(/home-connect__nudge-dismiss/g) ?? []).length, 0, "the line under the connect action is not dismissible");
});

test("a connected account and signed out: one dismissible line", async () => {
  const html = (await load()).account(CONNECTED, SIGNED_OUT);
  assert.equal(nudgeOf(html), "account");
  assert.equal((html.match(/home-connect__nudge-dismiss/g) ?? []).length, 1);
});

test("signed in, loading, failed or unavailable: nothing, with or without a connected account", async () => {
  const view = await load();
  for (const plan of [ready, null, { state: "error", code: "CREDIT_PLAN_READ_FAILED" }, { state: "unavailable" }]) {
    for (const connection of [NONE, CONNECTED]) {
      assert.equal(nudgeOf(view.account(connection, plan)), null, JSON.stringify([connection.state, plan]));
    }
  }
});

test("a dismissed account line stays gone on the next render, the connect line is unaffected", async () => {
  const store = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) },
  });
  try {
    const view = await load();
    assert.equal(nudgeOf(view.account(CONNECTED, SIGNED_OUT)), "account");
    store.set(SIGN_IN_NUDGE_DISMISSED_STORAGE_KEY, "1");
    assert.equal(nudgeOf(view.account(CONNECTED, SIGNED_OUT)), null);
    assert.equal(nudgeOf(view.account(NONE, SIGNED_OUT)), "connect");
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test("the dismissal key is registered, appended at the end", () => {
  assert.equal(SIGN_IN_NUDGE_DISMISSED_STORAGE_KEY, "imggen2.signInNudgeDismissed.v1");
  assert.equal(PERSISTED_KEYS[27], SIGN_IN_NUDGE_DISMISSED_STORAGE_KEY);
});
