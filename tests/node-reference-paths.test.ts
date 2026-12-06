import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { engineFixture } from "./_engineFixture.ts";
import { WORKFLOW_SCHEMA_ID, type Workflow, type RunSettings } from "../shared/index.ts";
import { referencePathsOf } from "../shared/workflow/referencePaths.ts";
import { collectElementInputs, RequestBuildError, resolveElements, type ResolvedElement } from "../lib/engine/request/references.ts";
import { imageRequestParts } from "../lib/engine/request/imageBody.ts";
import { planRun } from "../lib/engine/runPlanner.ts";
import * as assetsStore from "../lib/assetsStore.ts";

const png = async (r: number, g: number, b: number) =>
  sharp({ create: { width: 4, height: 4, channels: 3, background: { r, g, b } } }).png().toBuffer();

const fx = await engineFixture();
after(() => fx.close());

const b64 = (bytes: Buffer) => bytes.toString("base64");

const errorOf = async (run: () => Promise<unknown>) => {
  try { await run(); } catch (error) { assert.ok(error instanceof RequestBuildError); return error; }
  throw new Error("expected a RequestBuildError");
};

const workflowOf = (elementParams: Record<string, unknown>): Workflow =>
  ({ schema: WORKFLOW_SCHEMA_ID, exposed: [],
    nodes: [{ id: "el", type: "element.reference", typeVersion: 1, params: elementParams, ui: { x: 0, y: 0 } },
      { id: "img", type: "image.generate", typeVersion: 1, params: {}, ui: { x: 100, y: 0 } }],
    edges: [{ from: { node: "el", port: "refs" }, to: { node: "img", port: "refs" }, index: 0 }] });

const settings: RunSettings = { provider: "oauth", quality: "medium", size: "1024x1024", format: "png", moderation: "low" };

const partsOf = (workflow: Workflow, elements: readonly ResolvedElement[], references: readonly string[] = []) => {
  const node = workflow.nodes.find(entry => entry.id === "img");
  assert.ok(node);
  return imageRequestParts({ ctx: fx.ctx, workflow, node, sessionData: {},
    resultFileOf: () => null, settings, sessionId: null, references, elements, parentFromRun: false });
};

function onlyElement(elements: readonly ResolvedElement[]): ResolvedElement {
  assert.equal(elements.length, 1);
  const element = elements[0];
  assert.ok(element);
  return element;
}

const directElement = async (paths: readonly string[]) => {
  const workflow = workflowOf({ elementId: null, missing: false, elementName: "Hero", referencePaths: paths });
  const inputs = collectElementInputs(workflow, "img");
  return { workflow, inputs, resolved: await resolveElements(fx.ctx, inputs, "img") };
};

const setLimits = (over: { maxRefCount?: number; maxRefB64Bytes?: number }) => {
  const saved = { ...fx.ctx.config.limits };
  fx.ctx.config.limits = { ...saved, ...over };
  return () => { fx.ctx.config.limits = saved; };
};

const outsideDir = mkdtempSync(join(tmpdir(), "imggen2-ref-outside-"));

const pngA = await png(1, 2, 3);
const pngB = await png(4, 5, 6);
const gradient = Buffer.alloc(256 * 256 * 3);
for (let i = 0; i < gradient.length; i++) gradient[i] = (i * 7) % 256;
const pngBig = await sharp(gradient, { raw: { width: 256, height: 256, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
mkdirSync(fx.generatedDir, { recursive: true });
writeFileSync(join(fx.generatedDir, "a.png"), pngA);
writeFileSync(join(fx.generatedDir, "b.png"), pngB);
writeFileSync(join(fx.generatedDir, "c.png"), pngB);
writeFileSync(join(fx.generatedDir, "legacy.png"), pngA);
writeFileSync(join(fx.generatedDir, "big.png"), pngBig);
const outside = join(outsideDir, "outside.png");
writeFileSync(outside, pngB);
symlinkSync(outside, join(fx.generatedDir, "link.png"));
symlinkSync(join(fx.generatedDir, "b.png"), join(fx.generatedDir, "inner-link.png"));

after(() => rmSync(outsideDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe("referencePathsOf", () => {
  it("keeps the order and drops duplicate files", () => {
    assert.deepEqual(referencePathsOf(["b/c.webp", "a.png", "b/c.webp"]), ["b/c.webp", "a.png"]);
  });

  it("refuses anything that is not 1..6 relative png/jpg/jpeg/webp files", () => {
    assert.equal(referencePathsOf(undefined), null);
    assert.equal(referencePathsOf(null), null);
    assert.equal(referencePathsOf([]), null);
    assert.equal(referencePathsOf(["a.png", "b.png", "c.png", "d.png", "e.png", "f.png", "g.png"]), null);
    assert.equal(referencePathsOf([42]), null);
    assert.equal(referencePathsOf(["/abs.png"]), null);
    assert.equal(referencePathsOf(["C:/x.png"]), null);
    assert.equal(referencePathsOf(["https://host/a.png"]), null);
    assert.equal(referencePathsOf(["//host/a.png"]), null);
    assert.equal(referencePathsOf(["a/../b.png"]), null);
    assert.equal(referencePathsOf(["./a.png"]), null);
    assert.equal(referencePathsOf(["a\\b.png"]), null);
    assert.equal(referencePathsOf(["a/b.png?v=1"]), null);
    assert.equal(referencePathsOf(["a/b.png#frag"]), null);
    assert.equal(referencePathsOf(["a/\0.png"]), null);
    assert.equal(referencePathsOf(["a/b.gif"]), null);
    assert.equal(referencePathsOf(["a/b"]), null);
  });
});

describe("direct element references end to end", () => {
  it("a persisted canvas passes direct files through the real planner to image and explicit MPW inputs", async () => {
    const session = fx.modules.sessions.createSession({ title: "Direct loaded image" });
    const saved = fx.modules.sessions.saveGraph(session.id, { expectedVersion: 0, nodes: [
      { id: "text", x: 0, y: 0, data: { nodeType: "text-input", prompt: "a quiet harbour" } },
      { id: "writer", x: 100, y: 0, data: { nodeType: "mpw", mpwEnabled: true, mpwEngine: "codex", mpwModel: "fake-writer" } },
      { id: "load", x: 0, y: 200, data: { nodeType: "element-reference", elementId: null, referencePaths: ["a.png"], missing: false } },
      { id: "img", x: 200, y: 0, data: { provider: "oauth", model: "gpt-6-luna", prompt: "", size: "1024x1024" } },
    ], edges: [
      { id: "text-writer", source: "text", target: "writer", data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } },
      { id: "writer-image", source: "writer", target: "img", data: { sourceHandle: "prompt-out", targetHandle: "prompt-in" } },
      { id: "load-writer", source: "load", target: "writer", data: { sourceHandle: "refs", targetHandle: "refs-in" } },
    ] });
    assert.ok("graphVersion" in saved);
    const result = await planRun({ ctx: fx.ctx, core: fx.core, submission: { sessionId: session.id, graphVersion: saved.graphVersion,
      targets: ["img"], mode: "upstream", requestId: "direct-reference-plan", settings: { quality: "low" } } });
    if (result.ok === false) assert.fail(JSON.stringify(result.rejection));
    const image = result.planned.steps.find(step => step.kind === "image")?.image;
    const writer = result.planned.steps.find(step => step.kind === "mpw")?.mpw;
    assert.ok(image); assert.ok(writer);
    assert.deepEqual(image.parts.references, [b64(pngA)]);
    assert.equal("elementIds" in image.body, false);
    assert.deepEqual(writer.references.map(reference => reference.b64), [b64(pngA)]);
  });

  it("collects, resolves and merges the library files in order, without element asset fields", async () => {
    const { resolved } = await directElement(["a.png", "b.png"]);
    assert.equal(resolved.length, 1);
    assert.equal(onlyElement(resolved).id, "el");
    assert.equal(onlyElement(resolved).name, "Hero");
    assert.equal(onlyElement(resolved).notes, null);
    assert.equal(onlyElement(resolved).revision, "a.png,b.png");
    assert.equal(onlyElement(resolved).direct, true);
    assert.deepEqual(onlyElement(resolved).images, [b64(pngA), b64(pngB)]);
    const parts = partsOf(workflowOf({ elementId: null, missing: false, elementName: "Hero", referencePaths: ["a.png", "b.png"] }),
      resolved);
    assert.deepEqual(parts.references, [b64(pngA), b64(pngB)]);
    assert.equal("elementIds" in parts.base, false);
    assert.equal("elementRevisions" in parts.base, false);
    assert.equal("elementNotes" in parts.base, false);
  });

  it("reads the same bytes once even under two names", async () => {
    const { resolved } = await directElement(["b.png", "c.png"]);
    assert.deepEqual(onlyElement(resolved).images, [b64(pngB)]);
  });

  it("applies the shrink limit with provenance", async () => {
    assert.ok(b64(pngBig).length > 60_000);
    const restore = setLimits({ maxRefB64Bytes: 60_000 });
    try {
      const { resolved } = await directElement(["big.png"]);
      assert.equal(onlyElement(resolved).shrunk?.length, 1);
      assert.notEqual(onlyElement(resolved).images[0], b64(pngBig));
      assert.ok((onlyElement(resolved).images[0]?.length ?? Infinity) <= 60_000);
    } finally { restore(); }
  });

  it("refuses a missing file, a bad list, an escape and a symlink out of the library", async () => {
    const missing = await errorOf(() => directElement(["a.png", "gone.png"]));
    assert.equal(missing.code, "ELEMENT_REFERENCE_FILE_MISSING");
    assert.equal(missing.status, 404);
    const invalid = await errorOf(() => directElement(["a.png", "a.txt"]));
    assert.equal(invalid.code, "ELEMENT_REFERENCE_INVALID");
    assert.equal(invalid.status, 400);
    const escaped = await errorOf(() => directElement(["link.png"]));
    assert.equal(escaped.code, "ELEMENT_REFERENCE_PATH_ESCAPED");
    assert.equal(escaped.status, 400);
  });

  it("allows a symlink that stays inside the library", async () => {
    const { resolved } = await directElement(["inner-link.png"]);
    assert.deepEqual(onlyElement(resolved).images, [b64(pngB)]);
    assert.equal(onlyElement(resolved).direct, true);
  });

  it("rejects the whole run when direct images plus references pass the model limit", async () => {
    const restore = setLimits({ maxRefCount: 2 });
    try {
      const { resolved } = await directElement(["a.png", "b.png"]);
      const failure = await errorOf(() => Promise.resolve(partsOf(workflowOf({ elementId: null, missing: false, elementName: "Hero", referencePaths: ["a.png", "b.png"] }),
        resolved, ["own-ref"])));
      assert.equal(failure.code, "ELEMENT_REFERENCE_LIMIT_EXCEEDED");
      assert.equal(failure.status, 400);
    } finally { restore(); }
  });

  it("still trims element-asset-only references quietly", async () => {
    const restore = setLimits({ maxRefCount: 2 });
    try {
      const parts = partsOf(workflowOf({}), [], ["r1", "r2", "r3"]);
      assert.deepEqual(parts.references, ["r1", "r2"]);
    } finally { restore(); }
  });

  it("keeps stored element assets working", async () => {
    const asset = assetsStore.createAsset({ kind: "element", name: "Legacy", notes: "the note",
      metadata: { elementKind: "character", name: "Legacy", refs: ["legacy.png"] } });
    const workflow = workflowOf({ elementId: asset.id, missing: false });
    const inputs = collectElementInputs(workflow, "img");
    const input = inputs[0];
    assert.ok(input);
    assert.equal("referencePaths" in input, false);
    const resolved = await resolveElements(fx.ctx, inputs, "img");
    assert.equal(onlyElement(resolved).id, asset.id);
    assert.equal(onlyElement(resolved).direct, undefined);
    assert.deepEqual(onlyElement(resolved).images, [b64(pngA)]);
    assert.equal(onlyElement(resolved).revision, asset.updatedAt);
    const parts = partsOf(workflow, resolved);
    assert.deepEqual(parts.base.elementIds, [asset.id]);
    assert.deepEqual(parts.base.elementRevisions, { [asset.id]: asset.updatedAt });
    assert.deepEqual(parts.base.elementNotes, ["Legacy: the note"]);
  });
});
