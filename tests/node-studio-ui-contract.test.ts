import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { collectCallArguments, collectReturnedFields } from "./_executionImportEdges.mjs";
import {
  canConnectPorts,
  canConnectPortTypes,
} from "../ui/src/lib/nodeCompatibility.ts";
import {
  NODE_PORT_BINDINGS,
  resolveNodePort,
} from "../ui/src/lib/nodePortCatalog.ts";

const read = (path) => readFileSync(path, "utf8");
const occurrences = (source, pattern) => source.match(pattern)?.length ?? 0;
const section = (source, start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `expected source section ${start} ... ${end}`);
  return source.slice(from, to);
};
const deepKeys = (value, prefix = "") => Object.entries(value).flatMap(([key, child]) => {
  const path = prefix ? `${prefix}.${key}` : key;
  return child && typeof child === "object" && !Array.isArray(child)
    ? deepKeys(child, path)
    : [path];
}).sort();

const canvas = read("ui/src/components/NodeCanvas.tsx");
const emptyState = read("ui/src/components/node-canvas/NodeCanvasEmptyState.tsx");
const overlays = read("ui/src/components/node-canvas/NodeStudioOverlays.tsx");
const templatePicker = read("ui/src/components/node-canvas/NodeTemplatePicker.tsx");
const templateController = read("ui/src/components/node-canvas/useNodeTemplateController.ts");
const palette = read("ui/src/components/node-canvas/NodeCommandPalette.tsx");
const studioController = read("ui/src/components/node-canvas/useNodeStudioController.ts");
const shortcuts = read("ui/src/components/node-canvas/useNodeCanvasShortcuts.ts");
const keyboard = read("ui/src/lib/nodeStudioKeyboard.ts");
const connectionController = read("ui/src/components/node-canvas/useNodeConnectionController.ts");
const graphOwner = read("ui/src/lib/nodeStudioGraph.ts");
const branchDialog = read("ui/src/components/node-canvas/NodeBranchDialog.tsx");
const branchController = read("ui/src/components/node-canvas/useNodeBranchController.ts");
const branching = read("ui/src/lib/nodeBranching.ts");
const elementTray = read("ui/src/components/node-canvas/NodeElementTray.tsx");
const elementController = read("ui/src/components/node-canvas/useNodeElementController.ts");
const elementNode = read("ui/src/components/node-canvas/ElementReferenceNode.tsx");
const graphSave = read("ui/src/store/storeGraphSave.ts");
const nodeRun = read("ui/src/store/storeNodeGenImpl.ts");
const routes = read("routes/nodeTemplates.ts");
const routeIndex = read("routes/index.ts");
const templateApi = read("ui/src/lib/api-node-templates.ts");
const templateStore = read("lib/nodeTemplateStore.ts");
const css = read("ui/src/index.css");
const en = JSON.parse(read("ui/src/i18n/en.json"));
const ko = JSON.parse(read("ui/src/i18n/ko.json"));
const fitPadding = read("ui/src/lib/canvasFitPadding.ts");

describe("NT — canvas fitView helper (0051)", () => {
  it("canvasFitViewCall pins maxZoom to 1, keeps padding lazy, and defaults duration to 180", async () => {
    const { canvasFitViewCall } = await import("../ui/src/lib/canvasFitPadding.ts");
    const call = canvasFitViewCall();
    assert.equal(call.maxZoom, 1, "template/branch fits must not zoom past 1");
    assert.equal(call.duration, 180);
    assert.equal(canvasFitViewCall(300).duration, 300);
    // padding is a lazy getter: reading it needs a DOM, so importing/calling the helper must not touch it.
    assert.ok("padding" in call);
  });

  it("helper source declares maxZoom 1 and controllers route every post-mutation fit through it", () => {
    assert.match(fitPadding, /export function canvasFitViewCall\(/);
    assert.match(fitPadding, /maxZoom: 1/);
    assert.doesNotMatch(templateController, /fitView\(\{ padding: canvasFitPadding/);
    assert.doesNotMatch(branchController, /fitView\(\{ padding: canvasFitPadding/);
  });
});

describe("NT — empty state and template integration", () => {
  it("renders the three empty-canvas choices in blank, template, recent order", () => {
    assert.match(canvas, /nodes\.length === 0[\s\S]*<NodeCanvasEmptyState/);
    assert.match(canvas, /onOpenTemplates=\{studio\.openTemplates\}/);
    assert.match(canvas, /onResumeRecent=\{studio\.resumeRecent\}/);
    const blank = emptyState.indexOf('nodeStudio.empty.blankTitle');
    const template = emptyState.indexOf('nodeStudio.empty.templateTitle');
    const recent = emptyState.indexOf('nodeStudio.empty.recentTitle');
    assert.ok(blank >= 0 && blank < template && template < recent);
    assert.match(emptyState, /disabled=\{!hasRecentGraph\}/);
    assert.match(emptyState, /description=\{t\(hasRecentGraph \? "nodeStudio\.empty\.recentDescription" : "nodeStudio\.empty\.recentUnavailable"\)\}/);
    // The template dialog is opened from the Workflow tab of the sidebar now, not from a tab of its own (B7a).
    assert.match(readFileSync("ui/src/components/node-canvas/NodeStudioSidebarPanels.tsx", "utf8"), /onClick=\{studio\.openTemplates\}/);
    assert.match(overlays, /studio\.templateOpen[\s\S]*<NodeTemplatePicker/);
  });

  it("exposes the full template REST/client surface with read-only seeds and fresh copy IDs", () => {
    assert.match(routes, /app\.get\("\/api\/node-templates"/);
    assert.match(routes, /app\.post\("\/api\/node-templates"/);
    assert.match(routes, /app\.post\("\/api\/node-templates\/:id\/instantiate"/);
    assert.match(routes, /app\.patch\("\/api\/node-templates\/:id"/);
    assert.match(routes, /app\.delete\("\/api\/node-templates\/:id"/);
    assert.match(routeIndex, /registerNodeTemplateRoutes\(app, ctx\)/);
    for (const name of ["listNodeTemplates", "createNodeTemplate", "instantiateNodeTemplate", "renameNodeTemplate", "deleteNodeTemplate"]) {
      assert.match(templateApi, new RegExp(`export async function ${name}\\b`));
    }
    assert.match(templateStore, /update\([\s\S]*error\(403, "SEED_TEMPLATE_READ_ONLY"/);
    assert.match(templateStore, /remove\([\s\S]*error\(403, "SEED_TEMPLATE_READ_ONLY"/);
    assert.match(templateStore, /new Map\(graph\.nodes\.map\(\(node\) => \[node\.id, `n_\$\{randomUUID\(\)\}`\]\)\)/);
    assert.match(templateStore, /id: `e_\$\{randomUUID\(\)\}`/);
  });

  it("copies a template with one graph commit, fitView, and user-only mutation gates", () => {
    const copy = section(templateController, "const copyTemplate", "return { templateOpen");
    const instantiate = copy.indexOf("instantiateNodeTemplate(template.id)");
    const session = copy.indexOf("createAndSwitchSession(template.name)");
    const commit = copy.indexOf("reuseNodeTemplate(graph)");
    const fit = copy.indexOf("options.fitView", commit); // skip the builtin branch's fitView
    // The graph is fetched, a fresh session is created, and the commit happens exactly once inside reuseNodeTemplate.
    assert.ok(instantiate >= 0 && instantiate < session && session < commit && commit < fit);
    // The fit calls go through the shared helper, so opening a template or a branch cannot zoom past 1.
    assert.match(templateController, /import \{ canvasFitViewCall \} from "\.\.\/\.\.\/lib\/canvasFitPadding"/);
    assert.match(templateController, /options\.fitView\(canvasFitViewCall\(\)\)/);
    assert.match(branchController, /import \{ canvasFitViewCall \} from "\.\.\/\.\.\/lib\/canvasFitPadding"/);
    assert.match(branchController, /options\.fitView\(canvasFitViewCall\(\)\)/);
    assert.equal(occurrences(copy, /reuseNodeTemplate\(/g), 1);
    assert.equal(occurrences(copy, /commitGraphSnapshot\(/g), 0, "the commit belongs to reuseNodeTemplate, not the controller");
    assert.doesNotMatch(copy, /askConfirm\(replaceGraphDialog\(\)\)/, "a fresh session replaces the graph-replace confirmation");
    assert.doesNotMatch(copy, /postNodeGenerate|runGenerate|generateNode/);
    assert.match(templatePicker, /template\.source === "user" && \(onRename \|\| onDelete\)/);
    assert.match(templatePicker, /askConfirm\(deleteTemplateDialog\(template\.name\)\)/);
    assert.match(templateController, /askName\(renameTemplateDialog\(template\.name\)\)/);
    assert.match(templateController, /await renameNodeTemplate\(template\.id, name\)/);
    assert.match(templateController, /await deleteNodeTemplate\(template\.id\)/);
  });
});

describe("NC — palette and compatibility boundary", () => {
  it("opens only from canvas focus and restores focus after Escape", () => {
    assert.match(keyboard, /target\.matches\("input, textarea, select, \[contenteditable=true\]"\)/);
    assert.match(keyboard, /target === wrapper[\s\S]*classList\.contains\("react-flow__pane"\)/);
    assert.match(keyboard, /event\.key === "\/" \|\| event\.key === " " && graphEmpty/);
    assert.match(studioController, /useNodeCanvasShortcuts\(\{ wrapper: wrapperRef, graphEmpty: nodes\.length === 0/);
    assert.match(shortcuts, /shouldOpenNodePalette\(event, options\.wrapper\.current, options\.graphEmpty\)/);
    assert.match(shortcuts, /event\.preventDefault\(\); options\.openPalette/);
    assert.match(shortcuts, /event\.key === "Escape"[\s\S]*options\.closeOverlays\(\)/);
    assert.match(studioController, /const closeOverlays[\s\S]*restoreFocus\(\)/);
    assert.match(palette, /event\.key === "Escape"[\s\S]*onClose\(\)/);
  });

  it("filters port-drag commands through the compatibility matrix, not equality", () => {
    assert.match(palette, /import \{[\s\S]*canConnectPortTypes[\s\S]*\} from "\.\.\/\.\.\/lib\/nodeCompatibility"/);
    assert.match(palette, /sourcePort\.direction === "output" && command\.inputPorts\.some\([\s\S]*canConnectPortTypes\(sourcePort\.type, port\.type\)/);
    assert.doesNotMatch(palette, /port\.type\s*===\s*sourcePort\.type|sourcePort\.type\s*===\s*port\.type/);
    // The drop point is moved into the visible canvas first (toolbarClamp.ts), then it is the point the list opens at.
    assert.match(connectionController, /const dropped = clientPoint\(event\)/);
    assert.match(connectionController, /setPalette\(\{ anchor: \{ clientX: seen\.x, clientY: seen\.y \}, sourcePort \}\)/);
  });

  it("preserves legacy bindings and publishes named source, reference, batch and save sockets", () => {
    const imageInputs = ["top", "right", "bottom", "left"].map((side) => ({
      nodeType: "imageNode", flowHandleId: `target-${side}`, logicalPortId: "image-input",
      direction: "input", type: "image", acceptsMany: true,
      equivalentHandleIds: ["target-top", "target-right", "target-bottom", "target-left"],
    }));
    const imageOutputs = ["top", "right", "bottom", "left"].map((side) => ({
      nodeType: "imageNode", flowHandleId: `source-${side}`, logicalPortId: "image-output",
      direction: "output", type: "image", acceptsMany: true,
      equivalentHandleIds: ["source-top", "source-right", "source-bottom", "source-left"],
    }));
    const elementOutputs = [
      { nodeType: "elementReferenceNode", flowHandleId: "refs", logicalPortId: "element-refs-output", direction: "output", type: "element-refs", acceptsMany: true, equivalentHandleIds: ["refs"] },
      { nodeType: "elementReferenceNode", flowHandleId: "notes", logicalPortId: "element-notes-output", direction: "output", type: "element-notes", acceptsMany: true, equivalentHandleIds: ["notes"] },
    ];
    const promptInputs = ["imageNode", "mpwNode", "textSaveNode"].map((nodeType) => ({
      nodeType, flowHandleId: "prompt-in", logicalPortId: "prompt-input",
      direction: "input", type: "prompt", acceptsMany: false, equivalentHandleIds: ["prompt-in"],
    }));
    const promptOutputs = ["textNode", "mpwNode"].map((nodeType) => ({
      nodeType, flowHandleId: "prompt-out", logicalPortId: "prompt-output",
      direction: "output", type: "prompt", acceptsMany: true, equivalentHandleIds: ["prompt-out"],
    }));
    const namedBindings = [
      { nodeType: "imageNode", flowHandleId: "source-in", logicalPortId: "source", direction: "input", type: "image", acceptsMany: false, equivalentHandleIds: ["source-in"] },
      { nodeType: "imageNode", flowHandleId: "refs-in", logicalPortId: "refs", direction: "input", type: "images", acceptsMany: true, equivalentHandleIds: ["refs-in"] },
      { nodeType: "mpwNode", flowHandleId: "refs-in", logicalPortId: "refs", direction: "input", type: "images", acceptsMany: true, equivalentHandleIds: ["refs-in"] },
      { nodeType: "imageSaveNode", flowHandleId: "images-in", logicalPortId: "images", direction: "input", type: "images", acceptsMany: true, equivalentHandleIds: ["images-in"] },
      { nodeType: "imageNode", flowHandleId: "image-out", logicalPortId: "image", direction: "output", type: "image", acceptsMany: true, equivalentHandleIds: ["image-out", "source-top", "source-right", "source-bottom", "source-left"] },
      { nodeType: "imageNode", flowHandleId: "images-out", logicalPortId: "images", direction: "output", type: "images", acceptsMany: true, equivalentHandleIds: ["images-out"] },
    ];
    const videoBindings = [
      { nodeType: "videoNode", flowHandleId: "prompt-in", logicalPortId: "prompt-input", direction: "input", type: "prompt", acceptsMany: false, equivalentHandleIds: ["prompt-in"] },
      { nodeType: "videoNode", flowHandleId: "video-out", logicalPortId: "video", direction: "output", type: "video", acceptsMany: true, equivalentHandleIds: ["video-out"] },
    ];
    const falVideoBindings = videoBindings.map((binding) => ({ ...binding, nodeType: "falVideoNode" }));
    // The layers node: one image in (its own logical port, which an element reference cannot feed), the picked file and the whole result out (the list's logical port
    // is its own, `split-images`: it is what tells it from a generation batch, whose handle has the same name).
    const layersBindings = [
      { nodeType: "layersNode", flowHandleId: "source-in", logicalPortId: "split-source", direction: "input", type: "image", acceptsMany: false, equivalentHandleIds: ["source-in"] },
      { nodeType: "layersNode", flowHandleId: "image-out", logicalPortId: "image", direction: "output", type: "image", acceptsMany: true, equivalentHandleIds: ["image-out"] },
      { nodeType: "layersNode", flowHandleId: "images-out", logicalPortId: "split-images", direction: "output", type: "images", acceptsMany: true, equivalentHandleIds: ["images-out"] },
    ];
    // The segment node has the same three handles.
    const segmentBindings = layersBindings.map((binding) => ({ ...binding, nodeType: "segmentNode" }));
    // The pick node: the result list of a split node in (its own logical port), one picked file out.
    const pickBindings = [
      { nodeType: "pickNode", flowHandleId: "images-in", logicalPortId: "pick-source", direction: "input", type: "images", acceptsMany: false, equivalentHandleIds: ["images-in"] },
      { nodeType: "pickNode", flowHandleId: "image-out", logicalPortId: "pick-image", direction: "output", type: "image", acceptsMany: true, equivalentHandleIds: ["image-out"] },
    ];
    assert.equal(NODE_PORT_BINDINGS.length, 33);
    assert.deepEqual(NODE_PORT_BINDINGS, [...namedBindings, ...promptInputs, ...promptOutputs, ...imageInputs, ...imageOutputs, ...elementOutputs, ...videoBindings, ...falVideoBindings, ...layersBindings, ...segmentBindings, ...pickBindings]);
    assert.deepEqual(NODE_PORT_BINDINGS.filter((port) => port.type !== "prompt"), [...namedBindings, ...imageInputs, ...imageOutputs, ...elementOutputs, videoBindings[1], falVideoBindings[1], ...layersBindings, ...segmentBindings, ...pickBindings]);
    assert.equal(NODE_PORT_BINDINGS.filter((port) => port.nodeType === "imageNode").length, 13);
    assert.equal(NODE_PORT_BINDINGS.filter((port) => port.nodeType === "elementReferenceNode").length, 2);
  });

  it("executes mapped compatibility and equivalent-handle cardinality rules", () => {
    const imageNode: any = { id: "image", type: "imageNode", position: { x: 0, y: 0 }, data: {} };
    const elementNodeValue: any = { id: "element", type: "elementReferenceNode", position: { x: 0, y: 0 }, data: { nodeType: "element-reference" } };
    const imageOut = resolveNodePort(imageNode, "source-right", "output");
    const imageIn = resolveNodePort({ ...imageNode, id: "target" }, "target-top", "input");
    const refsOut = resolveNodePort(elementNodeValue, "refs", "output");
    const notesOut = resolveNodePort(elementNodeValue, "notes", "output");
    assert.ok(imageOut && imageIn && refsOut && notesOut);
    assert.equal(canConnectPortTypes("image", "image"), true);
    assert.equal(canConnectPortTypes("element-refs", "image"), true);
    assert.equal(canConnectPortTypes("element-notes", "image"), false);
    assert.deepEqual(canConnectPorts(refsOut, imageIn, { nodes: [], edges: [] }), { allowed: true });
    assert.equal(canConnectPorts(notesOut, imageIn, { nodes: [], edges: [] }).reason, "TYPE_MISMATCH");
    assert.deepEqual(canConnectPorts(imageOut, imageIn, { nodes: [], edges: [{ id: "occupied", source: "other", target: "target", sourceHandle: "source-left", targetHandle: "target-left" }] }), { allowed: true });
  });

  it("resolves catalog ports before connecting and surfaces typed failures", () => {
    const connect = section(connectionController, "const onConnect =", "const onConnectEnd");
    assert.equal(occurrences(connect, /resolveNodePort\(/g), 2);
    assert.ok(connect.indexOf("canConnectPorts(") < connect.indexOf("options.connectNodes("));
    assert.match(connect, /!source \|\| !target[\s\S]*surfaceReason\("UNKNOWN_PORT"\)/);
    assert.match(connect, /!verdict\.allowed[\s\S]*surfaceReason\(verdict\.reason\)/);
    for (const key of ["SAME_DIRECTION", "TYPE_MISMATCH", "CARDINALITY", "SELF_EDGE", "DUPLICATE_EDGE", "UNKNOWN_PORT"]) {
      assert.match(studioController, new RegExp(`${key}: "nodeStudio\\.compatibility\\.`));
    }
    assert.match(studioController, /setStatus\(message\); showToast\(message, true\)/);
    assert.match(overlays, /role="status" aria-live="polite" aria-atomic="true"/);
    const commit = section(graphOwner, "export function commitGraphSnapshot", "export function appendBranchOutput");
    assert.equal(occurrences(commit, /useAppStore\.setState\(/g), 1);
    assert.equal(occurrences(commit, /scheduleGraphSave\(\)/g), 1);
  });
});

describe("NB — atomic branch consumer", () => {
  it("wires the 2–4 variant dialog to the branch controller", () => {
    assert.match(studioController, /useNodeBranchController\(shared\)/);
    assert.match(overlays, /<NodeBranchDialog[\s\S]*onApply=\{studio\.applyBranch\}/);
    assert.match(branchDialog, /\[0, 1\]\.map/);
    assert.match(branchDialog, /if \(current\.length >= 4\) return current/);
    assert.match(branchDialog, /disabled=\{drafts\.length <= 2\}/);
    assert.match(branchDialog, /disabled=\{drafts\.length >= 4\}/);
    assert.match(branchDialog, /settingsPatch:[\s\S]*draft\.model\.trim\(\)[\s\S]*draft\.size\.trim\(\)/);
  });

  it("appends and commits a complete branch graph once with effective node overrides", async () => {
    const apply = section(branchController, "const applyBranch", "return { branchOpen");
    const create = apply.indexOf("createBranchGraph(");
    const append = apply.indexOf("appendBranchOutput(");
    const commit = apply.indexOf('commitGraphSnapshot({ ...candidate.graph, reason: "branch" })');
    assert.ok(create >= 0 && create < append && append < commit);
    assert.match(apply, /sourceNodeId: selectedSource\.id/);
    assert.match(apply, /if \(!candidate\.ok \|\| !commitGraphSnapshot/);
    assert.equal(occurrences(apply, /commitGraphSnapshot\(/g), 1);
    assert.match(branching, /\.\.\.\(applyVariant \? variant\.settingsPatch : \{\}\)/);
    assert.match(branching, /if \(applyVariant && variant\.provider\) data\.provider = variant\.provider/);
    // The run is posted as `mode: "node"` with panel settings standing in for what a node does not carry (the engine builds
    // the provider request from the saved graph), so the effective model and size are checked on the two payload builders.
    const { runSettingsOf, nodeInputsOf } = await import("../ui/src/store/storeRunContext.ts");
    const state: any = { provider: "openai", imageModel: "panel-model", quality: "auto", format: "png", moderation: "auto", naiOptionOverrides: {}, negativePrompt: "" };
    const prefs: any = { engine: "x", models: {} };
    const node: any = { id: "n1", type: "imageNode", position: { x: 0, y: 0 }, data: { model: " node-model ", referenceImages: ["data:image/png;base64,AA"] } };
    assert.equal(runSettingsOf(state, prefs, "1024x1024", node).model, "node-model");
    assert.equal(runSettingsOf(state, prefs, "1024x1024").model, "panel-model");
    assert.equal(runSettingsOf(state, prefs, "1024x1024").size, "1024x1024");
    assert.deepEqual(nodeInputsOf([node], ["n1"], { n1: { size: "512x512" } }), { n1: { references: ["data:image/png;base64,AA"], size: "512x512" } });
    assert.match(nodeRun, /postRunStream\(\{[^}]*targets: \[clientId\], mode: "node"/);
  });
});

describe("EN — element node lifecycle", () => {
  it("registers reference nodes without mounting the obsolete asset-card tray", () => {
    assert.match(canvas, /elementReferenceNode: guardNode\(ElementReferenceNode\)/);
    assert.doesNotMatch(overlays, /<NodeElementTray/);
    assert.match(elementNode, /<NodeReferenceLoader binding=\{binding\}/);
    assert.match(elementTray, /NODE_ELEMENT_MIME[\s\S]*JSON\.stringify\(payloadFor\(element\.id\)\)/);
    assert.match(elementTray, /return \{ version: 1, assetKind: "element", elementId \}/);
    assert.match(elementTray, /draggable=\{!disabled\}[\s\S]*onDragStart/);
    assert.match(elementTray, /<button type="button" disabled=\{disabled\} onClick=\{\(\) => void onAdd\(element\)\}/);
    assert.match(elementController, /parseElementDropPayload\(event\.dataTransfer\.getData\(NODE_ELEMENT_MIME\)\)/);
    assert.match(elementController, /screenToFlowPosition\(\{ x: event\.clientX, y: event\.clientY \}\)/);
    assert.match(elementController, /await getAssetById\(elementId\)[\s\S]*buildElementReferenceNode\(latest\.asset, position\)/);
    assert.match(elementController, /commitGraphSnapshot\(\{ \.\.\.next, reason: "element-drop" \}\)/);
    assert.match(elementNode, /<NodeSocket id="refs"[^>]*output media="images"/);
    assert.match(elementNode, /<NodeSocket id="notes"[^>]*output/);
  });

  it("restores the renderer and blocks single and batch runs for missing inputs", () => {
    assert.match(graphSave, /type: workflowRenderer\(undefined, d as Record<string, unknown>\)/);
    assert.match(read("ui/src/lib/workflowPrompt.ts"), /data\.nodeType === "element-reference" \? "elementReferenceNode" : data\.nodeType === "image-save"[^;]*"imageSaveNode" : "imageNode"/);
    // Reload preserves unmanaged element/branch fields (spread-first mapper).
    assert.match(graphSave, /\.\.\.\(d as unknown as ImageNodeData\),/);
    // Traversal lives in the pure module; the run resolves through it.
    const traversal = read("ui/src/lib/nodeElementInputs.ts");
    assert.match(traversal, /source\.type === "elementReferenceNode"/);
    assert.match(traversal, /queue\.push\(source\.id\)/);
    const single = section(nodeRun, "export async function runGenerateNodeInPlaceImpl", "export async function runNodeBatchImpl");
    assert.ok(single.indexOf("collectElementInputs(clicked.graphNodes, clicked.graphEdges, [clientId])") < single.indexOf("postRunStream({"));
    assert.match(single, /if \(missingElement\) \{[\s\S]*showToast\(t\("node\.elementMissing"[\s\S]*return null/);
    const batch = section(nodeRun, "export async function runNodeBatchImpl", "\n}");
    assert.ok(batch.indexOf("collectElementInputs(get().graphNodes, get().graphEdges, candidates)") < batch.indexOf("set({ nodeBatchRunning: true"));
    assert.match(batch, /batchElementInputs\.find\(\(input\) => input\.missing\)/);
    assert.match(batch, /\.filter\(\(id\) => !\["elementReferenceNode", "imageSaveNode"\]\.includes\(/);
  });

  it("executable — collectElementInputs walks upstream chains and dedupes", async () => {
    const { collectElementInputs } = await import("../ui/src/lib/nodeElementInputs.ts");
    const elementNode = { id: "el1", type: "elementReferenceNode", position: { x: 0, y: 0 }, data: { elementId: "a_1", elementName: "Hero", missing: false } };
    const missingNode = { id: "el2", type: "elementReferenceNode", position: { x: 0, y: 0 }, data: { elementId: "a_2", elementName: "Lost", missing: true } };
    const imageA = { id: "a", type: "imageNode", position: { x: 0, y: 0 }, data: {} };
    const imageB = { id: "b", type: "imageNode", position: { x: 0, y: 0 }, data: {} };
    const nodes: any[] = [elementNode, missingNode, imageA, imageB];
    const edges = [
      { id: "e1", source: "el1", target: "a" },
      { id: "e2", source: "a", target: "b" },
      { id: "e3", source: "el2", target: "b" },
    ];
    const inputs = collectElementInputs(nodes, edges, ["b"]);
    assert.deepEqual(inputs.map((i) => i.elementId).sort(), ["a_1", "a_2"]);
    assert.equal(inputs.find((i) => i.elementId === "a_2")?.missing, true);
    assert.deepEqual(collectElementInputs(nodes, edges, ["a"]).map((i) => i.elementId), ["a_1"]);
    assert.equal(collectElementInputs(nodes, edges, ["a", "b"]).filter((i) => i.elementId === "a_1").length, 1);
  });

  it("element inputs are resolved by the engine at run time, not pre-fetched by the app", () => {
    // Since the run-graph engine (storeNodeGenImpl posts `mode: "node"`), the app only blocks on missing elements; the
    // engine reads the elements as they are when it runs and records the revision it used.
    assert.doesNotMatch(nodeRun, /getAssetById|resolveElementInputsForRun|mergeRunReferences/);
    const imageBody = read("lib/engine/request/imageBody.ts");
    assert.match(imageBody, /elementIds: assetElements\.map\(\(element\) => element\.id\)/);
    assert.match(imageBody, /elementRevisions: Object\.fromEntries\(assetElements\.map\(\(element\) => \[element\.id, element\.revision\]\)\)/);
    assert.match(imageBody, /elementNotes\.length|elementNotes \}/);
    const nodeApi = read("ui/src/lib/nodeApi.ts");
    assert.match(nodeApi, /elementIds\?: string\[\]/);
    assert.match(nodeApi, /elementRevisions\?: Record<string, unknown>/);
    assert.match(nodeApi, /elementNotes\?: string\[\]/);
    // The engine step builds the effective prompt (element notes appended) and keeps the raw prompt next to it.
    const stepPrepare = read("lib/engine/nodeStepPrepare.ts");
    assert.match(stepPrepare, /const generationPrompt = input\.kieRecovery\?\.actualPrompt \?\? \(elements\.notes\.length \?/);
    assert.match(stepPrepare, /elementIds: elements\.ids, elementRevisions: elements\.revisions/);
    // The caller forwards both prompts; effective-prompt and raw-prompt lanes
    // retain their distinct legacy behavior after dispatch moves to execution.
    assert.match(read("lib/engine/nodeRun.ts"), /prompt: step\.generationPrompt, rawPrompt: step\.prompt/);
    const openaiOwner = "lib/providers/adapters/openaiExecution.ts";
    const openaiExecution = read(openaiOwner);
    const grokOwner = "lib/providers/adapters/grokExecution.ts";
    const grokExecution = read(grokOwner);
    const googleOwner = "lib/providers/adapters/googleExecution.ts";
    const googleExecution = read(googleOwner);
    // Legacy lanes now own their node dispatch inside their adapter's prepareNode.
    const adapterOwners = {
      generateViaAtlasCloud: "lib/providers/adapters/atlascloud.ts",
      generateViaMinimax: "lib/providers/adapters/minimax.ts",
      generateViaNai: "lib/providers/adapters/nai.ts",
    };
    for (const [name, position, expected] of [
      ["generateViaResponses", 1, "generationPrompt"],
      ["editViaResponses", 1, "generationPrompt"],
      ["generateViaGrok", 0, "generationPrompt"],
      ["generateViaGeminiApi", 0, "input.prompt"],
      ["generateViaAgy", 0, "input.prompt"],
      ["generateViaAtlasCloud", 0, 'parentB64 ? `Edit this image: ${prompt}` : prompt'],
      ["generateViaMinimax", 0, 'parentB64 ? `Edit this image: ${prompt}` : prompt'],
      ["generateViaNai", 0, "prompt"],
    ]) {
      const calls = name === "generateViaResponses" || name === "editViaResponses"
        ? collectCallArguments(openaiExecution, openaiOwner, name, "executeOpenaiNode")
        : name === "generateViaGrok"
        ? collectCallArguments(grokExecution, grokOwner, name, "executeGrokNode")
        : name === "generateViaGeminiApi" || name === "generateViaAgy"
        ? collectCallArguments(googleExecution, googleOwner, name, "runGoogleImage")
        : collectCallArguments(read(adapterOwners[name]), adapterOwners[name], name, "prepareNode");
      assert.equal(calls.length, 1, `${name}: expected a live call expression`);
      assert.equal(calls[0][position], expected, `${name}: wrong prompt lane`);
    }
    assert.deepEqual(collectCallArguments(googleExecution, googleOwner, "runGoogleImage")
      .map(args => args[2]), ["googleInput(request)", "googleInput(request)"]);
    assert.deepEqual(collectReturnedFields(googleExecution, googleOwner, "googleInput", "prompt"), [
      '`Edit this image: ${request.prompt}`',
      'request.sourceImage ? `Edit this image: ${request.prompt}` : request.prompt',
      "request.prompt",
    ]);
    // Ref fetches fail closed on non-200 instead of embedding error HTML.
    const image = read("ui/src/lib/image.ts");
    assert.match(image, /if \(!response\.ok\) throw new Error/);
  });

  it("assets detail opens even under active filters or a missing page", () => {
    const workspace = read("ui/src/components/assets/useAssetsWorkspaceState.ts");
    assert.match(workspace, /setFilters\(\{ kind: null, folderId: null, tag: null, q: "" \}\)/);
    assert.match(workspace, /setQuery\(""\)/);
    assert.match(workspace, /const existing = useAppStore\.getState\(\)\.assets\.find/);
    assert.match(workspace, /setDetailAssetOverride\(existing\)/);
    assert.match(workspace, /if \(!existing\)/);
    assert.match(workspace, /getAssetById\(id\)/);
    assert.match(workspace, /assets: \[asset, \.\.\.state\.assets\.filter\(\(entry\) => entry\.id !== asset\.id\)\]/);
    assert.match(workspace, /detailAssetOverride\?\.id === selectedAssetId \? detailAssetOverride : null/);
  });

  it("the app no longer listens for canvas requests to open assets detail", () => {
    const app = read("ui/src/App.tsx");
    const workspace = read("ui/src/components/assets/useAssetsWorkspaceState.ts");
    const storeTypes = read("ui/src/store/storeTypes.ts");
    assert.doesNotMatch(app, /addEventListener\("imggen2.open-assets-detail"/);
    assert.doesNotMatch(app, /openAssetDetail\(assetId\)/);
    assert.match(storeTypes, /pendingAssetDetailId: string \| null/);
    assert.match(workspace, /setSelectedAssetId\(id\)/);
    assert.match(workspace, /pendingAssetDetailId: null \}\)/);
  });

  it("palette is measured and clamped into the visible canvas, clear of the panels floating over it", () => {
    assert.match(palette, /clampMenuElement\(sectionRef\.current, menuCanvasOf\(\), document\.querySelector\("\.node-studio-sidebar"\), CANVAS_OVERLAY_SELECTORS\)/);
    assert.doesNotMatch(palette, /window\.innerWidth - 372/, "no longer a fixed guess at the window edge");
  });
});

describe("CSS and i18n contracts", () => {
  it("loads node canvas extras and keeps visible studio copy behind translation keys", () => {
    assert.match(css, /@import "\.\/styles\/node-canvas-extras\.css";/);
    assert.match(emptyState, /t\("nodeStudio\.empty\.blankTitle"\)/);
    assert.match(templatePicker, /t\("nodeStudio\.templates\.title"\)/);
    assert.match(palette, /`nodeStudio\.commands\.\$\{command\.type\}\.\$\{field\}`/);
    assert.match(branchDialog, /t\("nodeStudio\.branch\.title"\)/);
    assert.match(elementTray, /t\("nodeStudio\.elements\.addToCanvas"\)/);
    assert.match(elementNode, /t\("nodeStudio\.elementNode\.missing"\)/);
    assert.doesNotMatch(emptyState, />Start with a blank canvas<|>Browse templates<|>Resume recent</);
  });

  it("keeps English and Korean nodeStudio translation trees in exact key parity", () => {
    assert.deepEqual(deepKeys(en.nodeStudio), deepKeys(ko.nodeStudio));
  });
});
