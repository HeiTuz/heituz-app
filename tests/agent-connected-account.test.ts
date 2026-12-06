import { test } from "node:test";
import assert from "node:assert/strict";
import { requestAgentQuestionAnswer } from "../lib/agentQuestionResponder.ts";
import { seedGrokAuth } from "./_grokAuthFixture.ts";

test("Grok agent questions use the connected Grok account without GPT or a CLI", async (t) => {
  const fixture = seedGrokAuth();
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    calls.push(String(input));
    assert.equal(String(input), "https://api.x.ai/v1/chat/completions");
    assert.equal(new Headers(init?.headers).get("authorization"), fixture.bearer);
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "grok-4.6");
    assert.equal(body.messages.at(-1).content, "이 사진에 맞는 조명은?");
    assert.equal(body.tools, undefined);
    return Response.json({ choices: [{ message: { content: "부드러운 창가 빛이 어울립니다." } }], usage: { total_tokens: 12 } });
  });
  try {
    const answer = await requestAgentQuestionAnswer({ grokAuthConfigDir: fixture.configDir, oauthReadyState: "failed" },
      "이 사진에 맞는 조명은?", { provider: "grok", model: "grok-4.6" });
    assert.equal(answer.text, "부드러운 창가 빛이 어울립니다.");
    assert.deepEqual(answer.usage, { total_tokens: 12 });
    assert.equal(calls.length, 1);
  } finally { fixture.cleanup(); }
});
