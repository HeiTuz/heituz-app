import assert from "node:assert/strict";
import test from "node:test";
import { classifyDispatchError } from "../lib/engine/classify.ts";
import { errorCodeFrom } from "../lib/generationErrors.ts";
import { isGrokTokenRejection } from "../lib/grokRuntime.ts";
import { upstreamErrorText } from "../lib/grokImageCore.ts";

/**
 * How a failure of a connected account (ChatGPT, Grok) is recorded in the ledger, and which code the user is told about (P7).
 * "failed" frees the wish (nothing was made or billed: the account never took the request); "unknown" holds it until the user has
 * looked, because the provider may have finished the work. The two are never mixed up in the cheap direction (unknown for a refusal
 * only asks the user to look; failed for a lost answer would pay twice).
 */

const context = { canceled: false, hasTaskId: false, supportsReconcile: false, submitted: true };
const classify = (fields: Record<string, unknown>) => classifyDispatchError(Object.assign(new Error("failure"), fields), context).state;

test("a login that is missing, expired or could not be renewed is raised before anything is sent, so it is failed whatever status carries it", () => {
  for (const [code, status] of [
    ["OAUTH_SESSION_REQUIRED", 401], ["OAUTH_SESSION_EXPIRED", 401], ["AUTH_CHATGPT_REQUIRED", 401], ["AUTH_CHATGPT_EXPIRED", 401],
    ["OAUTH_REFRESH_UNAVAILABLE", 503], ["OAUTH_UNAVAILABLE", 503],
    ["GROK_AUTH_REQUIRED", 401], ["GROK_AUTH_REFRESH_FAILED", 502], ["GROK_AUTH_FAILED", 502],
  ] as const) assert.equal(classify({ code, status }), "failed", code);
});

test("the usage limit of an account is a refusal: failed, free to try again later", () => {
  for (const code of ["OAUTH_RATE_LIMITED", "GROK_RATE_LIMITED"]) assert.equal(classify({ code, status: 429 }), "failed", code);
});

test("a timeout or a lost answer is unknown, with or without a code that sounds like a client error", () => {
  assert.equal(classify({ code: "OAUTH_IMAGE_TIMEOUT", status: 408 }), "unknown");
  assert.equal(classify({ code: "NETWORK_FAILED", status: 502 }), "unknown");
  assert.equal(classify({ code: "UPSTREAM_5XX", status: 503 }), "unknown");
  assert.equal(classify({ code: "GROK_UPSTREAM_ERROR", status: 502 }), "unknown");
  assert.equal(classify({ status: 408 }), "unknown");
});

test("a 408 reaches the user as a timeout (an unknown outcome), never as an invalid request that is safe to send again", () => {
  assert.equal(errorCodeFrom({ status: 408, message: "GPT OAuth returned 408" }), "OAUTH_IMAGE_TIMEOUT");
  assert.equal(errorCodeFrom({ status: 400, message: "bad size" }), "INVALID_REQUEST");
  assert.equal(errorCodeFrom({ status: 429, code: "OAUTH_RATE_LIMITED", message: "limit" }), "OAUTH_RATE_LIMITED");
  assert.equal(errorCodeFrom({ status: 401, code: "AUTH_CHATGPT_REQUIRED", message: "x" }), "AUTH_CHATGPT_REQUIRED");
});

test("only a 401 or a 403 with explicit stale-token evidence can refresh Grok auth", () => {
  assert.equal(isGrokTokenRejection({ code: "GROK_AUTH_FAILED", upstreamStatus: 401 }), true);
  assert.equal(isGrokTokenRejection({ code: "GROK_AUTH_FAILED", upstreamStatus: 403 }), false);
  assert.equal(isGrokTokenRejection({ code: "GROK_AUTH_FAILED", upstreamStatus: 403, message: "[WKE=unauthenticated: stale]" }), true);
  assert.equal(isGrokTokenRejection({ code: "GROK_AUTH_FAILED", upstreamStatus: 403, message: "OAuth2 access token could not be validated" }), true);
  assert.equal(isGrokTokenRejection({ code: "GROK_RATE_LIMITED", upstreamStatus: 401 }), false);
  assert.equal(isGrokTokenRejection(null), false);
});

test("an error body is read as words whatever shape xAI used, never as [object Object]", () => {
  assert.equal(upstreamErrorText('{"error":"plain words"}', 401), "plain words");
  assert.equal(upstreamErrorText('{"error":{"message":"nested words","code":"x"}}', 401), "nested words");
  assert.equal(upstreamErrorText('{"message":"top-level words"}', 400), "top-level words");
  assert.equal(upstreamErrorText("not json at all", 502), "not json at all");
  assert.equal(upstreamErrorText("", 504), "HTTP 504");
  assert.equal(upstreamErrorText('{"error":{"code":1}}', 500).includes("[object"), false);
});
