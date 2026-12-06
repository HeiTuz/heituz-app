import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfigDir, defaultLibraryDir, resolveGeneratedDir } from "../lib/appPaths.ts";
import { APP_ID, isImgGen2Health } from "../lib/appIdentity.ts";

test("settings and database root: Application Support on macOS, a dot folder elsewhere", () => {
  assert.equal(defaultConfigDir("/Users/u", "darwin"), "/Users/u/Library/Application Support/HeiTuz");
  assert.equal(defaultConfigDir("/home/u", "linux"), "/home/u/.heituz");
  assert.equal(defaultConfigDir("/home/u", "win32"), "/home/u/.heituz");
});

test("the image library lives under Documents/HeiTuz/Library", () => {
  assert.equal(defaultLibraryDir("/Users/u"), "/Users/u/Documents/HeiTuz/Library");
});

test("the desktop resolves the same image folder the server writes to", () => {
  assert.equal(resolveGeneratedDir({}, "/Users/u"), "/Users/u/Documents/HeiTuz/Library");
  assert.equal(resolveGeneratedDir({ configDir: "/data/imggen2" }, "/Users/u"), "/data/imggen2/generated");
  assert.equal(resolveGeneratedDir({ configDir: "/data/imggen2", generatedDir: "/media/out" }, "/Users/u"), "/media/out");
});

test("only a health answer carrying app: imggen2 counts as a HeiTuz server", () => {
  assert.equal(APP_ID, "imggen2");
  assert.equal(isImgGen2Health({ ok: true, app: "imggen2", pid: 1 }), true);
  for (const body of [{ ok: true, pid: 1 }, { ok: true, app: "other", pid: 1 }, { app: "IMGGEN2" }, null, undefined, "imggen2", [], 7]) {
    assert.equal(isImgGen2Health(body), false, JSON.stringify(body));
  }
});
