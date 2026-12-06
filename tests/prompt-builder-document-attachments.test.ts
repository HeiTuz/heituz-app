import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";
import { attachmentText, normalizeAttachments } from "../lib/promptBuilder/attachments.ts";
import { MAX_TEXT_ATTACHMENT_CHARS } from "../lib/promptBuilder/constants.ts";
import type { PromptBuilderChatRequest } from "../ui/src/lib/api.ts";
import { loadUiModule } from "./_renderUi.ts";

let request: PromptBuilderChatRequest | undefined;
const handles = [
  mock.module(new URL("../ui/src/lib/api.ts", import.meta.url).href, {
    namedExports: {
      getPromptBuilderConfig() {},
      putPromptBuilderConfig() {},
      async postPromptBuilderChat(value: PromptBuilderChatRequest) {
        request = value;
        return { backend: "oauth", message: { content: "done" } };
      },
    },
  }),
  mock.module(new URL("../ui/src/i18n/index.ts", import.meta.url).href, {
    namedExports: { t: (key: string) => key },
  }),
];
const { usePromptBuilderStore: store } = await import("../ui/src/store/promptBuilderStore.ts");

beforeEach(() => {
  store.setState(store.getInitialState(), true);
  store.setState({ configLoaded: true });
  request = undefined;
});
after(() => handles.forEach((handle) => handle.restore()));

test("text MIME types and document extensions reach the provider with their contents", async () => {
  for (const [name, type] of [
    ["notes.bin", "text/plain"], ["brief.TXT", ""], ["brief.md", ""],
    ["table.csv", "application/octet-stream"], ["data.json", "application/json"],
    ["settings.yaml", ""], ["empty.txt", "text/plain"],
  ]) {
    store.setState({ attachments: [], messages: [] });
    const text = name === "empty.txt" ? "" : `document body: ${name}`;
    await store.getState().addAttachments([new File([text], name, { type })]);
    await store.getState().sendMessage({});

    const normalized = normalizeAttachments(request?.messages[0]?.attachments);
    assert.equal(normalized?.[0]?.kind, "text", name);
    assert.equal(normalized?.[0]?.text, text, name);
    if (text) assert.ok(attachmentText(normalized).includes(text), name);
  }
});

test("oversized documents retain a truncation notice through the server character limit", async () => {
  const text = "x".repeat(MAX_TEXT_ATTACHMENT_CHARS);
  await store.getState().addAttachments([
    new File([text], "exact.txt"), new File([text + "omitted tail"], "long.txt"),
    new File(["binary content"], "document.pdf", { type: "application/pdf" }),
    new File(["binary content"], "document.docx"),
  ]);
  await store.getState().sendMessage({});

  const normalized = normalizeAttachments(request?.messages[0]?.attachments);
  assert.equal(normalized?.[0]?.text, text);
  const truncated = normalized?.[1]?.text;
  assert.equal(truncated?.length, MAX_TEXT_ATTACHMENT_CHARS);
  assert.ok(truncated?.endsWith("promptBuilder.attachmentTruncated"));
  assert.equal(truncated?.includes("omitted tail"), false);
  assert.deepEqual(normalized?.slice(2).map((item) => [item.kind, item.text]),
    [["file", undefined], ["file", undefined]]);
});

test("draft and sent attachments show delivery notices only for unsupported or truncated documents", async () => {
  const view = await loadUiModule<{ render(kind: string, textTruncated: boolean): string; labels(): string[] }>(`
    import { createElement, Fragment } from "react";
    import { t } from "./ui/src/i18n/index.ts";
    export const labels = () => [t("promptBuilder.attachmentNameOnly"), t("promptBuilder.attachmentTruncated")];
    import { renderToStaticMarkup } from "react-dom/server";
    import { PromptBuilderAttachmentTray } from "./ui/src/components/prompt-builder/PromptBuilderAttachments.tsx";
    import { PromptBuilderMessage } from "./ui/src/components/prompt-builder/PromptBuilderMessage.tsx";
    import { usePromptBuilderStore } from "./ui/src/store/promptBuilderStore.ts";
    export function render(kind, textTruncated) {
      const attachments = [{ id: "doc", kind, name: "brief", mimeType: "", size: 1, textTruncated }];
      Object.assign(usePromptBuilderStore.getInitialState(), { attachments });
      return renderToStaticMarkup(createElement(Fragment, null,
        createElement(PromptBuilderAttachmentTray),
        createElement(PromptBuilderMessage, { message: { id: "sent", role: "user", content: "read", attachments } })));
    }
  `);

  const [nameOnly, truncated] = view.labels();
  assert.equal(view.render("file", false).split(nameOnly).length - 1, 2);
  assert.equal(view.render("text", true).split(truncated).length - 1, 2);
  for (const kind of ["text", "image"]) {
    const html = view.render(kind, false);
    assert.equal(html.includes(nameOnly) || html.includes(truncated), false, kind);
  }
});
