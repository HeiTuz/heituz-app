import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { activeSessionTitleOf } from "../ui/src/lib/nodeSessionTitle.ts";

// 0049: the canvas says which workflow is being edited. The strip sits in the React Flow top-centre panel, shows the active
// session's name, stays away while there is no name, and cuts a long one to a single line.

const read = (path: string) => readFileSync(path, "utf8");
const canvas = read("ui/src/components/NodeCanvas.tsx");
const strip = read("ui/src/components/node-canvas/NodeSessionTitle.tsx");
const css = read("ui/src/styles/node-canvas-extras.css");

const session = (id: string, title: string) => ({
  id, title, createdAt: 0, updatedAt: 0, graphVersion: 1, nodeCount: 1,
});

test("the canvas renders the session title strip inside the flow", () => {
  assert.match(canvas, /import \{ NodeSessionTitle \} from "\.\/node-canvas\/NodeSessionTitle";/);
  assert.match(canvas, /<NodeSessionTitle \/>/);
});

test("the strip reads the active session's name and shows nothing without one", () => {
  assert.match(strip, /<Panel position="top-center" className="node-session-title nodrag"/);
  assert.match(strip, /const sessions = useAppStore\(\(state\) => state\.sessions\)/);
  assert.match(strip, /const activeSessionId = useAppStore\(\(state\) => state\.activeSessionId\)/);
  assert.match(strip, /activeSessionTitleOf\(sessions, activeSessionId\)/);
  assert.match(strip, /if \(!title\) return null;/);
  // The whole name stays reachable and the strip is named for assistive technology.
  assert.match(strip, /aria-label=\{t\("nodeStudio\.sessionTitle\.aria", \{ name: title \}\)\}/);
  assert.match(strip, /<span className="node-session-title__name" title=\{title\}>\{title\}<\/span>/);
});

test("the strip is one ellipsised line and does not take pointer events", () => {
  // The title uses the space before the run bar instead of reserving its width on both sides of the centre.
  assert.match(css, /\.node-canvas \.react-flow__panel\.node-session-title\.top \{ left: var\(--node-sidebar-tab-w\); width: min\(420px, calc\(100% - var\(--node-sidebar-tab-w\) - var\(--node-run-bar-w, 65px\) - 48px - var\(--touch-min\) - var\(--wc-inset\)\)\); max-width: 100%; transform: none; pointer-events: none; \}/);
  assert.match(css, /\.node-session-title__name \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/);
});

test("executable — the title of the active session only, blank names claiming nothing", () => {
  const sessions = [session("s1", "Hero shots"), session("s2", "Second")];
  assert.equal(activeSessionTitleOf(sessions, "s1"), "Hero shots");
  assert.equal(activeSessionTitleOf(sessions, "s2"), "Second");
  assert.equal(activeSessionTitleOf(sessions, "gone"), null);
  assert.equal(activeSessionTitleOf(sessions, null), null);
  assert.equal(activeSessionTitleOf([], "s1"), null);
  assert.equal(activeSessionTitleOf([session("s3", "   ")], "s3"), null);
  assert.equal(activeSessionTitleOf([session("s4", "  Trimmed  ")], "s4"), "Trimmed");
});
