import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";
import { portableTemplateGraph } from "../lib/nodeTemplateFile.ts";

/**
 * What the form's workflow looks like to the screens that read a node's draft (S9, review round 2): the lane that binds no image
 * option still draws, the draft the form made survives "save as template", and the picker keeps its list when its built-in card
 * cannot be used.
 */

interface Rendered {
  toCanvasGraph(bindings: Record<string, unknown>): { nodes: Array<{ id: string; data: Record<string, unknown> }>; edges: unknown[] };
  settings(data: Record<string, unknown>): string;
  picker(props: Record<string, unknown>): string;
}

const load = () => loadUiModule<Rendered>(`
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { toCanvasGraph } from "./ui/src/lib/basicImageCanvas";
  import { WorkflowDraftSettings } from "./ui/src/components/node-canvas/WorkflowDraftSettings";
  import { NodeTemplatePicker } from "./ui/src/components/node-canvas/NodeTemplatePicker";
  export { toCanvasGraph };
  export const settings = (data) => renderToStaticMarkup(createElement(WorkflowDraftSettings, { data }));
  export const picker = (props) => renderToStaticMarkup(createElement(NodeTemplatePicker, { onCopy() {}, onClose() {}, ...props }));`);

const GEMINI = { prompt: "p", mpwEnabled: false, provider: "gemini-api", promptMode: "auto", model: "nano-banana-pro", size: "1024x1024" };
const FORM = { prompt: "p", mpwEnabled: false, provider: "oauth", model: "gpt-6-luna", size: "1024x1024", quality: "high", format: "png", promptMode: "direct" };

test("a node the gemini-api lane's form made draws its settings although no image option is bound", async () => {
  const ui = await load();
  const image = ui.toCanvasGraph(GEMINI).nodes.find((n) => n.id === "image")!;
  assert.doesNotThrow(() => ui.settings(image.data));
});

test("the draft a form-made node carries is kept by save-as-template and by a second pass", () => {
  for (const bindings of [FORM, GEMINI]) {
    const draft = { requestOptions: bindings === FORM ? { quality: "high", format: "png" } : undefined, promptMode: bindings.promptMode };
    const graph = portableTemplateGraph({ nodes: [{ id: "image", type: "imageNode", position: { x: 0, y: 0 }, data: { workflowDraft: draft } }], edges: [] }, "strict");
    const saved = graph.nodes[0]!.data!.workflowDraft as Record<string, unknown>;
    assert.equal(saved.promptMode, bindings.promptMode);
    assert.deepEqual(saved.requestOptions, draft.requestOptions ?? {});
    assert.deepEqual(saved.presetIds, []);
    assert.deepEqual(saved.insertedPrompts, []);
    assert.deepEqual(portableTemplateGraph(JSON.parse(JSON.stringify(graph)), "strict"), graph);
  }
});

const BUILTIN = { id: "builtin:basic-image@1", name: "Basic image", description: "d", source: "builtin", tags: [], nodeCount: 3, terminalCount: 1 };
const SEED = { id: "seed:a", name: "Seeded", description: "d", source: "seed", tags: [], nodeCount: 2, terminalCount: 1 };

test("an error keeps the template list on screen", async () => {
  const ui = await load();
  const html = ui.picker({ templates: [BUILTIN, SEED], error: "boom" });
  assert.match(html, /boom/);
  assert.match(html, /Basic image/);
  assert.match(html, /Seeded/);
});

test("a card that cannot be used says why inside the dialog and cannot be copied", async () => {
  const ui = await load();
  const html = ui.picker({ templates: [{ ...BUILTIN, unavailable: "no lane here" }, SEED] });
  assert.match(html, /no lane here/);
  assert.match(html, /<button[^>]*class="node-template-picker__card-main"[^>]*disabled/);
  assert.equal(html.match(/<button[^>]*node-template-picker__card-main[^>]*disabled/g)?.length, 1, "only the card that cannot be used is disabled");
});
