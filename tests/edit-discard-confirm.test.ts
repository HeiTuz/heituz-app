import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/**
 * The question "unapplied edits will be lost" of the two edit screens is drawn by the screens themselves (`useDiscardConfirm`, a ConfirmDialog),
 * not by the app-wide confirm queue. The behaviour (the leave guard waits for the answer, Escape answers no) is in `flow-edit-session.spec.ts`.
 */
const read = (path: string) => readFileSync(path, "utf8");
const SCREENS = [
  "ui/src/components/canvas-mode/CanvasModeWorkspace.tsx",
  "ui/src/components/canvas-mode/retouch/useCanvasRetouch.ts",
  "ui/src/components/photo-edit/PhotoEditEditor.tsx",
];

test("neither edit screen asks the discard question through the app-wide confirm queue", () => {
  for (const file of SCREENS) {
    const source = read(file);
    assert.doesNotMatch(source, /confirmQueue|askConfirm|discardPhotoEditDialog|discardRetouchDialog/, file);
  }
  assert.match(read("ui/src/components/canvas-mode/CanvasModeWorkspace.tsx"), /useDiscardConfirm\(\)/);
  assert.match(read("ui/src/components/photo-edit/PhotoEditEditor.tsx"), /useDiscardConfirm\(\)/);
});

test("the host is a destructive ConfirmDialog whose answer is a promise: cancel, Escape and a screen that goes away answer no", () => {
  const host = read("ui/src/components/canvas-mode/useDiscardConfirm.tsx");
  assert.match(host, /<ConfirmDialog[\s\S]*destructive[\s\S]*onConfirm=\{\(\) => settle\(true\)\}[\s\S]*onCancel=\{\(\) => settle\(false\)\}/);
  assert.match(host, /if \(answer\.current\) return Promise\.resolve\(false\);/, "a second question while one is open is answered no");
  assert.match(host, /useEffect\(\(\) => \(\) => \{[\s\S]*resolve\?\.\(false\);/, "a screen that goes away mid-question answers no");
  for (const key of ["manage.discardPhotoEditTitle", "manage.discardPhotoEditConfirm", "manage.discardPhotoEdit", "manage.discardRetouchTitle", "manage.discardRetouchConfirm", "manage.discardRetouch"]) {
    assert.ok(host.includes(`t("${key}")`), `${key} is read by a literal key`);
  }
});
