import assert from "node:assert/strict";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { after, beforeEach, mock, test } from "node:test";
import express from "express";
import { getDb, closeDb } from "../lib/db.ts";

mock.module(new URL("../lib/db.js", import.meta.url).href, { namedExports: { getDb } });
const { registerPromptRoutes } = await import("../routes/prompts.ts");
const app = express();
registerPromptRoutes(app, {});
const transport = createServer(app);
beforeEach(() => {
  getDb().exec("DELETE FROM prompts; DELETE FROM prompt_folders WHERE id NOT IN ('__root__', '__trash__')");
});
after(() => closeDb());

function request(method: string, url: string, body?: unknown): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve) => {
    const socket = new Socket();
    const req = new IncomingMessage(socket);
    req.method = method;
    req.url = url;
    req.headers = {};
    Object.assign(req, { body });
    const res = new ServerResponse(req);
    res.end = (bytes?: unknown) => {
      socket.destroy();
      resolve({ status: res.statusCode, body: bytes ? JSON.parse(String(bytes)) : null });
      return res;
    };
    transport.emit("request", req, res);
  });
}

test("SERVER-04 static export and folders GETs remain reachable alongside prompt IDs", async () => {
  const db = getDb();
  db.prepare("INSERT INTO prompt_folders (id, parent_id, name) VALUES (?, ?, ?)").run("folder", "__root__", "Shared");
  db.prepare("INSERT INTO prompts (id, folder_id, name, text) VALUES (?, ?, ?, ?)").run("prompt", "folder", "Saved", "fixture");
  const exported = await request("GET", "/api/prompts/export");
  assert.equal(exported.status, 200);
  assert.ok(exported.body && typeof exported.body === "object" && "version" in exported.body && "folders" in exported.body && "prompts" in exported.body);
  assert.equal(exported.body.version, 1);
  assert.deepEqual(exported.body.folders, [{ id: "folder", name: "Shared", parentId: "__root__" }]);
  assert.deepEqual(exported.body.prompts, [{ id: "prompt", folderId: "folder", name: "Saved", text: "fixture", tags: [], mode: null, isFavorite: false }]);
  const folders = await request("GET", "/api/prompts/folders");
  assert.equal(folders.status, 200);
  assert.ok(folders.body && typeof folders.body === "object" && "folders" in folders.body && Array.isArray(folders.body.folders));
  assert.deepEqual(folders.body.folders.map(({ id, parentId, name }) => ({ id, parentId, name })), [{ id: "folder", parentId: "__root__", name: "Shared" }]);
  assert.equal((await request("GET", "/api/prompts/prompt")).status, 200);
  assert.deepEqual(await request("GET", "/api/prompts/missing"), { status: 404, body: { error: "Not found" } });
});

test("SERVER-05 import maps merged and new folder parents while keeping overrides and text-folder duplicates", async () => {
  const db = getDb();
  const insertFolder = db.prepare("INSERT INTO prompt_folders (id, parent_id, name) VALUES (?, ?, ?)");
  insertFolder.run("destination", "__root__", "shared-folder");
  insertFolder.run("destination-child", "destination", "child");
  insertFolder.run("override", "__root__", "override");
  db.prepare("INSERT INTO prompts (id, folder_id, name, text) VALUES (?, ?, ?, ?)").run("existing", "destination", "keep", "keep in shared folder");
  const imported = await request("POST", "/api/prompts/import", {
    folders: [
      { id: "foreign-grandchild", parentId: "foreign-child", name: "new" },
      { id: "foreign-child", parentId: "foreign-folder", name: "CHILD" },
      { id: "foreign-folder", parentId: "__root__", name: "shared-folder" },
      { id: "foreign-new", parentId: "__root__", name: "new root" },
      { id: "foreign-new-child", parentId: "foreign-new", name: "new child" },
    ],
    prompts: [
      { id: "duplicate", text: "keep in shared folder", folderId: "foreign-folder" },
      { id: "merged", text: "merged child", folderId: "foreign-child" },
      { id: "new", text: "new grandchild", folderId: "foreign-grandchild" },
      { id: "new-child", text: "new child", folderId: "foreign-new-child" },
      { id: "overridden", text: "keep in shared folder", folderId: "override" },
      { id: "unknown", text: "unknown folder", folderId: "missing" },
      { id: "root", text: "no folder" },
      { id: "same-batch-duplicate", text: "merged child", folderId: "foreign-child" },
    ],
  });
  assert.deepEqual(imported, { status: 200, body: { foldersCreated: 3, promptsImported: 6, duplicatesSkipped: 2 } });
  assert.deepEqual(db.prepare("SELECT id, parent_id FROM prompt_folders WHERE id LIKE 'foreign-%' ORDER BY id").all(), [
    { id: "foreign-grandchild", parent_id: "destination-child" },
    { id: "foreign-new", parent_id: "__root__" }, { id: "foreign-new-child", parent_id: "foreign-new" },
  ]);
  assert.deepEqual(db.prepare("SELECT id, folder_id FROM prompts ORDER BY id").all(), [
    { id: "existing", folder_id: "destination" }, { id: "merged", folder_id: "destination-child" },
    { id: "new", folder_id: "foreign-grandchild" }, { id: "new-child", folder_id: "foreign-new-child" },
    { id: "overridden", folder_id: "override" }, { id: "root", folder_id: "__root__" },
    { id: "unknown", folder_id: "__root__" },
  ]);
});
