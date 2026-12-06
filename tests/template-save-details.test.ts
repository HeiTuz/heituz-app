import assert from "node:assert/strict";
import { test } from "node:test";
import { askTemplateDetails, attachConfirmHost, settleConfirm } from "../ui/src/lib/confirmQueue.ts";
import { saveTemplateDialog } from "../ui/src/lib/manageDialogModel.ts";
import { pickTemplateThumbnail } from "../ui/src/lib/templateThumbnail.ts";
import type { GraphNode } from "../ui/src/store/storeTypes.ts";

/**
 * Saving the current workflow as a template: the cover image is picked from the canvas (later nodes win) and the save dialog
 * asks for a name plus an optional description. Nothing is picked or asked without the graph or a dialog host to answer.
 */

function node(id: string, data: Record<string, unknown>, type = "imageNode"): GraphNode {
  return { id, position: { x: 0, y: 0 }, data, type } as unknown as GraphNode;
}

test("pickTemplateThumbnail prefers the last node with a servable result image", () => {
  const nodes = [
    node("a", { imageUrl: "/generated/first/one.png" }),
    node("b", { imageUrl: "/generated/second/two.png" }),
  ];
  assert.equal(pickTemplateThumbnail(nodes), "/generated/second/two.png");
});

test("pickTemplateThumbnail falls back to the node's own image when the first batch image is not a /generated/ file", () => {
  const nodes = [node("a", { imageUrl: "/generated/own/own.png", batchImages: [{ nodeId: "a", url: "blob:http://localhost/1" }] })];
  assert.equal(pickTemplateThumbnail(nodes), "/generated/own/own.png");
});

test("pickTemplateThumbnail prefers the first batch image over the node's own imageUrl", () => {
  const nodes = [
    node("a", {
      imageUrl: "/generated/own/own.png",
      batchImages: [
        { nodeId: "a", url: "/generated/batch/first.png" },
        { nodeId: "a", url: "/generated/batch/second.png" },
      ],
    }),
  ];
  assert.equal(pickTemplateThumbnail(nodes), "/generated/batch/first.png");
});

test("pickTemplateThumbnail skips text, mpw, reference, save and video nodes", () => {
  const candidates = [
    node("text", { imageUrl: "/generated/text/t.png" }, "textNode"),
    node("mpw", { imageUrl: "/generated/mpw/m.png", nodeType: "mpw" }),
    node("ref", { imageUrl: "/generated/ref/r.png", nodeType: "element-reference" }),
    node("save", { imageUrl: "/generated/save/s.png", nodeType: "image-save" }),
    node("video", { imageUrl: "/generated/video/v.png", video: { duration: 5 } }),
  ];
  for (const only of candidates) {
    assert.equal(pickTemplateThumbnail([only]), undefined, `${only.id} node must not be a cover source`);
  }
  // A later excluded node does not hide an earlier eligible image.
  const nodes = [node("good", { imageUrl: "/generated/good/g.png" }), node("save", { imageUrl: "/generated/save/s.png", nodeType: "image-save" })];
  assert.equal(pickTemplateThumbnail(nodes), "/generated/good/g.png");
});

test("pickTemplateThumbnail ignores URLs outside /generated/ and returns undefined with no candidate", () => {
  const remote = [node("a", { imageUrl: "https://cdn.example.com/x/y.png" })];
  assert.equal(pickTemplateThumbnail(remote), undefined, "absolute URLs are not servable covers");
  const dataUri = [node("a", { imageUrl: "data:image/png;base64,AAAA" })];
  assert.equal(pickTemplateThumbnail(dataUri), undefined, "data URIs are not servable covers");
  assert.equal(pickTemplateThumbnail([]), undefined, "an empty canvas has no cover");
  const empty = [node("a", { imageUrl: null })];
  assert.equal(pickTemplateThumbnail(empty), undefined, "a node with no result image has no cover");
});

test("askTemplateDetails returns the trimmed name and description", async () => {
  const detach = attachConfirmHost();
  try {
    const ask = askTemplateDetails(saveTemplateDialog());
    settleConfirm(true, { name: "  A  ", description: "  d  " });
    assert.deepEqual(await ask, { name: "A", description: "d" });

    const noDescription = askTemplateDetails(saveTemplateDialog());
    settleConfirm(true, { name: "B" });
    assert.deepEqual(await noDescription, { name: "B", description: "" }, "a missing description settles as empty");

    const declined = askTemplateDetails(saveTemplateDialog());
    settleConfirm(false, { name: "C", description: "d" });
    assert.equal(await declined, null, "a no carries no details");
  } finally { detach(); }
});

test("askTemplateDetails returns null with no dialog host", async () => {
  assert.equal(await askTemplateDetails(saveTemplateDialog()), null);
});
