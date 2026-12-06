import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { RETOUCH_ASSET_FILES } from "../ui/src/lib/retouch/retouchAssets.ts";

const root = process.cwd();
const publicDir = join(root, "ui/public/retouch");
const manifest = JSON.parse(readFileSync(join(publicDir, "manifest.json"), "utf8"));
const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

test("manifest lists exactly the files the detector loads", () => {
  const listed = manifest.files.map((file: { path: string }) => file.path).sort();
  assert.deepEqual(listed, [...RETOUCH_ASSET_FILES].sort());
});

test("every bundled model and wasm file matches its recorded size and sha256", () => {
  for (const file of manifest.files) {
    const path = join(publicDir, file.path);
    assert.ok(existsSync(path), `${file.path} is missing`);
    assert.equal(statSync(path).size, file.bytes, `${file.path} size`);
    assert.equal(sha256(path), file.sha256, `${file.path} sha256`);
  }
});

test("each entry records where it came from and under which license, and nothing points at a CDN at runtime", () => {
  for (const file of manifest.files) {
    assert.match(file.sourceUrl, /^https:\/\/(storage\.googleapis\.com\/mediapipe-models\/|registry\.npmjs\.org\/)/, file.path);
    assert.ok(file.license && file.license.length > 0, `${file.path} license`);
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
  }
  for (const path of RETOUCH_ASSET_FILES) assert.doesNotMatch(path, /^[a-z]+:\/\//, "runtime paths must be local");
});

test("the bundled wasm is the build that ships with the pinned @mediapipe/tasks-vision", () => {
  const pkgPath = join(root, "ui/node_modules/@mediapipe/tasks-vision/package.json");
  const uiPackage = JSON.parse(readFileSync(join(root, "ui/package.json"), "utf8"));
  assert.equal(uiPackage.dependencies["@mediapipe/tasks-vision"], manifest.package.version, "ui/package.json must pin the exact version");
  if (!existsSync(pkgPath)) return;
  const installed = JSON.parse(readFileSync(pkgPath, "utf8"));
  if (installed.version !== manifest.package.version) return;
  for (const file of manifest.files.filter((entry: { path: string }) => entry.path.startsWith("wasm/"))) {
    const shipped = join(root, "ui/node_modules/@mediapipe/tasks-vision", file.path);
    assert.equal(sha256(shipped), file.sha256, `${file.path} differs from the npm package`);
  }
});
