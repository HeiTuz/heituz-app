import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { base64Length, readReferenceFiles, sniffReferenceMime, type ReferenceFile } from "../bin/lib/workflowReferenceFiles.ts";
import { checkReferenceDelivery, planReportsInputHashes, type AttachedReferenceRecord, type PlanStepLike, type ReferenceDelivery } from "../bin/lib/workflowReferenceDelivery.ts";
import { loadEditPhotos, parseEditsFlag, planGraphEdits } from "../bin/lib/workflowEditPlan.ts";
import { sessionGraphOfTemplate, type NodeEdit, type ResolvedEdit, type SessionGraph, type TemplateGraph } from "../bin/lib/workflowGraph.ts";

/**
 * The parts of `heituz workflow plan --edits` that run without the app: the photo files checked on this disk
 * (workflowReferenceFiles), the edits parsed and resolved against the template's nodes (workflowEditPlan) and the plan
 * the server made checked for the photos (workflowReferenceDelivery). No network, no session, no provider. The one
 * function left out here is attachEditPhotos, which prints into the app's library and is covered by the CLI tests.
 */

interface Refused {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly extra?: Record<string, unknown>;
  readonly path?: string;
}

const accepted = <T>(result: { ok: boolean }): T => {
  assert.equal(result.ok, true, `expected ok, got ${JSON.stringify(result)}`);
  return result as unknown as T;
};

const refused = (result: { ok: boolean }): Refused => {
  assert.equal(result.ok, false, `expected a refusal, got ${JSON.stringify(result)}`);
  return result as unknown as Refused;
};

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

// ---------------------------------------------------------------------------------------------------
// workflowReferenceFiles: the bytes on this disk, before the app is asked for anything.
// ---------------------------------------------------------------------------------------------------

const DIR = mkdtempSync(join(tmpdir(), "imggen2-workflow-edit-plan-"));
after(() => { rmSync(DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

const PNG_HEAD = Buffer.from("89504e470d0a1a0a", "hex");
const JPEG_HEAD = Buffer.from("ffd8ffe0", "hex");
const webpHead = (): Buffer => Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]);
const photo = (name: string, bytes: Buffer): string => {
  const path = join(DIR, name);
  writeFileSync(path, bytes);
  return path;
};
const pngBytes = (extra: number): Buffer => Buffer.concat([PNG_HEAD, Buffer.alloc(extra)]);

test("sniffReferenceMime reads the PNG, JPEG and WebP signatures and no other bytes", () => {
  assert.equal(sniffReferenceMime(Buffer.concat([PNG_HEAD, Buffer.alloc(8)])), "image/png");
  assert.equal(sniffReferenceMime(Buffer.concat([JPEG_HEAD, Buffer.alloc(8)])), "image/jpeg");
  assert.equal(sniffReferenceMime(Buffer.concat([webpHead(), Buffer.alloc(4)])), "image/webp");
  // The signature of a WebP sits at bytes 8..12, not at byte 0: a RIFF of another kind is not a photo.
  assert.equal(sniffReferenceMime(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVE"), Buffer.alloc(4)])), null);
  // Under twelve bytes there is not even room for the signature the app accepts.
  assert.equal(sniffReferenceMime(PNG_HEAD), null);
  assert.equal(sniffReferenceMime(JPEG_HEAD), null);
  assert.equal(sniffReferenceMime(Buffer.alloc(11, 0x89)), null);
  assert.equal(sniffReferenceMime(Buffer.alloc(0)), null);
  // A GIF is an image the app's reference lane does not take, so it is not a photo here either.
  assert.equal(sniffReferenceMime(Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(6)])), null);
  assert.equal(sniffReferenceMime(Buffer.from("hello world!", "utf8")), null);
});

test("base64Length counts the base64 text of a byte count, the unit the reference limit is in", () => {
  assert.equal(base64Length(0), 0);
  assert.equal(base64Length(1), 4);
  assert.equal(base64Length(2), 4);
  assert.equal(base64Length(3), 4);
  assert.equal(base64Length(4), 8);
  assert.equal(base64Length(5), 8);
  // The 7 MiB default cap: 5_505_024 bytes encode to exactly 7_340_032 characters; one byte more is over it.
  assert.equal(base64Length(5_505_024), 7_340_032);
  assert.equal(base64Length(5_505_024 + 1), 7_340_036);
  assert.equal(base64Length(5_505_025), 7_340_036);
});

test("readReferenceFiles reads a real photo and reports the mime, the basename and the sha256 on this disk", async () => {
  const bytes = pngBytes(24);
  const path = photo("harbour.png", bytes);
  const read = accepted<{ ok: true; files: Map<string, ReferenceFile> }>(await readReferenceFiles([path], 1_000_000));
  const file = read.files.get(path);
  assert.ok(file);
  assert.deepEqual([file.path, file.basename, file.mime], [path, "harbour.png", "image/png"]);
  assert.deepEqual(file.bytes, bytes);
  assert.equal(file.sourceSha256, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(file.sourceSha256.length, 64);
  assert.equal(read.files.size, 1);
  // The same path named twice is read once: the map has one entry, keyed by the path as it was given.
  const twice = accepted<{ ok: true; files: Map<string, ReferenceFile> }>(await readReferenceFiles([path, path], 1_000_000));
  assert.equal(twice.files.size, 1);
  assert.deepEqual([...twice.files.keys()], [path]);
  assert.equal(twice.files.get(path)!.sourceSha256, file.sourceSha256);
});

test("readReferenceFiles refuses a relative path, a file that is not there and a directory", async () => {
  mkdirSync(join(DIR, "a-folder"), { recursive: true });
  const relative = refused(await readReferenceFiles(["relative/photo.png"], 1_000_000));
  assert.equal(relative.code, "WORKFLOW_REFERENCE_NOT_FOUND");
  assert.equal(relative.path, "relative/photo.png");
  assert.match(relative.message, /absolute path is required/);
  const missing = join(DIR, "no-such-photo.png");
  const nothing = refused(await readReferenceFiles([missing], 1_000_000));
  assert.equal(nothing.code, "WORKFLOW_REFERENCE_NOT_FOUND");
  assert.equal(nothing.path, missing);
  const folder = refused(await readReferenceFiles([join(DIR, "a-folder")], 1_000_000));
  assert.equal(folder.code, "WORKFLOW_REFERENCE_NOT_FOUND");
  assert.equal(folder.path, join(DIR, "a-folder"));
  // The first failure is the one that comes back, and it names its own path.
  const first = refused(await readReferenceFiles([nothing.path!, join(DIR, "a-folder")], 1_000_000));
  assert.equal(first.code, "WORKFLOW_REFERENCE_NOT_FOUND");
  assert.equal(first.path, missing);
});

test("readReferenceFiles refuses a file that is not a PNG, JPEG or WebP", async () => {
  const text = photo("notes.txt", Buffer.from("this is not a photo, but it is a file\n", "utf8"));
  const unsupported = refused(await readReferenceFiles([text], 1_000_000));
  assert.equal(unsupported.code, "WORKFLOW_REFERENCE_UNSUPPORTED");
  assert.equal(unsupported.path, text);
  assert.match(unsupported.message, /only PNG, JPEG and WebP photos are supported/);
});

test("readReferenceFiles refuses a photo whose base64 form is over the limit, the limit itself being allowed", async () => {
  // 24 bytes encode to 32 base64 characters: over a 16 byte limit, refused from the size alone.
  const big = photo("big.png", pngBytes(16));
  const tooLarge = refused(await readReferenceFiles([big], 16));
  assert.equal(tooLarge.code, "WORKFLOW_REFERENCE_TOO_LARGE");
  assert.equal(tooLarge.path, big);
  assert.match(tooLarge.message, /32 base64 bytes is over the 16/);
  // 12 bytes encode to exactly 16: the limit is inclusive, so this one is read and is a photo.
  const edge = photo("edge.png", pngBytes(4));
  assert.equal(base64Length(12), 16);
  const readable = accepted<{ ok: true; files: Map<string, ReferenceFile> }>(await readReferenceFiles([edge], 16));
  assert.equal(readable.files.get(edge)!.mime, "image/png");
});

test("loadEditPhotos reads the photos the edits name, once each, and reports the first failing path", async () => {
  const path = photo("edit-photo.png", pngBytes(20));
  const edits: NodeEdit[] = [
    { node: "template-node-3", set: { images: [path] } },
    { node: "kind:reference", set: { images: [path] } },
  ];
  const loaded = accepted<{ ok: true; photos: Map<string, ReferenceFile> }>(await loadEditPhotos(edits, 1_000_000));
  assert.equal(loaded.photos.size, 1);
  assert.equal(loaded.photos.get(path)!.mime, "image/png");
  const missing = join(DIR, "gone.png");
  const failure = refused(await loadEditPhotos([{ node: "template-node-3", set: { images: [path, missing] } }], 1_000_000));
  assert.equal(failure.code, "WORKFLOW_REFERENCE_NOT_FOUND");
  assert.equal((failure.extra as { path: string }).path, missing);
});

test("loadEditPhotos looks at no file when the edits carry no images at all", async () => {
  const none = accepted<{ ok: true; photos: Map<string, ReferenceFile> }>(await loadEditPhotos([], 0));
  assert.equal(none.photos.size, 0);
  // A zero limit would refuse any file that were read: no path is read, so this still comes back ok and empty.
  const withoutImages = accepted<{ ok: true; photos: Map<string, ReferenceFile> }>(await loadEditPhotos([
    { node: "template-node-1", set: { size: "1024x1536", n: 2 } },
    { node: "template-node-0", set: { prompt: "a quieter harbour" } },
  ], 0));
  assert.equal(withoutImages.photos.size, 0);
});

// ---------------------------------------------------------------------------------------------------
// parseEditsFlag: the JSON on the command line, before any file or server is touched.
// ---------------------------------------------------------------------------------------------------

const TEXT = "template-node-0";
const GENERATOR = "template-node-1";
const SAVE = "template-node-2";
const LOADER = "template-node-3";
const ALL_NODES = [TEXT, GENERATOR, SAVE, LOADER];

test("parseEditsFlag treats a flag that was not given as no edits at all", () => {
  const parsed = accepted<{ ok: true; edits: NodeEdit[] }>(parseEditsFlag(undefined));
  assert.deepEqual(parsed.edits, []);
  assert.deepEqual(parsed, { ok: true, edits: [] });
});

test("parseEditsFlag refuses text that is not JSON", () => {
  for (const raw of ["{oops", "not json", "", "[\"a\",", "{'node':'x'}"]) {
    const bad = refused(parseEditsFlag(raw));
    assert.equal(bad.code, "WORKFLOW_EDIT_INVALID", raw);
    assert.match(bad.message, /--edits is not valid JSON/);
  }
});

test("parseEditsFlag passes on the edits' own refusals and keeps the candidates they name", () => {
  const notAList = refused(parseEditsFlag("{}"));
  assert.equal(notAList.code, "WORKFLOW_EDIT_INVALID");
  assert.match(notAList.message, /array of at most 16 items/);
  const badField = refused(parseEditsFlag(JSON.stringify([{ node: GENERATOR, set: { provider: "grok" } }])));
  assert.equal(badField.code, "WORKFLOW_EDIT_FIELD_NOT_ALLOWED");
  assert.match(badField.message, /provider/);
});

test("parseEditsFlag reads a well-formed list in order, keeping each set as it was written", () => {
  const raw = JSON.stringify([
    { node: GENERATOR, set: { size: "1024x1536", n: 4 } },
    { node: "kind:reference", set: { images: ["/abs/photo.png"] } },
  ]);
  const parsed = accepted<{ ok: true; edits: NodeEdit[] }>(parseEditsFlag(raw));
  assert.deepEqual(parsed.edits, [
    { node: GENERATOR, set: { size: "1024x1536", n: 4 } },
    { node: "kind:reference", set: { images: ["/abs/photo.png"] } },
  ]);
});

// ---------------------------------------------------------------------------------------------------
// planGraphEdits: the edits resolved against the template's nodes, and the photos they name connected
// to the image node the run targets.
// ---------------------------------------------------------------------------------------------------

const INSTANCE = (index: number): string => `i_${index}`;

/**
 * The threads workflow: text -> Grok with two image lanes (img1, img2) -> save, with an image-load node on lane img1.
 * `exported` is the template as the app exports it (its own node ids); `source` is the same graph as instantiate returns
 * it, same nodes in the same order under the ids of the opened session.
 */
function threads(loaderData: Record<string, unknown> = {}, connectLoader = true): { exported: TemplateGraph; source: TemplateGraph } {
  const edges: TemplateGraph["edges"] = [
    { id: "e1", source: TEXT, target: GENERATOR, sourceHandle: "output", targetHandle: "input" },
    { id: "e2", source: GENERATOR, target: SAVE, sourceHandle: "output", targetHandle: "input" },
    ...(connectLoader ? [{ id: "e3", source: LOADER, target: GENERATOR, sourceHandle: "refs", targetHandle: "img1" }] : []),
  ];
  const exported: TemplateGraph = {
    nodes: [
      { id: TEXT, type: "textNode", position: { x: 0, y: 0 }, data: { prompt: "a harbour" } },
      { id: GENERATOR, type: "imageNode", position: { x: 200, y: 0 }, data: { provider: "grok", model: "grok-imagine-image", size: "grok:3:4:1k", n: 8, inputCount: 2 } },
      { id: SAVE, type: "imageSaveNode", position: { x: 400, y: 0 }, data: { nodeType: "image-save" } },
      { id: LOADER, type: "elementReferenceNode", position: { x: 0, y: 200 }, data: { nodeType: "element-reference", elementName: "harbour.png", ...loaderData } },
    ],
    edges,
  };
  const instanceOf = new Map(exported.nodes.map((node, index) => [node.id, INSTANCE(index)] as const));
  const source: TemplateGraph = {
    nodes: exported.nodes.map((node, index) => ({ ...node, id: INSTANCE(index) })),
    edges: exported.edges.map((edge, index) => ({ ...edge, id: `se${index + 1}`, source: instanceOf.get(edge.source)!, target: instanceOf.get(edge.target)! })),
  };
  return { exported, source };
}

const loaderPhotos = (paths: string[]): NodeEdit => ({ node: LOADER, set: { images: paths } });
const TARGET = INSTANCE(1);

test("planGraphEdits applies a photo and a generator edit and reports both, before any photo is attached", () => {
  const { exported, source } = threads();
  const graph = sessionGraphOfTemplate(source);
  const before = structuredClone(graph);
  const planned = accepted<{ ok: true; graph: SessionGraph; resolved: ResolvedEdit[] }>(planGraphEdits({
    source, exported, graph, targets: [TARGET],
    edits: [loaderPhotos(["/abs/photo.png"]), { node: GENERATOR, set: { size: "1024x1536", n: 2 } }],
    promptNodeId: null,
  }));
  // The generator takes the new size and count; every other key of its data comes through as it was.
  const generator = planned.graph.nodes.find((node) => node.id === TARGET)!.data;
  assert.equal(generator.size, "1024x1536");
  assert.equal(generator.n, 2);
  assert.deepEqual([generator.provider, generator.model, generator.inputCount], ["grok", "grok-imagine-image", 2]);
  // The image-load node is untouched for now: the photos live in the app, not in the saved graph.
  const loader = planned.graph.nodes.find((node) => node.id === INSTANCE(3))!.data;
  const loaderBefore = before.nodes.find((node) => node.id === INSTANCE(3))!.data;
  assert.deepEqual(loader, loaderBefore);
  assert.equal("elementId" in loader, false);
  assert.equal("images" in loader, false);
  // Only the edited node changed, and the graph passed in was not touched.
  assert.deepEqual(graph, before);
  for (const node of planned.graph.nodes) {
    if (node.id === TARGET) continue;
    assert.deepEqual(node, before.nodes.find((other) => other.id === node.id));
  }
  // Each resolved edit names the node by the id the caller used and by the session's own id.
  assert.deepEqual(planned.resolved, [
    { selector: LOADER, node: LOADER, nodeId: INSTANCE(3), kind: "reference", set: { images: ["/abs/photo.png"] } },
    { selector: GENERATOR, node: GENERATOR, nodeId: TARGET, kind: "generator", set: { size: "1024x1536", n: 2 } },
  ]);
});

test("planGraphEdits refuses an export that no longer lines up with the instantiated template", () => {
  const { exported, source } = threads();
  const shorter: TemplateGraph = { nodes: exported.nodes.slice(0, 3), edges: exported.edges };
  const mismatch = refused(planGraphEdits({
    source, exported: shorter, graph: sessionGraphOfTemplate(source), targets: [TARGET], edits: [], promptNodeId: null,
  }));
  assert.equal(mismatch.code, "WORKFLOW_TEMPLATE_SHAPE_MISMATCH");
  assert.match(mismatch.message, /3 vs 4/);
});

test("planGraphEdits refuses an image-load node the run reads that would be left with no photo", () => {
  const { exported, source } = threads();
  const empty = refused(planGraphEdits({
    source, exported, graph: sessionGraphOfTemplate(source), targets: [TARGET],
    edits: [{ node: GENERATOR, set: { n: 4 } }], promptNodeId: null,
  }));
  assert.equal(empty.code, "WORKFLOW_REFERENCE_EMPTY");
  assert.deepEqual(empty.extra, { nodes: [INSTANCE(3)] });
  assert.match(empty.message, /has no photo/);
});

test("planGraphEdits leaves an image-load node that already holds a photo alone", () => {
  const { exported, source } = threads({ elementId: "el-7", refCount: 2, missing: false });
  const graph = sessionGraphOfTemplate(source);
  const planned = accepted<{ ok: true; graph: SessionGraph; resolved: ResolvedEdit[] }>(planGraphEdits({
    source, exported, graph, targets: [TARGET], edits: [], promptNodeId: null,
  }));
  assert.deepEqual(planned.resolved, []);
  assert.deepEqual(planned.graph, graph);
  assert.equal(planned.graph.nodes.find((node) => node.id === INSTANCE(3))!.data.elementId, "el-7");
});

test("planGraphEdits refuses a photo for an image-load node the target does not read", () => {
  const { exported, source } = threads({}, false);
  const notConnected = refused(planGraphEdits({
    source, exported, graph: sessionGraphOfTemplate(source), targets: [TARGET],
    edits: [loaderPhotos(["/abs/photo.png"])], promptNodeId: null,
  }));
  assert.equal(notConnected.code, "WORKFLOW_REFERENCE_NOT_CONNECTED");
  assert.deepEqual(notConnected.extra, { node: LOADER });
  assert.match(notConnected.message, new RegExp(TARGET));
});

test("planGraphEdits refuses an edit that sets the prompt the top-level flag already set, and only on that node", () => {
  const { exported, source } = threads();
  const edits: NodeEdit[] = [loaderPhotos(["/abs/photo.png"]), { node: TEXT, set: { prompt: "a quieter harbour" } }];
  const conflict = refused(planGraphEdits({
    source, exported, graph: sessionGraphOfTemplate(source), targets: [TARGET], edits, promptNodeId: INSTANCE(0),
  }));
  assert.equal(conflict.code, "WORKFLOW_EDIT_CONFLICT");
  assert.deepEqual(conflict.extra, { candidates: [TEXT] });
  // The same edit with the top-level prompt on another node is fine.
  const planned = accepted<{ ok: true; graph: SessionGraph; resolved: ResolvedEdit[] }>(planGraphEdits({
    source, exported, graph: sessionGraphOfTemplate(source), targets: [TARGET], edits, promptNodeId: TARGET,
  }));
  assert.equal(planned.graph.nodes.find((node) => node.id === INSTANCE(0))!.data.prompt, "a quieter harbour");
  // The top-level prompt went to the generator, so the generator keeps the empty prompt it was saved with.
  assert.equal(planned.graph.nodes.find((node) => node.id === TARGET)!.data.prompt, "");
  assert.deepEqual(planned.resolved.map((edit) => edit.node), [LOADER, TEXT]);
});

test("planGraphEdits names every node of the template when an edit points at one that is not there", () => {
  const { exported, source } = threads();
  const unknown = refused(planGraphEdits({
    source, exported, graph: sessionGraphOfTemplate(source), targets: [TARGET],
    edits: [{ node: "nope", set: { n: 1 } }], promptNodeId: null,
  }));
  assert.equal(unknown.code, "WORKFLOW_EDIT_NODE_NOT_FOUND");
  assert.deepEqual((unknown.extra as { candidates: string[] }).candidates, ALL_NODES);
  assert.match(unknown.message, /no node named "nope"/);
});

// ---------------------------------------------------------------------------------------------------
// checkReferenceDelivery: the photos have to be in the plan the server made, not merely in the graph.
// ---------------------------------------------------------------------------------------------------

const deliveryGraph = (): SessionGraph => sessionGraphOfTemplate(threads({ elementId: "el-1", refCount: 1, missing: false }).source);
const SOURCE_HASH = sha("photo-as-written-to-disk");
const STORED_HASH = sha("the-apps-own-copy");

const delivered = (node: string, nodeId: string, hashes: Array<{ sourceSha256: string; storedSha256: string }>): AttachedReferenceRecord => ({
  node, nodeId, elementId: "el-1", elementName: "harbour.png", owned: true,
  images: hashes.map((image, index) => ({ path: `/abs/photo-${index}.png`, filename: `photo-${index}.png`, ...image })),
});
const onePhoto = (node: string, nodeId: string): AttachedReferenceRecord =>
  delivered(node, nodeId, [{ sourceSha256: SOURCE_HASH, storedSha256: STORED_HASH }]);

/** A plan step of a generator: its inputs as the app listed them (a `refs` input carries the hash of the stored copy). */
const genStep = (nodeId: string, hash: string | undefined, port = "refs"): PlanStepLike =>
  ({ nodeId, nodeType: "image.generate", inputs: [{ port, ...(hash === undefined ? {} : { sha256: hash }) }] });
const eightSteps = (hash: string | undefined): PlanStepLike[] => Array.from({ length: 8 }, () => genStep(TARGET, hash));

test("every step of the run lists the photo's stored hash: the photos are in the plan", () => {
  const graph = deliveryGraph();
  const result = accepted<{ ok: true; references: ReferenceDelivery[] }>(
    checkReferenceDelivery(graph, eightSteps(STORED_HASH), [onePhoto(LOADER, INSTANCE(3))]));
  assert.equal(result.references.length, 1);
  const reference = result.references[0]!;
  assert.deepEqual([reference.node, reference.nodeId], [LOADER, INSTANCE(3)]);
  assert.deepEqual([reference.feedsSteps, reference.deliveredSteps], [8, 8]);
  assert.deepEqual(reference.images.map((image) => image.storedSha256), [STORED_HASH]);
});

test("an element of two photos is delivered only where a step lists both of them", () => {
  const graph = deliveryGraph();
  const both = delivered(LOADER, INSTANCE(3), [
    { sourceSha256: sha("one"), storedSha256: sha("one-stored") },
    { sourceSha256: sha("two"), storedSha256: sha("two-stored") },
  ]);
  const steps = Array.from({ length: 8 }, () => ({ nodeId: TARGET, nodeType: "image.generate",
    inputs: [{ port: "refs", sha256: sha("one-stored") }, { port: "refs", sha256: sha("two-stored") }] }));
  const full = accepted<{ ok: true; references: ReferenceDelivery[] }>(checkReferenceDelivery(graph, steps, [both]));
  assert.deepEqual([full.references[0]!.feedsSteps, full.references[0]!.deliveredSteps], [8, 8]);
  // With only the first photo's hash the plan carries half the element, which is not the element.
  const half = refused(checkReferenceDelivery(graph, [genStep(TARGET, sha("one-stored"))], [both]));
  assert.equal(half.code, "WORKFLOW_REFERENCE_NOT_IN_PLAN");
  assert.deepEqual((half as unknown as { references: ReferenceDelivery[] }).references.map((entry) => entry.deliveredSteps), [0]);
  assert.match(half.message, /0 of 1/);
});

test("a step of the run that lists no photo is reported with the count of the steps that do", () => {
  const graph = deliveryGraph();
  const steps = [...eightSteps(STORED_HASH).slice(0, 7), genStep(TARGET, undefined, "prompt")];
  const missing = refused(checkReferenceDelivery(graph, steps, [onePhoto(LOADER, INSTANCE(3))]));
  assert.equal(missing.code, "WORKFLOW_REFERENCE_NOT_IN_PLAN");
  assert.deepEqual((missing as unknown as { references: ReferenceDelivery[] }).references.map((entry) => [entry.feedsSteps, entry.deliveredSteps]), [[8, 7]]);
  assert.match(missing.message, /7 of 8 image steps list its photos/);
  assert.match(missing.message, new RegExp(LOADER));
  assert.match(missing.message, /nothing was submitted/);
});

test("an image-load node no step of the plan reads is reported on its own", () => {
  const graph = deliveryGraph();
  const elsewhere = Array.from({ length: 8 }, () => genStep("n_elsewhere", STORED_HASH));
  const unread = refused(checkReferenceDelivery(graph, elsewhere, [onePhoto(LOADER, INSTANCE(3))]));
  assert.equal(unread.code, "WORKFLOW_REFERENCE_NOT_IN_PLAN");
  assert.deepEqual((unread as unknown as { references: ReferenceDelivery[] }).references.map((entry) => [entry.feedsSteps, entry.deliveredSteps]), [[0, 0]]);
  assert.match(unread.message, /no image step of the plan reads this node/);
});

test("a step that lists the hash of the file on this disk, not of the app's copy, has not been delivered", () => {
  const graph = deliveryGraph();
  assert.notEqual(SOURCE_HASH, STORED_HASH);
  const wrong = refused(checkReferenceDelivery(graph, eightSteps(SOURCE_HASH), [onePhoto(LOADER, INSTANCE(3))]));
  assert.equal(wrong.code, "WORKFLOW_REFERENCE_NOT_IN_PLAN");
  assert.match(wrong.message, /0 of 8 image steps list its photos/);
});

test("a plan that lists no input hash at all names the older app it came from", () => {
  const graph = deliveryGraph();
  assert.equal(planReportsInputHashes(eightSteps(undefined)), false);
  assert.equal(planReportsInputHashes(eightSteps(STORED_HASH)), true);
  assert.equal(planReportsInputHashes([{ nodeId: "x", nodeType: "image.generate", inputs: [{ port: "refs", sha256: null }] }]), true);
  assert.equal(planReportsInputHashes([{ nodeId: "x", nodeType: "image.generate", inputs: [{ port: "refs" }] }]), false);
  assert.equal(planReportsInputHashes([]), false);
  assert.equal(planReportsInputHashes([{ nodeId: "x", nodeType: "mpw.enhance" }]), false);
  const old = refused(checkReferenceDelivery(graph, eightSteps(undefined), [onePhoto(LOADER, INSTANCE(3))]));
  assert.equal(old.code, "WORKFLOW_REFERENCE_NOT_IN_PLAN");
  assert.match(old.message, /update HeiTuz/);
});

test("steps that are not image generations are not asked for the photos", () => {
  const graph = deliveryGraph();
  const steps: PlanStepLike[] = [...eightSteps(STORED_HASH),
    { nodeId: INSTANCE(0), nodeType: "mpw.enhance", inputs: [{ port: "prompt", sha256: sha("words") }] },
    { nodeId: INSTANCE(2), nodeType: "image.save", inputs: [] }];
  const result = accepted<{ ok: true; references: ReferenceDelivery[] }>(
    checkReferenceDelivery(graph, steps, [onePhoto(LOADER, INSTANCE(3))]));
  assert.deepEqual([result.references[0]!.feedsSteps, result.references[0]!.deliveredSteps], [8, 8]);
  // A plan of MPW and save steps only has no image-generation step that could read the photo, so the node is unread.
  const noGenerations = refused(checkReferenceDelivery(graph, [
    { nodeId: INSTANCE(0), nodeType: "mpw.enhance", inputs: [] },
    { nodeId: INSTANCE(2), nodeType: "image.save", inputs: [] },
  ], [onePhoto(LOADER, INSTANCE(3))]));
  assert.equal(noGenerations.code, "WORKFLOW_REFERENCE_NOT_IN_PLAN");
  assert.match(noGenerations.message, /no image step of the plan reads this node/);
});

test("a photo on a generator the run takes from feeds that generator's own step and every step after it", () => {
  // The loader feeds A; A's result feeds B, so the loader is upstream of B as well.
  const chain: SessionGraph = {
    nodes: [
      { id: "i_a", x: 0, y: 0, data: { provider: "grok", prompt: "a" } },
      { id: "i_b", x: 0, y: 0, data: { provider: "grok", prompt: "b" } },
      { id: "i_l", x: 0, y: 0, data: { nodeType: "element-reference", elementId: "el-9", elementName: "harbour.png" } },
    ],
    edges: [
      { id: "e1", source: "i_l", target: "i_a", data: { targetHandle: "img1" } },
      { id: "e2", source: "i_a", target: "i_b", data: { targetHandle: "img1" } },
    ],
  };
  const photo = onePhoto(LOADER, "i_l");
  const both = accepted<{ ok: true; references: ReferenceDelivery[] }>(checkReferenceDelivery(chain,
    [genStep("i_a", STORED_HASH), genStep("i_b", STORED_HASH)], [photo]));
  assert.deepEqual([both.references[0]!.feedsSteps, both.references[0]!.deliveredSteps], [2, 2]);
  // The step after A reads the photo too, so it alone is a delivery.
  const later = accepted<{ ok: true; references: ReferenceDelivery[] }>(checkReferenceDelivery(chain, [genStep("i_b", STORED_HASH)], [photo]));
  assert.deepEqual([later.references[0]!.feedsSteps, later.references[0]!.deliveredSteps], [1, 1]);
  // The photo dropped from the step after A is still a photo missing from a step that reads it.
  const dropped = refused(checkReferenceDelivery(chain, [genStep("i_a", STORED_HASH), genStep("i_b", sha("other"))], [photo]));
  assert.equal(dropped.code, "WORKFLOW_REFERENCE_NOT_IN_PLAN");
  assert.match(dropped.message, /1 of 2 image steps list its photos/);
});
