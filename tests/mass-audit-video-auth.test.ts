import test from "node:test";
import assert from "node:assert/strict";

import { postVideoEdit } from "../ui/src/lib/videoEditRequest.ts";
import { LAN_AUTH_REQUIRED_EVENT } from "../ui/src/lib/lanSession.ts";

// CRE-04: the video edit client must travel the common transport. A LAN session loss
// has to reach the shared auth gate, which is what opens the studio re-auth screen.

test("a LAN 401 during a video edit opens the re-auth gate and blocks the next edit", async () => {
  const origin = "http://localhost:47333";
  const studio = Object.assign(new EventTarget(), { location: { href: origin + "/", origin } });
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const authEvents: string[] = [];
  const calls: { url: string; init?: RequestInit }[] = [];
  globalThis.window = studio as unknown as Window & typeof globalThis;
  studio.addEventListener(LAN_AUTH_REQUIRED_EVENT, (event) => { authEvents.push(event.type); });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ error: { code: "LAN_TOKEN_REQUIRED" } }), {
      status: 401, headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
  try {
    const controller = new AbortController();
    const first = await postVideoEdit(
      { videoUrl: "owned.mp4", prompt: "trim", model: "grok-imagine-video" }, controller.signal,
    ).then(() => assert.fail("the LAN denial must reject"), (error) => error);
    assert.equal(first.code, "LAN_TOKEN_REQUIRED");
    assert.equal(first.status, 401);
    assert.deepEqual(authEvents, [LAN_AUTH_REQUIRED_EVENT], "the studio re-auth gate must open");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "/api/video/edit");
    assert.equal(calls[0].init?.method, "POST");
    assert.equal(calls[0].init?.signal, controller.signal);

    const second = await postVideoEdit(
      { videoUrl: "owned.mp4", prompt: "trim" }, controller.signal,
    ).then(() => assert.fail("a locked studio session must refuse"), (error) => error);
    assert.equal(second.code, "LAN_TOKEN_REQUIRED");
    assert.equal(calls.length, 1, "an expired studio session must not send another edit");
  } finally {
    globalThis.window = previousWindow;
    globalThis.fetch = previousFetch;
  }
});
