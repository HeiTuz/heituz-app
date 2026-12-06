import assert from "node:assert/strict";
import { test } from "node:test";
import { withJobTrackingUi } from "./_jobTrackingUiFixture.ts";

test("prompt save rejects a failed request and retries the same input through the real store", () => withJobTrackingUi(async (f) => {
  const store = f.runtime.useAppStore;
  const payload = { name: "이름", text: "본문", tags: ["태그"], mode: "direct" as const };
  const saved = { id: "prompt-1", ...payload };
  let fail = true;
  f.route("POST", "/api/prompts", ({ body }) => {
    assert.deepEqual(body, payload);
    return fail ? Response.json({ error: "합성 저장 실패" }, { status: 500 })
      : Response.json({ prompt: saved });
  });
  f.route("GET", "/api/prompts", () => Response.json({ prompts: [saved], folders: [] }));
  await assert.rejects(store.getState().savePromptToLibrary(payload));
  assert.deepEqual(store.getState().promptLibrary.prompts, []);
  fail = false;
  await store.getState().savePromptToLibrary(payload);
  assert.deepEqual(store.getState().promptLibrary.prompts, [saved]);
  assert.equal(f.requests.filter(request => request.method === "POST" && request.url.includes("/api/prompts")).length, 2);
}));
