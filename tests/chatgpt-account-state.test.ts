/**
 * chatgptAccountState: status × transport × session-file combinations.
 *
 * server.ts sets oauthReadyState = "ready" for the native transport regardless of
 * whether a session file exists, so "ready" must additionally mean "a readable
 * session exists" there. Proxy/unset transports keep their session on the external
 * proxy, so the local files say nothing about connectivity and "ready" stands.
 * readSession is injected, so these are pure unit tests — no filesystem access.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { chatgptAccountState } from "../lib/chatgptAccountState.ts";

const session = {} as unknown;
const readSession = { returns: (value: unknown) => () => value };
const withSession = readSession.returns(session);
const withoutSession = readSession.returns(null);

test("native transport with a readable session is ready", () => {
  assert.equal(
    chatgptAccountState({ oauthReadyState: "ready", oauthTransport: "native" }, withSession),
    "ready",
  );
});

test("native transport with no readable session is login_required even though oauthReadyState is ready", () => {
  assert.equal(
    chatgptAccountState({ oauthReadyState: "ready", oauthTransport: "native" }, withoutSession),
    "login_required",
  );
});

test("proxy transport ignores local session files: the external proxy owns the session", () => {
  assert.equal(
    chatgptAccountState({ oauthReadyState: "ready", oauthTransport: "proxy" }, withoutSession),
    "ready",
  );
});

test("unset transport ignores local session files (proxy default)", () => {
  assert.equal(
    chatgptAccountState({ oauthReadyState: "ready" }, withoutSession),
    "ready",
  );
});

test("starting and unset readiness are unknown regardless of transport or session", () => {
  assert.equal(chatgptAccountState({ oauthReadyState: "starting", oauthTransport: "native" }, withSession), "unknown");
  assert.equal(chatgptAccountState({ oauthReadyState: "starting", oauthTransport: "native" }, withoutSession), "unknown");
  assert.equal(chatgptAccountState({ oauthReadyState: undefined, oauthTransport: "native" }, withoutSession), "unknown");
  assert.equal(chatgptAccountState({ oauthReadyState: "starting", oauthTransport: "proxy" }, withSession), "unknown");
});

test("failed and disabled readiness are login_required regardless of transport or session", () => {
  assert.equal(chatgptAccountState({ oauthReadyState: "failed", oauthTransport: "native" }, withSession), "login_required");
  assert.equal(chatgptAccountState({ oauthReadyState: "failed", oauthTransport: "proxy" }, withoutSession), "login_required");
  assert.equal(chatgptAccountState({ oauthReadyState: "disabled", oauthTransport: "native" }, withoutSession), "login_required");
  assert.equal(chatgptAccountState({ oauthReadyState: "disabled", oauthTransport: "proxy" }, withSession), "login_required");
});
