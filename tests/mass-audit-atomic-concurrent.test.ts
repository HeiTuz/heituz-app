import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { config } from "../config.ts";
import { atomicWriteJson, safeWriteSidecar } from "../lib/atomicWrite.ts";
import { deleteWorkflow, listWorkflows, putWorkflow } from "../lib/comfyWorkflowStore.ts";

const record = (id: string) => ({
  id, label: id, origin: "http://127.0.0.1:8188", params: [],
  graph: {
    "6": { class_type: "CLIPTextEncode", inputs: { text: "hello" } },
    "9": { class_type: "SaveImage", inputs: { filename_prefix: "x" } },
  },
  bind: { prompt: { node: "6", input: "text" }, output: { node: "9" } },
});

test("STORAGE-03: concurrent publication and workflow mutations retain successful writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "imggen2-atomic-concurrent-"));
  const original = config.storage.configDir;
  config.storage.configDir = dir;
  try {
    const path = join(dir, "meta.json");
    const writes = await Promise.allSettled([atomicWriteJson(path, { id: "a" }), atomicWriteJson(path, { id: "b" })]);
    const saves = await Promise.allSettled([putWorkflow(record("audit-a")), putWorkflow(record("audit-b"))]);
    assert.deepEqual({
      writes: writes.map((row) => row.status), saves: saves.map((row) => row.status),
      ids: (await listWorkflows()).map((row) => row.id),
    }, { writes: ["fulfilled", "fulfilled"], saves: ["fulfilled", "fulfilled"], ids: ["audit-a", "audit-b"] });
    assert.ok(["a", "b"].includes(JSON.parse(await readFile(path, "utf8")).id));
    const mixed = await Promise.all([deleteWorkflow("audit-a"), putWorkflow(record("audit-c"))]);
    assert.equal(mixed[0], true);
    assert.deepEqual((await listWorkflows()).map((row) => row.id), ["audit-b", "audit-c"]);
    await assert.rejects(putWorkflow(record("audit-b")), { code: "COMFY_WORKFLOW_ID_TAKEN", status: 409 });
    assert.equal(await deleteWorkflow("audit-b"), true);
    assert.deepEqual(await Promise.all([deleteWorkflow("audit-c"), deleteWorkflow("audit-c")]), [true, false]);
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    await assert.rejects(atomicWriteJson(path, cyclic), TypeError);
    await safeWriteSidecar(path, cyclic);
    assert.ok(["a", "b"].includes(JSON.parse(await readFile(path, "utf8")).id));
    assert.deepEqual((await readdir(dir)).sort(), ["comfy", "meta.json"]);
    assert.deepEqual(await readdir(join(dir, "comfy")), ["workflows.json"]);
    assert.deepEqual(JSON.parse(await readFile(join(dir, "comfy", "workflows.json"), "utf8")), []);
  } finally {
    config.storage.configDir = original;
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
