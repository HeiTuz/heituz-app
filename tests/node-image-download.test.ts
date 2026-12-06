import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./_renderUi.ts";

const saveModulePath = fileURLToPath(new URL("../ui/src/lib/nodeSaveImages.ts", import.meta.url));

interface CapturedClick { href: string; filename: string }
interface StubAnchor { href: string; download: string; click(): void }

function installStubs() {
  const clicks: CapturedClick[] = [];
  const blobs = new Map<string, Blob>();
  const fetchCalls: string[] = [];
  let sequence = 0;
  let respond: () => Promise<Response> = async () => new Response("");
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  const originalFetch = globalThis.fetch;
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const documentStub = {
    createElement(tag: string): StubAnchor {
      if (tag !== "a") throw new Error(`unexpected element: ${tag}`);
      const anchor: StubAnchor = { href: "", download: "", click: () => { clicks.push({ href: anchor.href, filename: anchor.download }); } };
      return anchor;
    },
  };
  Object.defineProperty(globalThis, "document", { configurable: true, value: documentStub });
  URL.createObjectURL = (blob: Blob) => { const url = `blob:stub-${++sequence}`; blobs.set(url, blob); return url; };
  URL.revokeObjectURL = (url: string) => { blobs.delete(url); };
  globalThis.fetch = (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetchCalls.push(url);
    return respond();
  };
  return {
    clicks, blobs, fetchCalls,
    respondWith(implementation: () => Promise<Response>) { respond = implementation; },
    restore() {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      globalThis.fetch = originalFetch;
      if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
      else Reflect.deleteProperty(globalThis, "document");
    },
  };
}

const saveModule = await loadUiModule<{ downloadImage: (url: string) => Promise<void>; imageArchive: (urls: readonly string[]) => Promise<Uint8Array> }>(
  `export * from ${JSON.stringify(saveModulePath)};`);
const { downloadImage, imageArchive } = saveModule;

test("download-image HTTP 404 rejects and triggers no anchor download", async () => {
  const stubs = installStubs();
  try {
    stubs.respondWith(async () => new Response("missing", { status: 404 }));
    await assert.rejects(() => downloadImage("/generated/pic.png"), /IMAGE_DOWNLOAD_404/);
    assert.equal(stubs.fetchCalls.length, 1);
    assert.deepEqual(stubs.clicks, []);
  } finally { stubs.restore(); }
});

test("download-image HTTP 500 rejects and triggers no anchor download", async () => {
  const stubs = installStubs();
  try {
    stubs.respondWith(async () => new Response("boom", { status: 500 }));
    await assert.rejects(() => downloadImage("/generated/pic.png"), /IMAGE_DOWNLOAD_500/);
    assert.equal(stubs.fetchCalls.length, 1);
    assert.deepEqual(stubs.clicks, []);
  } finally { stubs.restore(); }
});

test("download-image a rejected fetch propagates and triggers no anchor download", async () => {
  const stubs = installStubs();
  try {
    stubs.respondWith(() => Promise.reject(new TypeError("network down")));
    await assert.rejects(() => downloadImage("/generated/pic.png"), TypeError);
    assert.equal(stubs.fetchCalls.length, 1);
    assert.deepEqual(stubs.clicks, []);
  } finally { stubs.restore(); }
});

test("download-image external URLs are rejected before any fetch or download", async () => {
  const stubs = installStubs();
  try {
    for (const url of ["https://evil.invalid/image.png", "http://evil.invalid/image.png", "//evil.invalid/image.png"]) {
      await assert.rejects(() => downloadImage(url), /INVALID_IMAGE_SOURCE/);
    }
    assert.equal(stubs.fetchCalls.length, 0);
    assert.deepEqual(stubs.clicks, []);
  } finally { stubs.restore(); }
});

test("download-image a successful fetch saves the decoded filename and original bytes", async (t) => {
  const stubs = installStubs();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 7]);
    stubs.respondWith(async () => new Response(bytes));
    await downloadImage("/generated/prompt%20v2.png");
    assert.equal(stubs.fetchCalls.length, 1);
    assert.equal(stubs.fetchCalls[0], "/generated/prompt%20v2.png");
    assert.equal(stubs.clicks.length, 1);
    const click = stubs.clicks[0];
    assert.ok(click, "one anchor download was captured");
    assert.equal(click.filename, "prompt v2.png");
    const blob = stubs.blobs.get(click.href);
    assert.ok(blob, "anchor href was a created blob object URL");
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
    t.mock.timers.tick(30_000);
    assert.equal(stubs.blobs.size, 0, "the object URL was revoked after the save");
  } finally { stubs.restore(); }
});

const HASH = "ab".repeat(32);

test("a cut-out of the segmenter, in its own hash folder, is saved under a flat name; the folder is the only sub-path accepted", async (t) => {
  const stubs = installStubs();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    stubs.respondWith(async () => new Response(new Uint8Array([137, 80, 78, 71])));
    await downloadImage(`/generated/segments/${HASH}/2.png`);
    assert.deepEqual(stubs.fetchCalls, [`/generated/segments/${HASH}/2.png`]);
    assert.deepEqual(stubs.clicks.map((click) => click.filename), [`seg_${HASH}_2.png`]);
    const refused = [`/generated/segments/${"ab".repeat(31)}/2.png`, `/generated/segments/${HASH}/2.jpg`, `/generated/segments/${HASH}/`, `/generated/segments/${HASH}/..%2F2.png`,
      `/generated/segments/${HASH}/2.png?x=1`, `/generated/segments/${HASH}/2.png#x`, `/generated/other/${HASH}/2.png`, `/generated/${HASH}/2.png`, `/generated/segments/${HASH}/2/3.png`];
    for (const url of refused) await assert.rejects(() => downloadImage(url), /INVALID_IMAGE_SOURCE/, url);
    assert.equal(stubs.fetchCalls.length, 1, "nothing refused was fetched");
  } finally { stubs.restore(); }
});

test("a zip of cut-outs holds flat entry names, one per cut-out, with each file's own bytes", async () => {
  const stubs = installStubs();
  try {
    const bytesOf = new Map<string, number>();
    stubs.respondWith(async () => new Response(new Uint8Array([137, 80, 78, 71, stubs.fetchCalls.length])));
    const other = "cd".repeat(32);
    const urls = [`/generated/segments/${HASH}/1.png`, `/generated/segments/${other}/1.png`, "/generated/flat.png"];
    const zip = await imageArchive(urls);
    const names: string[] = [];
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    for (let at = 0; at + 30 < zip.length && view.getUint32(at, true) === 0x04034b50;) {
      const size = view.getUint32(at + 18, true), nameLength = view.getUint16(at + 26, true);
      names.push(new TextDecoder().decode(zip.subarray(at + 30, at + 30 + nameLength)));
      bytesOf.set(names.at(-1)!, zip[at + 30 + nameLength + size - 1]!);
      at += 30 + nameLength + size;
    }
    assert.deepEqual(names, [`seg_${HASH}_1.png`, `seg_${other}_1.png`, "flat.png"], "no folder, and cut-outs of two pictures do not share a name");
    assert.deepEqual([...bytesOf.values()], [1, 2, 3], "each entry has the bytes of its own file");
    assert.deepEqual(stubs.fetchCalls, urls);
    await assert.rejects(() => imageArchive([`/generated/segments/x/1.png`]), /INVALID_IMAGE_SOURCE/);
  } finally { stubs.restore(); }
});
