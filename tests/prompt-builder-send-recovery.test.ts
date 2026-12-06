import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";
import type { PromptBuilderChatRequest, PromptBuilderChatResponse } from "../ui/src/lib/api.ts";
import type { PromptBuilderAttachment } from "../ui/src/store/promptBuilderStore.ts";
import { loadUiModule } from "./_renderUi.ts";

let respond: (request: PromptBuilderChatRequest) => Promise<PromptBuilderChatResponse>;
const requests: PromptBuilderChatRequest[] = [];
const handles = [
  mock.module(new URL("../ui/src/lib/api.ts", import.meta.url).href, {
    namedExports: {
      getPromptBuilderConfig() {},
      putPromptBuilderConfig() {},
      postPromptBuilderChat(request: PromptBuilderChatRequest) {
        requests.push(request);
        return respond(request);
      },
    },
  }),
  mock.module(new URL("../ui/src/i18n/index.ts", import.meta.url).href, {
    namedExports: { t: (key: string) => key },
  }),
];
const { usePromptBuilderStore: store } = await import("../ui/src/store/promptBuilderStore.ts");
const attachment: PromptBuilderAttachment = {
  id: "image", kind: "image", name: "reference.png",
  mimeType: "image/png", size: 3, dataUrl: "data:image/png;base64,YWJj",
};
const success: PromptBuilderChatResponse = {
  provider: "openai", backend: "oauth", requestedBackend: "auto", model: "auto",
  message: { role: "assistant", content: "suggestion" }, usage: null,
};

beforeEach(() => {
  store.setState(store.getInitialState(), true);
  store.setState({ configLoaded: true });
  requests.length = 0;
  respond = async () => { throw new Error("offline"); };
});
after(() => handles.forEach((handle) => handle.restore()));

test("failed send restores the exact draft and attachments without duplicating a retry", async () => {
  const draft = "  original draft\n";
  const previous = { id: "previous", role: "assistant", content: "earlier" } as const;
  store.setState({ draft, attachments: [attachment], messages: [previous] });

  await store.getState().sendMessage({});

  assert.equal(store.getState().draft, draft);
  assert.deepEqual(store.getState().attachments, [attachment]);
  assert.deepEqual(store.getState().messages, [previous]);
  assert.equal(store.getState().error, "offline");
  assert.equal(store.getState().loading, false);
  respond = async () => success;
  await store.getState().sendMessage({});
  assert.deepEqual(requests[1]?.messages.map((message) => message.role), ["assistant", "user"]);
  assert.equal(store.getState().draft, "");
  assert.deepEqual(store.getState().attachments, []);
  assert.equal(store.getState().messages.at(-1)?.content, "suggestion");
});

for (const next of [
  { draft: "new draft", attachments: [] },
  { draft: "", attachments: [{ ...attachment, id: "new-image" }] },
  { draft: " ", attachments: [] },
]) {
  test(`failed send preserves newer input and restores only after it is cleared: ${JSON.stringify(next)}`, async () => {
    let resolvePending!: (value: PromptBuilderChatResponse) => void;
    let rejectPending!: (reason: unknown) => void;
    const pending = {
      promise: new Promise<PromptBuilderChatResponse>((resolve, reject) => { resolvePending = resolve; rejectPending = reject; }),
      resolve: (value: PromptBuilderChatResponse) => resolvePending(value),
      reject: (reason: unknown) => rejectPending(reason),
    };
    respond = () => pending.promise;
    store.setState({ draft: "original", attachments: [attachment] });
    const sending = store.getState().sendMessage({});
    store.setState(next);
    pending.reject(new Error("offline"));

    await sending;

    assert.equal(store.getState().draft, next.draft);
    assert.deepEqual(store.getState().attachments, next.attachments);
    store.getState().restoreFailedSend();
    assert.equal(store.getState().draft, next.draft);
    assert.deepEqual(store.getState().attachments, next.attachments);
    store.setState({ draft: "", attachments: [] });
    store.getState().restoreFailedSend();
    assert.equal(store.getState().draft, "original");
    assert.deepEqual(store.getState().attachments, [attachment]);
    assert.deepEqual(store.getState().messages, []);
  });
}

test("attachment-only failure restores an empty draft rather than the synthetic message", async () => {
  store.setState({ attachments: [attachment] });

  await store.getState().sendMessage({});

  assert.equal(store.getState().draft, "");
  assert.deepEqual(store.getState().attachments, [attachment]);
  assert.deepEqual(store.getState().messages, []);
});

test("manual restoration announces recovery even after a later send cleared the error", async () => {
  const view = await loadUiModule<{ render(): string }>(`
    import { createElement } from "react";
    import { renderToStaticMarkup } from "react-dom/server";
    import { PromptBuilderMessageList } from "./ui/src/components/prompt-builder/PromptBuilderMessageList.tsx";
    import { usePromptBuilderStore } from "./ui/src/store/promptBuilderStore.ts";
    export function render() {
      Object.assign(usePromptBuilderStore.getInitialState(), { error: null, errorSource: "sendRestored" });
      return renderToStaticMarkup(createElement(PromptBuilderMessageList));
    }
  `);

  assert.match(view.render(), /role="alert"/);
});
