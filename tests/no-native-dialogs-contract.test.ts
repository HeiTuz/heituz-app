import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { test } from "node:test";

/**
 * The app asks with its own dialogs (P5b): a native confirm or prompt cannot be themed, translated per locale in Electron,
 * focus-trapped or tested. New code must not add one. What still uses one is frozen below by file and count; moving a screen
 * to the app's dialog means lowering its number here in the same change (a number that is too high fails too, so the list
 * cannot go stale).
 */

const UI = "ui/src";

function sources(dir = UI): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== "generated") out.push(...sources(path)); }
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(path);
  }
  return out.sort();
}

/** `window.confirm(`, `window.prompt(` and `window.alert(`, plus a bare call to one that the file does not declare itself. */
function nativeDialogCalls(source: string): number {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  let count = (stripped.match(/\bwindow\.(?:confirm|prompt|alert)\s*\(/g) ?? []).length;
  for (const name of ["confirm", "prompt", "alert"]) {
    const declared = new RegExp(`(?:const|let|var|function)\\s+${name}\\b|\\b${name}\\s*[:=]\\s*(?:async\\s*)?\\(|\\{[^}]*\\b${name}\\b[^}]*\\}\\s*=`).test(stripped);
    if (!declared) count += (stripped.match(new RegExp(`(?<![\\w.$])${name}\\s*\\(`, "g")) ?? []).length;
  }
  return count;
}

/** Screens that have not moved to the app's dialog yet: file -> number of native calls. */
const KNOWN: Readonly<Record<string, number>> = {
  // sessions
  "ui/src/store/storeSessionImpl.ts": 1,
  // history
  "ui/src/store/storeHistoryImpl.ts": 2,
  // asset generation, assets
  "ui/src/components/assetgen/ProjectSelect.tsx": 1,
  "ui/src/components/assets/AssetsWorkspace.tsx": 1,
  // canvas mode
  "ui/src/components/canvas-mode/useCanvasModeSession.ts": 1,
  // result actions
  "ui/src/components/result/useVideoWork.ts": 1,
};

test("no screen outside the frozen list uses a native confirm, prompt or alert", () => {
  const found: Record<string, number> = {};
  for (const file of sources()) {
    const count = nativeDialogCalls(readFileSync(file, "utf8"));
    if (count > 0) found[file.split(sep).join("/")] = count;
  }
  const added = Object.entries(found).filter(([file, count]) => count > (KNOWN[file] ?? 0)).map(([file, count]) => `${file}: ${count} (frozen ${KNOWN[file] ?? 0})`);
  assert.deepEqual(added, [], "new native dialogs: use the app's confirm dialog (ui/src/lib/confirmQueue.ts)");
  const stale = Object.entries(KNOWN).filter(([file, count]) => (found[file] ?? 0) < count).map(([file, count]) => `${file}: ${found[file] ?? 0} (frozen ${count})`);
  assert.deepEqual(stale, [], "a screen moved off the native dialog: lower its number in KNOWN");
});

test("the classic hold's generate anew uses the app's dialog", () => {
  const source = readFileSync("ui/src/store/storeClassicHold.ts", "utf8");
  assert.equal(nativeDialogCalls(source), 0);
  assert.match(source, /askConfirm/);
});

test("the node path asks in the app's dialog: no native dialog, and every ask goes through the queue", () => {
  const read = (path: string) => readFileSync(path, "utf8");
  for (const file of ["ui/src/lib/nodeExecutionConsent.ts", "ui/src/store/storeNodeRunPlan.ts", "ui/src/store/storeNodeHold.ts", "ui/src/store/storeNodeGenImpl.ts",
    "ui/src/components/ImageNode.tsx", "ui/src/components/NodeBatchBar.tsx", "ui/src/components/node-canvas/useConfirmedNodeBatchRun.ts", "ui/src/components/node-canvas/useNodeRunActions.ts"]) {
    assert.equal(nativeDialogCalls(read(file)), 0, file);
  }
  assert.match(read("ui/src/lib/nodeExecutionConsent.ts"), /askConfirm/);
  assert.match(read("ui/src/store/storeNodeRunPlan.ts"), /askPlanConfirm/);
  assert.match(read("ui/src/store/storeNodeHold.ts"), /askConfirm/);
  assert.doesNotMatch(read("ui/src/lib/nodeExecutionConsent.ts"), /export (?:async )?function confirm(?:NodeExecution|GenerateAnew)\(/, "the synchronous asks are gone");
  // Both buttons ask through the queue; the batch run also enters the plan-confirmation path.
  assert.match(read("ui/src/components/node-canvas/useNodeRunActions.ts"), /confirmNodeExecutionAsync/);
  assert.match(read("ui/src/components/NodeBatchBar.tsx"), /useConfirmedNodeBatchRun/);
  assert.match(read("ui/src/components/node-canvas/NodeRunBar.tsx"), /useConfirmedNodeBatchRun/);
  assert.match(read("ui/src/components/node-canvas/useConfirmedNodeBatchRun.ts"), /runNodeScoped/);
});

test("sessions and templates ask in the app's dialog: delete, replace and the names", () => {
  const read = (path: string) => readFileSync(path, "utf8");
  for (const file of ["ui/src/components/SessionPicker.tsx", "ui/src/components/node-canvas/NodeTemplatePicker.tsx", "ui/src/components/node-canvas/useNodeTemplateController.ts"]) {
    assert.equal(nativeDialogCalls(read(file)), 0, file);
  }
  assert.match(read("ui/src/components/SessionPicker.tsx"), /askName\(renameSessionDialog\(/);
  assert.match(read("ui/src/components/SessionPicker.tsx"), /askConfirm\(deleteSessionDialog\(/);
  assert.match(read("ui/src/components/node-canvas/NodeTemplatePicker.tsx"), /askConfirm\(deleteTemplateDialog\(/);
  const controller = read("ui/src/components/node-canvas/useNodeTemplateController.ts");
  assert.doesNotMatch(controller, /askConfirm\(replaceGraphDialog\(\)\)/, "copyTemplate opens a fresh session instead of confirming a graph replace");
  assert.match(controller, /askTemplateDetails\(saveTemplateDialog\(\)\)/, "saving asks the name and the description in the app's dialog");
  assert.match(controller, /askName\(renameTemplateDialog\(/);
});

test("the checker sees what it is meant to see", () => {
  assert.equal(nativeDialogCalls("if (!window.confirm(t('x'))) return;"), 1);
  assert.equal(nativeDialogCalls("const n = window.prompt('a');\nwindow.alert('b');"), 2);
  assert.equal(nativeDialogCalls("onClick={async () => { if (confirm(t('x'))) go(); }}"), 1);
  assert.equal(nativeDialogCalls("const confirm = useAppStore((s) => s.confirm);\nonClick={() => void confirm()}"), 0, "a function the file declares is not the browser's");
  assert.equal(nativeDialogCalls("// window.confirm(x)\n/* window.prompt(y) */"), 0, "comments do not count");
  assert.equal(nativeDialogCalls("askConfirm(model); store.confirm(1); onPrompt(2);"), 0);
});
